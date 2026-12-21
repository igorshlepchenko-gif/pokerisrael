// התראות דחיפה (services/webPush.js): /user/* לכל משתמש מחובר, השאר לאדמין בלבד
const express = require('express');
const { authenticate, requireRole } = require('../middleware/auth');
const push = require('../services/webPush');
const pool = require('../config/db');

const router = express.Router();

router.get('/vapid-public-key', async (req, res) => {
  try {
    res.json({ publicKey: (await push.getVapidKeys()).publicKey });
  } catch (err) {
    console.error('[push]', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

// ── התראות למשתמשים: טורניר חדש במועדונים שעוקבים אחריהם ──────────────────────
const MAX_FOLLOWS = 20;

// ההעדפות של המשתמש: מועדונים (כל אחד עם ימים או null = כל הימים) + ימים מועדפים בכל המועדונים
async function loadPrefs(userId) {
  const follows = (await pool.query(
    'SELECT venue_id, days FROM venue_follows WHERE user_id = $1', [userId])).rows;
  const g = await pool.query('SELECT days FROM user_day_prefs WHERE user_id = $1', [userId]);
  return { follows, days: g.rows[0]?.days || [] };
}

// באילו ימים יש בפועל טורנירים בכל מועדון — כדי להדגיש ימים רלוונטיים בבחירה
async function venueActiveDays() {
  const r = await pool.query(`
    SELECT t.venue_id,
           array_agg(DISTINCT COALESCE(t.day_of_week, EXTRACT(DOW FROM t.start_time)::int)) AS days
    FROM tournaments t JOIN venues v ON v.id = t.venue_id
    WHERE t.status = 'approved' AND t.is_active = true AND v.is_approved = true
      AND t.is_canary = false AND t.tournament_type <> 'cash'
      AND (t.is_recurring OR t.start_time >= (NOW() AT TIME ZONE 'Asia/Jerusalem'))
    GROUP BY t.venue_id`);
  return Object.fromEntries(r.rows.map(x => [x.venue_id, x.days.sort()]));
}

router.get('/user/state', authenticate, async (req, res) => {
  try {
    const endpoint = String(req.query.endpoint || '');
    res.json({
      ...(await loadPrefs(req.user.id)),
      venue_days: await venueActiveDays(),
      subscribed: endpoint ? await push.userSubscriptionState(req.user.id, endpoint) : false,
    });
  } catch (err) {
    console.error('[push] user state:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

router.post('/user/subscribe', authenticate, async (req, res) => {
  try {
    await push.saveSubscription(req.body?.subscription, req.user.id, req.get('user-agent'), 'user');
    res.json({ message: 'ההתראות הופעלו' });
  } catch (err) {
    res.status(400).json({ message: 'מנוי לא תקין' });
  }
});

router.post('/user/unsubscribe', authenticate, async (req, res) => {
  try {
    const endpoint = String(req.body?.endpoint || '');
    // רק על מנוי של המשתמש עצמו
    const own = await pool.query('SELECT 1 FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, req.user.id]);
    if (!own.rowCount) return res.json({ removedFully: false });
    res.json({ removedFully: await push.removeSubscription(endpoint, 'user') });
  } catch (err) {
    console.error('[push] user unsubscribe:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

// ימים: מערך של 0-6 (0 = ראשון) בלי כפילויות. null מותר רק למועדון (= כל הימים).
const parseDays = (v, allowNull) => {
  if (v == null) return allowNull ? null : [];
  if (!Array.isArray(v)) return undefined;
  const days = [...new Set(v.map(Number))];
  if (days.some(d => !Number.isInteger(d) || d < 0 || d > 6)) return undefined;
  return days.sort();
};

// מחליף את כל ההעדפות: { follows: [{ venue_id, days }], days }
router.put('/user/prefs', authenticate, async (req, res) => {
  const raw = Array.isArray(req.body?.follows) ? req.body.follows : null;
  const globalDays = parseDays(req.body?.days, false);
  if (!raw || globalDays === undefined) return res.status(400).json({ message: 'רשימה לא תקינה' });
  const follows = new Map();
  for (const f of raw) {
    const id = Number(f?.venue_id), days = parseDays(f?.days, true);
    if (!Number.isInteger(id) || id <= 0 || days === undefined) return res.status(400).json({ message: 'רשימה לא תקינה' });
    follows.set(id, days);
  }
  if (follows.size > MAX_FOLLOWS) return res.status(400).json({ message: `אפשר לעקוב אחרי עד ${MAX_FOLLOWS} מועדונים` });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM venue_follows WHERE user_id = $1', [req.user.id]);
    for (const [id, days] of follows) {
      await client.query(
        `INSERT INTO venue_follows (user_id, venue_id, days)
         SELECT $1, id, $3::smallint[] FROM venues WHERE id = $2 AND is_approved = true`, [req.user.id, id, days]);
    }
    await client.query(
      `INSERT INTO user_day_prefs (user_id, days) VALUES ($1, $2::smallint[])
       ON CONFLICT (user_id) DO UPDATE SET days = EXCLUDED.days`, [req.user.id, globalDays]);
    await client.query('COMMIT');
    res.json(await loadPrefs(req.user.id));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[push] user follows:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  } finally {
    client.release();
  }
});

// ── "תזכיר לי" על טורניר ספציפי (כפתור בכרטיס) ───────────────────────────────
const userPush = require('../services/userPush');

// תזכורות שעוד לא נשלחו (מהיום והלאה) — כדי שהכפתור בכרטיסים יציג מצב נכון
router.get('/user/reminds', authenticate, async (req, res) => {
  try {
    const r = await pool.query(
      `SELECT tournament_id, to_char(day, 'YYYY-MM-DD') AS day FROM tournament_reminds
       WHERE user_id = $1 AND sent_at IS NULL AND day >= $2::date`,
      [req.user.id, userPush.israelParts().date]);
    res.json(r.rows);
  } catch (err) {
    console.error('[push] reminds:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

router.post('/user/remind', authenticate, async (req, res) => {
  try {
    const r = await userPush.addPickedReminder(req.user.id, Number(req.body?.tournament_id), String(req.body?.day || ''));
    if (r.error) return res.status(400).json({ message: r.error });
    res.json({ ok: true });
  } catch (err) {
    console.error('[push] remind:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

router.post('/user/unremind', authenticate, async (req, res) => {
  try {
    await pool.query(
      `DELETE FROM tournament_reminds WHERE user_id = $1 AND tournament_id = $2 AND day = $3::date`,
      [req.user.id, Number(req.body?.tournament_id) || 0, /^\d{4}-\d{2}-\d{2}$/.test(String(req.body?.day)) ? req.body.day : '1970-01-01']);
    res.json({ ok: true });
  } catch (err) {
    console.error('[push] unremind:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  }
});

router.post('/user/test', authenticate, async (req, res) => {
  try {
    const r = await push.sendToUser(req.user.id, {
      title: '🃏 ההתראות פועלות',
      body: 'כך תיראה התראה על טורניר חדש במועדון שבחרת',
      url: '/', tag: 'user-test',
    });
    res.json(r);
  } catch (err) {
    console.error('[push] user test:', err.message);
    res.status(500).json({ message: 'שגיאה בשליחה' });
  }
});

// ── התראות ניהול — אדמין בלבד ────────────────────────────────────────────────
router.use(authenticate, requireRole('admin'));

router.post('/subscribe', async (req, res) => {
  try {
    await push.saveSubscription(req.body?.subscription, req.user.id, req.get('user-agent'));
    res.json({ message: 'ההתראות הופעלו' });
  } catch (err) {
    res.status(400).json({ message: 'מנוי לא תקין' });
  }
});

router.post('/unsubscribe', async (req, res) => {
  const removedFully = await push.removeSubscription(String(req.body?.endpoint || '')).catch(() => true);
  res.json({ message: 'ההתראות בוטלו', removedFully });
});

// התראת בדיקה — אותה הודעה כמו של הבוקר, עכשיו
router.post('/test', async (req, res) => {
  try {
    const n = await push.countToday();
    const r = await push.sendToAll({
      title: '📲 טורנירי היום מוכנים לשיתוף',
      body: `${n} טורנירים היום — לחץ, ואז "שתף בוואטסאפ" (בדיקה)`,
      url: '/today',
      tag: 'daily-share',
    });
    res.json(r);
  } catch (err) {
    console.error('[push] test failed:', err.message);
    res.status(500).json({ message: 'שגיאה בשליחה' });
  }
});

module.exports = router;
