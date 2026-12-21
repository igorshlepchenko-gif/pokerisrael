// ── התראות למשתמשים: טורניר חדש במועדון שעוקבים אחריו ─────────────────────────
// טורנירים נכנסים מתשעה מסלולים שונים (סנכרונים, ייבוא, אדמין), לכן במקום לחבר כל אחד מהם
// סורקים כל כמה דקות טורנירים חדשים (id מעל הסמן שנשמר ב-app_settings) ושולחים לעוקבים.
// כל משתמש מקבל התראה אחת לכל סריקה, גם אם נוספו כמה טורנירים (אין הצפה).
// בשעות הלילה לא שולחים ולא מקדמים את הסמן — הטורנירים ממתינים לבוקר.
const pool = require('../config/db');
const push = require('./webPush');

const CURSOR_KEY = 'user_push_cursor';
const QUIET_FROM = 22, QUIET_TO = 8; // שעון ישראל
const MAX_VENUE_NAMES = 2;

const israelHour = (d = new Date()) =>
  Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: 'Asia/Jerusalem' }).format(d)) % 24;

const isQuietHour = (d) => { const h = israelHour(d); return h >= QUIET_FROM || h < QUIET_TO; };

// בונה את ההודעה למשתמש מרשימת טורנירים חדשים (רק של מועדונים שהוא עוקב אחריהם).
// items: [{ venue, name }]
function buildMessage(items) {
  const venues = [...new Set(items.map((i) => i.venue))];
  if (items.length === 1) {
    return { title: `🃏 טורניר חדש ב${items[0].venue}`, body: items[0].name };
  }
  const shown = venues.slice(0, MAX_VENUE_NAMES).join(', ') + (venues.length > MAX_VENUE_NAMES ? ` ועוד ${venues.length - MAX_VENUE_NAMES}` : '');
  return { title: `🃏 ${items.length} טורנירים חדשים`, body: shown };
}

async function getCursor() {
  const r = await pool.query('SELECT value FROM app_settings WHERE key = $1', [CURSOR_KEY]);
  return r.rows[0] ? Number(r.rows[0].value) : null;
}

const setCursor = (id) => pool.query(
  `INSERT INTO app_settings (key, value) VALUES ($1, $2)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [CURSOR_KEY, String(id)]);

async function notifyNewTournaments(now = new Date()) {
  if (isQuietHour(now)) return { skipped: 'quiet hours' };

  const cursor = await getCursor();
  const max = (await pool.query('SELECT COALESCE(MAX(id), 0) AS m FROM tournaments')).rows[0].m;
  if (cursor === null) { await setCursor(max); return { initialized: max }; } // לא מציפים בהיסטוריה
  if (max <= cursor) return { sent: 0, tournaments: 0 };

  // רק טורנירים שמוצגים בפועל באתר ועדיין רלוונטיים (חוזר, או שמתחיל בעתיד)
  const fresh = (await pool.query(`
    SELECT t.id, t.name, t.venue_id, v.name AS venue
    FROM tournaments t JOIN venues v ON v.id = t.venue_id
    WHERE t.id > $1 AND t.status = 'approved' AND t.is_active = true AND v.is_approved = true
      AND t.is_canary = false AND t.tournament_type <> 'cash'
      AND (t.is_recurring OR t.start_time >= (NOW() AT TIME ZONE 'Asia/Jerusalem'))`, [cursor])).rows;

  let users = 0, sent = 0;
  if (fresh.length) {
    const followers = (await pool.query(
      `SELECT DISTINCT f.user_id, f.venue_id FROM venue_follows f
       WHERE f.venue_id = ANY($1::int[])
         AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = f.user_id AND s.user_alerts = true)`,
      [[...new Set(fresh.map((t) => t.venue_id))]])).rows;

    const byUser = new Map();
    for (const f of followers) {
      const items = fresh.filter((t) => t.venue_id === f.venue_id).map((t) => ({ venue: t.venue, name: t.name }));
      byUser.set(f.user_id, [...(byUser.get(f.user_id) || []), ...items]);
    }
    for (const [userId, items] of byUser) {
      users++;
      try {
        const r = await push.sendToUser(userId, { ...buildMessage(items), url: '/', tag: 'new-tournaments' });
        sent += r.sent;
      } catch (err) {
        console.error('[userPush] send failed for a user:', err.message);
      }
    }
  }
  await setCursor(max);
  return { tournaments: fresh.length, users, sent };
}

module.exports = { notifyNewTournaments, buildMessage, isQuietHour };
