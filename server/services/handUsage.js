/**
 * Hand Logger — usage tracking for the admin panel.
 *
 * Every saved hand leaves one row in hand_save_events: who, when, and which way
 * in — the regular wizard or "ספר לי את היד" (AI: text / image / voice). The row
 * outlives the hand itself (players delete hands to stay under the 20 limit), so
 * monthly usage does not shrink after the fact. No hand content is copied here.
 *
 * Hands saved before this table existed carry no source. classifyHand() infers
 * one only where the narration log gives real evidence, and says 'unknown'
 * otherwise.
 */

// When "ספר לי את היד" was released — anything saved earlier can only be regular.
const NARRATION_RELEASE = new Date('2026-09-08T20:36:00+03:00');
// When hand_narration_logs started recording. Between the two dates AI use left no trace.
const NARRATION_LOG_START = new Date('2026-09-15T22:42:00+03:00');
// How long a narrated draft may sit in the browser before being saved and still be matched.
const HANDOFF_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const SESSION_RE = /^[A-Za-z0-9_-]{1,64}$/;

// idempotent, run on every start by database/ensureSchema.js
const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS hand_save_events (
    hand_id              INTEGER PRIMARY KEY,
    user_id              INTEGER,
    entry_source         VARCHAR(10),
    used_audio           BOOLEAN NOT NULL DEFAULT false,
    narration_session_id VARCHAR(64),
    created_at           TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )`,
  // ידיים ששמורות כבר (או שרישום האירוע שלהן נכשל) — בלי מקור, כי הוא לא נשמר
  `INSERT INTO hand_save_events (hand_id, user_id, created_at)
   SELECT id, user_id, COALESCE(created_at, NOW()) FROM hand_histories
   ON CONFLICT (hand_id) DO NOTHING`,
];

/**
 * Records how a just-saved hand got in. Never throws: the hand is already
 * committed, and losing a statistics row must not turn the save into an error.
 *
 * body.entry_source: 'regular' | 'ai' (anything else, e.g. an old client → unknown)
 * body.copied_from:  id of the saved hand this one was edited from ("save as new")
 */
async function recordHandSave(db, { handId, userId, body }) {
  try {
    let source = ['regular', 'ai'].includes(body.entry_source) ? body.entry_source : null;
    let sessionId = null;
    let usedAudio = false;

    const copiedFrom = Number(body.copied_from);
    if (Number.isInteger(copiedFrom) && copiedFrom > 0) {
      const orig = (await db.query(
        `SELECT entry_source, used_audio, narration_session_id
         FROM hand_save_events WHERE hand_id = $1 AND user_id = $2`,
        [copiedFrom, userId]
      )).rows[0];
      source = orig?.entry_source ?? null;
      usedAudio = !!orig?.used_audio;
      sessionId = orig?.narration_session_id ?? null;
    } else if (source === 'ai' && SESSION_RE.test(body.narration_session_id || '')) {
      sessionId = body.narration_session_id;
      // Voice is decided from the server's own log, not from what the client claims
      usedAudio = (await db.query(
        `SELECT 1 FROM hand_narration_logs
         WHERE user_id = $1 AND session_id = $2 AND kind = 'transcribe' AND error IS NULL LIMIT 1`,
        [userId, sessionId]
      )).rows.length > 0;
    }

    await db.query(
      `INSERT INTO hand_save_events (hand_id, user_id, entry_source, used_audio, narration_session_id, created_at)
       SELECT id, user_id, $2, $3, $4, created_at FROM hand_histories WHERE id = $1
       ON CONFLICT (hand_id) DO UPDATE SET
         entry_source = EXCLUDED.entry_source, used_audio = EXCLUDED.used_audio,
         narration_session_id = EXCLUDED.narration_session_id`,
      [handId, source, usedAudio, sessionId]
    );
  } catch (err) {
    console.error('[HandUsage] record failed:', err.message);
  }
}

const cardsKey = (cards) => (Array.isArray(cards)
  ? cards.map(c => `${c?.rank}${c?.suit}`).sort().join(',')
  : '');

/** Groups raw narration-log rows by user, for classifyHand(). */
function indexNarrationLogs(logs) {
  const byUser = new Map();
  for (const log of logs) {
    if (log.user_id == null) continue;
    let u = byUser.get(log.user_id);
    if (!u) byUser.set(log.user_id, u = { firstAt: Infinity, handoffs: [], audioSessions: new Set() });
    const at = new Date(log.created_at).getTime();
    u.firstAt = Math.min(u.firstAt, at);
    if (log.kind === 'transcribe' && !log.error && log.session_id) u.audioSessions.add(log.session_id);
    if (log.kind === 'handoff') {
      const hand = { ...log.details?.wizardState, ...log.details?.overrides };
      u.handoffs.push({ at, sessionId: log.session_id, cards: cardsKey(hand.hero_cards), position: hand.hero_position });
    }
  }
  return byUser;
}

/**
 * @param {object} row - hand_save_events row, with hero_cards / hero_position if the hand still exists
 * @param {Map} narration - indexNarrationLogs() result
 * @returns {{flow: 'regular'|'ai'|'unknown', inferred: boolean, usedAudio: boolean}}
 */
function classifyHand(row, narration) {
  if (row.entry_source) return { flow: row.entry_source, inferred: false, usedAudio: !!row.used_audio };

  const at = new Date(row.created_at).getTime();
  if (at < NARRATION_RELEASE.getTime()) return { flow: 'regular', inferred: true, usedAudio: false };

  const user = narration.get(row.user_id);
  const cards = cardsKey(row.hero_cards);
  const match = cards && user?.handoffs.find(h =>
    h.cards === cards && h.position === row.hero_position && h.at <= at && at - h.at <= HANDOFF_WINDOW_MS);
  if (match) return { flow: 'ai', inferred: true, usedAudio: user.audioSessions.has(match.sessionId) };

  // Logging was already on and this player had never touched the AI entry
  if (at >= NARRATION_LOG_START.getTime() && !(user && user.firstAt <= at)) {
    return { flow: 'regular', inferred: true, usedAudio: false };
  }
  return { flow: 'unknown', inferred: false, usedAudio: false };
}

const monthFormat = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' });
const monthOf = (date) => monthFormat.format(new Date(date)).slice(0, 7);

const nextMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};

/**
 * Distinct users per calendar month (Israel time). A user can be in several
 * groups in the same month; `total` counts each person once.
 *   regular — saved a hand through the regular wizard
 *   ai      — used the AI entry (even without saving) or saved a hand from it
 *   audio   — the part of `ai` that used voice
 *   unknown — saved a hand whose way in cannot be determined
 */
function monthlyUsage(rows, logs, now = new Date()) {
  const narration = indexNarrationLogs(logs);
  const months = new Map();
  const bucket = (month) => {
    let b = months.get(month);
    if (!b) months.set(month, b = {
      regular: new Set(), ai: new Set(), audio: new Set(), unknown: new Set(), total: new Set(),
      hands: { regular: 0, ai: 0, unknown: 0 },
    });
    return b;
  };

  for (const row of rows) {
    const b = bucket(monthOf(row.created_at));
    const { flow, usedAudio } = classifyHand(row, narration);
    b.hands[flow] += 1;
    b[flow].add(row.user_id);
    b.total.add(row.user_id);
    if (usedAudio) b.audio.add(row.user_id);
  }
  for (const log of logs) {
    if (log.user_id == null) continue;
    const b = bucket(monthOf(log.created_at));
    b.ai.add(log.user_id);
    b.total.add(log.user_id);
    if (log.kind === 'transcribe') b.audio.add(log.user_id);
  }

  if (!months.size) return [];
  const last = monthOf(now);
  const out = [];
  // Quiet months are listed too, so the chart's time axis has no holes
  for (let m = [...months.keys()].sort()[0]; m <= last; m = nextMonth(m)) {
    const b = bucket(m);
    out.push({
      month: m,
      regular: b.regular.size, ai: b.ai.size, audio: b.audio.size, unknown: b.unknown.size, total: b.total.size,
      hands: b.hands,
    });
  }
  return out;
}

const EVENTS_SQL = `
  SELECT e.hand_id, e.user_id, e.entry_source, e.used_audio, e.created_at,
         (h.id IS NULL) AS deleted,
         h.game_type, h.hero_position, h.hero_cards, h.result, h.narrative, h.notes,
         u.name AS user_name, u.email AS user_email, u.role AS user_role
  FROM hand_save_events e
  LEFT JOIN hand_histories h ON h.id = e.hand_id
  LEFT JOIN users u ON u.id = e.user_id
  ORDER BY e.created_at DESC, e.hand_id DESC`;

// Volumes are small (20 saved hands per player), so classification runs here
// rather than in SQL — one rule set, testable without a database.
async function loadUsageData(db) {
  const [events, logs] = await Promise.all([
    db.query(EVENTS_SQL),
    db.query(
      `SELECT user_id, session_id, kind, error, created_at,
              CASE WHEN kind = 'handoff' THEN details END AS details
       FROM hand_narration_logs`),
  ]);
  return { rows: events.rows, logs: logs.rows };
}

/** One page of all recorded hands, newest first, optionally filtered by flow / user. */
function listHands(rows, logs, { flow = '', search = '', limit = 50, offset = 0 } = {}) {
  const narration = indexNarrationLogs(logs);
  const q = search.trim().toLowerCase();
  const all = rows
    .map(row => {
      const c = classifyHand(row, narration);
      return { ...row, flow: c.flow, inferred: c.inferred, used_audio: c.usedAudio };
    })
    .filter(h => !flow || (flow === 'audio' ? h.used_audio : h.flow === flow))
    .filter(h => !q || h.user_name?.toLowerCase().includes(q) || h.user_email?.toLowerCase().includes(q));
  return {
    total: all.length,
    users: new Set(all.map(h => h.user_id)).size,
    hands: all.slice(offset, offset + limit).map(({ entry_source, ...h }) => h),
  };
}

module.exports = {
  SCHEMA_SQL, recordHandSave, classifyHand, indexNarrationLogs, monthlyUsage, listHands, loadUsageData,
  NARRATION_RELEASE, NARRATION_LOG_START,
};
