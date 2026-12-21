// ── התראות למשתמשים ──────────────────────────────────────────────────────────
// כללי המשתמש (עמוד /notifications):
//   • מועדון בלי ימים      → התראה כשנוסף שם טורניר חדש
//   • מועדון עם ימים        → התראה על טורניר חדש באותם ימים + תזכורת בבוקר של יום הטורניר
//   • ימים בכל המועדונים    → אותו דבר, לכל מועדון
// טורנירים נכנסים מתשעה מסלולים (סנכרונים, ייבוא, אדמין), לכן במקום לחבר כל אחד מהם
// סורקים כל כמה דקות טורנירים חדשים (id מעל הסמן שנשמר ב-app_settings).
// כל משתמש מקבל הודעה אחת לכל סוג בכל סריקה, גם אם יש כמה טורנירים (אין הצפה).
// בשעות הלילה לא שולחים ולא מקדמים את הסמן — הטורנירים ממתינים לבוקר.
const pool = require('../config/db');
const push = require('./webPush');

const CURSOR_KEY = 'user_push_cursor';
const QUIET_FROM = 22, QUIET_TO = 8;   // שעון ישראל: בלי התראות
const REMINDER_FROM_HOUR = 10;         // תזכורת ביום הטורניר — מ-10:00 ואילך
const REMINDER_LEAD_MIN = 60;          // ולא פחות משעה לפני תחילת הטורניר
const MAX_NAMES = 2;

// רכיבי הזמן בשעון ישראל — מקבלים now כדי שאפשר יהיה לבדוק
function israelParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jerusalem', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', weekday: 'short',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const hour = Number(p.hour) % 24, minute = Number(p.minute);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hour, minute, mins: hour * 60 + minute,
    dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
    local: `${p.year}-${p.month}-${p.day} ${String(hour).padStart(2, '0')}:${p.minute}`,
  };
}

const isQuietHour = (d) => { const h = israelParts(d).hour; return h >= QUIET_FROM || h < QUIET_TO; };

const summary = (venues) =>
  venues.slice(0, MAX_NAMES).join(', ') + (venues.length > MAX_NAMES ? ` ועוד ${venues.length - MAX_NAMES}` : '');

// הודעה על טורניר/ים חדשים. items: [{ venue, name }]
function buildMessage(items) {
  if (items.length === 1) return { title: `🃏 טורניר חדש ב${items[0].venue}`, body: items[0].name };
  return { title: `🃏 ${items.length} טורנירים חדשים`, body: summary([...new Set(items.map((i) => i.venue))]) };
}

// תזכורת לבוקר של יום הטורניר. items: [{ venue, name, at }]
function buildReminder(items) {
  if (items.length === 1) {
    return { title: `⏰ היום ב-${items[0].at} ב${items[0].venue}`, body: `${items[0].name} · לא לשכוח להירשם` };
  }
  return { title: `⏰ היום ${items.length} טורנירים שמעניינים אותך`, body: summary(items.map((i) => `${i.venue} ${i.at}`)) };
}

const hasDays = (d) => Array.isArray(d) && d.length > 0;

// כללי המשתמשים שיש להם מכשיר עם התראות פעילות: Map(userId → { venues: Map(venueId → days|null), days: [] })
async function loadRules() {
  const subs = 'EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = {u} AND s.user_alerts = true)';
  const venues = (await pool.query(
    `SELECT f.user_id, f.venue_id, f.days FROM venue_follows f WHERE ${subs.replace('{u}', 'f.user_id')}`)).rows;
  const globals = (await pool.query(
    `SELECT d.user_id, d.days FROM user_day_prefs d WHERE cardinality(d.days) > 0 AND ${subs.replace('{u}', 'd.user_id')}`)).rows;
  const rules = new Map();
  const get = (id) => { if (!rules.has(id)) rules.set(id, { venues: new Map(), days: [] }); return rules.get(id); };
  for (const r of venues) get(r.user_id).venues.set(r.venue_id, hasDays(r.days) ? r.days : null);
  for (const r of globals) get(r.user_id).days = r.days;
  return rules;
}

// האם טורניר חדש מעניין את המשתמש
const wantsNew = (rule, t) => {
  if (rule.days.includes(t.dow)) return true;
  if (!rule.venues.has(t.venue_id)) return false;
  const days = rule.venues.get(t.venue_id);
  return !days || days.includes(t.dow);
};

// האם להזכיר למשתמש על טורניר שמתקיים היום — רק לפי ימים שנבחרו במפורש
const wantsReminder = (rule, t, todayDow) => {
  if (rule.days.includes(todayDow)) return true;
  const days = rule.venues.get(t.venue_id);
  return hasDays(days) && days.includes(todayDow);
};

async function getCursor() {
  const r = await pool.query('SELECT value FROM app_settings WHERE key = $1', [CURSOR_KEY]);
  return r.rows[0] ? Number(r.rows[0].value) : null;
}

const setCursor = (id) => pool.query(
  `INSERT INTO app_settings (key, value) VALUES ($1, $2)
   ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [CURSOR_KEY, String(id)]);

// טורנירים שמוצגים בפועל באתר (אותם סינונים כמו הרשימה הציבורית)
const LIVE_FILTER = `t.status = 'approved' AND t.is_active = true AND v.is_approved = true
  AND t.is_canary = false AND t.tournament_type <> 'cash'`;
const DOW_OF = `CASE WHEN t.is_recurring THEN COALESCE(t.day_of_week, EXTRACT(DOW FROM t.start_time)::int)
                     ELSE EXTRACT(DOW FROM t.start_time)::int END`;

async function notifyNewTournaments(now = new Date()) {
  if (isQuietHour(now)) return { skipped: 'quiet hours' };

  const cursor = await getCursor();
  const max = (await pool.query('SELECT COALESCE(MAX(id), 0) AS m FROM tournaments')).rows[0].m;
  if (cursor === null) { await setCursor(max); return { initialized: max }; } // לא מציפים בהיסטוריה
  if (max <= cursor) return { sent: 0, tournaments: 0 };

  const fresh = (await pool.query(`
    SELECT t.id, t.name, t.venue_id, v.name AS venue, ${DOW_OF} AS dow
    FROM tournaments t JOIN venues v ON v.id = t.venue_id
    WHERE t.id > $1 AND ${LIVE_FILTER}
      AND (t.is_recurring OR t.start_time >= $2::timestamp)`, [cursor, israelParts(now).local])).rows;

  let users = 0, sent = 0;
  if (fresh.length) {
    for (const [userId, rule] of await loadRules()) {
      const items = fresh.filter((t) => wantsNew(rule, t)).map((t) => ({ venue: t.venue, name: t.name }));
      if (!items.length) continue;
      users++;
      try {
        sent += (await push.sendToUser(userId, { ...buildMessage(items), url: '/', tag: 'new-tournaments' })).sent;
      } catch (err) {
        console.error('[userPush] send failed for a user:', err.message);
      }
    }
  }
  await setCursor(max);
  return { tournaments: fresh.length, users, sent };
}

// תזכורת בבוקר של יום טורניר שהמשתמש סימן (מועדון+יום, או יום בכל המועדונים)
async function sendDayReminders(now = new Date()) {
  const t0 = israelParts(now);
  if (t0.hour < REMINDER_FROM_HOUR || isQuietHour(now)) return { skipped: 'not reminder time' };

  await pool.query(`DELETE FROM push_reminders WHERE day < $1::date - 7`, [t0.date]);

  const today = (await pool.query(`
    SELECT t.id, t.name, t.venue_id, v.name AS venue, to_char(t.start_time, 'HH24:MI') AS at,
           (EXTRACT(HOUR FROM t.start_time) * 60 + EXTRACT(MINUTE FROM t.start_time))::int AS mins
    FROM tournaments t JOIN venues v ON v.id = t.venue_id
    WHERE ${LIVE_FILTER}
      AND (
        (t.is_recurring AND COALESCE(t.day_of_week, EXTRACT(DOW FROM t.start_time)::int) = $2
          AND NOT (COALESCE(t.skipped_dates, '[]'::jsonb) ? $1::text))
        OR (NOT t.is_recurring AND t.start_time::date = $1::date)
      )`, [t0.date, t0.dow])).rows
    .filter((t) => t.mins >= t0.mins + REMINDER_LEAD_MIN);
  if (!today.length) return { reminders: 0 };

  // טורניר שהמשתמש ביקש עליו "תזכיר לי" מקבל תזכורת משלו — לא מזכירים אותו גם בבוקר
  const picked = new Map();
  for (const r of (await pool.query(
    'SELECT user_id, tournament_id FROM tournament_reminds WHERE day = $1::date', [t0.date])).rows) {
    if (!picked.has(r.user_id)) picked.set(r.user_id, new Set());
    picked.get(r.user_id).add(r.tournament_id);
  }

  let users = 0, sent = 0;
  for (const [userId, rule] of await loadRules()) {
    const mine = picked.get(userId);
    const wanted = today.filter((t) => wantsReminder(rule, t, t0.dow) && !mine?.has(t.id));
    if (!wanted.length) continue;
    // רק מה שעוד לא נשלח היום (הסריקה רצה כל 10 דקות)
    const fresh = [];
    for (const t of wanted) {
      const ins = await pool.query(
        `INSERT INTO push_reminders (user_id, tournament_id, day) VALUES ($1, $2, $3::date)
         ON CONFLICT DO NOTHING RETURNING 1`, [userId, t.id, t0.date]);
      if (ins.rowCount) fresh.push(t);
    }
    if (!fresh.length) continue;
    users++;
    try {
      sent += (await push.sendToUser(userId, { ...buildReminder(fresh), url: '/', tag: 'day-reminder' })).sent;
    } catch (err) {
      console.error('[userPush] reminder failed for a user:', err.message);
    }
  }
  return { reminders: users, sent };
}

// ── "תזכיר לי" על טורניר ספציפי ───────────────────────────────────────────────
// כפתור בכרטיס הטורניר שומר (משתמש, טורניר, תאריך). התזכורת נשלחת פעם אחת, שעתיים לפני
// ההתחלה (או בסריקה הבאה אם סימנו מאוחר יותר), ולא פחות מ-15 דקות לפני.
const PICKED_LEAD_MIN = 120, PICKED_MIN_LEFT = 15;
const MAX_REMIND_AHEAD_DAYS = 14;

function buildPickedReminder(t) {
  return { title: `⏰ הטורניר ב${t.venue} מתחיל ב-${t.at}`, body: `${t.name} · לא לשכוח להירשם` };
}

// האם הטורניר מתקיים בתאריך (YYYY-MM-DD, שעון ישראל): חד-פעמי ביום הזה, או שבועי ביום השבוע שלו ולא מדולג
const OCCURS_ON = `(
  (t.is_recurring AND COALESCE(t.day_of_week, EXTRACT(DOW FROM t.start_time)::int) = EXTRACT(DOW FROM $2::date)::int
    AND NOT (COALESCE(t.skipped_dates, '[]'::jsonb) ? $2::text))
  OR (NOT t.is_recurring AND t.start_time::date = $2::date)
)`;

// מאמת וקובע תזכורת. מחזיר { ok } או { error }
async function addPickedReminder(userId, tournamentId, day, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day)) || !Number.isInteger(tournamentId)) return { error: 'בקשה לא תקינה' };
  const today = israelParts(now).date;
  const ahead = Math.round((Date.parse(day) - Date.parse(today)) / 86400000);
  if (!(ahead >= 0 && ahead <= MAX_REMIND_AHEAD_DAYS)) return { error: 'אפשר לבקש תזכורת עד שבועיים קדימה' };
  const t = (await pool.query(`
    SELECT (EXTRACT(HOUR FROM t.start_time) * 60 + EXTRACT(MINUTE FROM t.start_time))::int AS mins
    FROM tournaments t JOIN venues v ON v.id = t.venue_id
    WHERE t.id = $1 AND ${LIVE_FILTER} AND ${OCCURS_ON}`, [tournamentId, day])).rows[0];
  if (!t) return { error: 'הטורניר לא נמצא בתאריך הזה' };
  const p = israelParts(now);
  if (ahead === 0 && t.mins < p.mins + PICKED_MIN_LEFT) return { error: 'הטורניר כבר מתחיל או התחיל' };
  await pool.query(
    `INSERT INTO tournament_reminds (user_id, tournament_id, day) VALUES ($1, $2, $3::date)
     ON CONFLICT (user_id, tournament_id, day) DO UPDATE SET sent_at = NULL`, [userId, tournamentId, day]);
  return { ok: true };
}

async function sendPickedReminders(now = new Date()) {
  const p = israelParts(now);
  await pool.query(`DELETE FROM tournament_reminds WHERE day < $1::date - 7`, [p.date]);
  const due = (await pool.query(`
    SELECT r.user_id, r.tournament_id, t.name, v.name AS venue, to_char(t.start_time, 'HH24:MI') AS at,
           (EXTRACT(HOUR FROM t.start_time) * 60 + EXTRACT(MINUTE FROM t.start_time))::int AS mins
    FROM tournament_reminds r
    JOIN tournaments t ON t.id = r.tournament_id JOIN venues v ON v.id = t.venue_id
    WHERE r.sent_at IS NULL AND r.day = $1::date AND ${LIVE_FILTER}`, [p.date])).rows;
  let sent = 0, dropped = 0;
  for (const r of due) {
    const left = r.mins - p.mins;
    if (left > PICKED_LEAD_MIN) continue;                     // עוד מוקדם
    const expired = left < PICKED_MIN_LEFT;
    if (!expired && isQuietHour(now)) continue;               // בלילה לא שולחים
    const done = await pool.query(
      `UPDATE tournament_reminds SET sent_at = NOW()
       WHERE user_id = $1 AND tournament_id = $2 AND day = $3::date AND sent_at IS NULL RETURNING 1`,
      [r.user_id, r.tournament_id, p.date]);
    if (!done.rowCount) continue;                             // סריקה מקבילה כבר טיפלה
    if (expired) { dropped++; continue; }
    try {
      sent += (await push.sendToUser(r.user_id, { ...buildPickedReminder(r), url: '/', tag: `remind-${r.tournament_id}` })).sent;
    } catch (err) {
      console.error('[userPush] picked reminder failed:', err.message);
    }
  }
  return { due: due.length, sent, dropped };
}

async function runUserPush(now = new Date()) {
  const fresh = await notifyNewTournaments(now);
  const reminders = await sendDayReminders(now);
  const picked = await sendPickedReminders(now);
  return { fresh, reminders, picked };
}

module.exports = {
  runUserPush, notifyNewTournaments, sendDayReminders, sendPickedReminders, addPickedReminder,
  buildMessage, buildReminder, buildPickedReminder, isQuietHour, israelParts, wantsNew, wantsReminder,
};
