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

router.get('/user/state', authenticate, async (req, res) => {
  try {
    const follows = (await pool.query('SELECT venue_id FROM venue_follows WHERE user_id = $1', [req.user.id])).rows.map(r => r.venue_id);
    const endpoint = String(req.query.endpoint || '');
    res.json({ follows, subscribed: endpoint ? await push.userSubscriptionState(req.user.id, endpoint) : false });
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

// מחליף את כל רשימת המועדונים שהמשתמש עוקב אחריהם
router.put('/user/follows', authenticate, async (req, res) => {
  const ids = Array.isArray(req.body?.venue_ids) ? [...new Set(req.body.venue_ids.map(Number))] : null;
  if (!ids || ids.some(n => !Number.isInteger(n) || n <= 0)) return res.status(400).json({ message: 'רשימה לא תקינה' });
  if (ids.length > MAX_FOLLOWS) return res.status(400).json({ message: `אפשר לעקוב אחרי עד ${MAX_FOLLOWS} מועדונים` });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM venue_follows WHERE user_id = $1', [req.user.id]);
    if (ids.length) {
      await client.query(
        `INSERT INTO venue_follows (user_id, venue_id)
         SELECT $1, id FROM venues WHERE id = ANY($2::int[]) AND is_approved = true`, [req.user.id, ids]);
    }
    await client.query('COMMIT');
    const follows = (await pool.query('SELECT venue_id FROM venue_follows WHERE user_id = $1', [req.user.id])).rows.map(r => r.venue_id);
    res.json({ follows });
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    console.error('[push] user follows:', err.message);
    res.status(500).json({ message: 'שגיאת שרת' });
  } finally {
    client.release();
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
