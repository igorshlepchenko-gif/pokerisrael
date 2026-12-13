/**
 * Hand community (phase 1) — schema and the pure rules.
 *
 * A post keeps its own sanitized copy of the hand, so deleting a saved hand
 * (the 20-hand limit makes players do that) never deletes a discussion. Until a
 * reader votes, the server sends only the part of the hand before the stop
 * point — hiding it in the browser would leave the answer in the network tab.
 */

// Closed by default: until COMMUNITY_PUBLIC=true only admins and the testers an
// admin switched on (users.community_access) see it.
const isCommunityPublic = () => process.env.COMMUNITY_PUBLIC === 'true';
const hasCommunityAccess = (user) => isCommunityPublic() || user?.role === 'admin' || !!user?.community_access;

// idempotent, run on every start by database/ensureSchema.js
const SCHEMA_SQL = [
  `ALTER TABLE users ADD COLUMN IF NOT EXISTS community_access BOOLEAN DEFAULT false`,
  `CREATE TABLE IF NOT EXISTS community_profiles (
    user_id           INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    nickname          VARCHAR(30),
    default_identity  VARCHAR(8) NOT NULL DEFAULT 'real',
    rules_accepted_at TIMESTAMP WITH TIME ZONE,
    blocked_at        TIMESTAMP WITH TIME ZONE
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS community_profiles_nickname_idx ON community_profiles (LOWER(nickname))`,
  `CREATE TABLE IF NOT EXISTS hand_posts (
    id               SERIAL PRIMARY KEY,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title            VARCHAR(120) NOT NULL,
    body             TEXT,
    hand             JSONB,
    stop_index       INTEGER,
    vote_options     JSONB,
    link_url         TEXT,
    identity         VARCHAR(8) NOT NULL DEFAULT 'real',
    status           VARCHAR(10) NOT NULL DEFAULT 'pending',
    status_reason    TEXT,
    created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    last_activity_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS hand_posts_feed_idx ON hand_posts (status, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS post_votes (
    post_id    INTEGER NOT NULL REFERENCES hand_posts(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    choice     VARCHAR(6) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    PRIMARY KEY (post_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS post_comments (
    id            SERIAL PRIMARY KEY,
    post_id       INTEGER NOT NULL REFERENCES hand_posts(id) ON DELETE CASCADE,
    user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    parent_id     INTEGER REFERENCES post_comments(id) ON DELETE CASCADE,
    body          TEXT NOT NULL,
    identity      VARCHAR(8) NOT NULL DEFAULT 'real',
    status        VARCHAR(10) NOT NULL DEFAULT 'pending',
    status_reason TEXT,
    created_at    TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
  )`,
  `CREATE INDEX IF NOT EXISTS post_comments_post_idx ON post_comments (post_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS comment_likes (
    comment_id INTEGER NOT NULL REFERENCES post_comments(id) ON DELETE CASCADE,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (comment_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS content_reports (
    id          SERIAL PRIMARY KEY,
    target_type VARCHAR(7) NOT NULL,
    target_id   INTEGER NOT NULL,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reason      VARCHAR(300),
    created_at  TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMP WITH TIME ZONE,
    UNIQUE (target_type, target_id, user_id)
  )`,
];

const REPORTS_TO_HIDE = 3;
const STREETS = ['preflop', 'flop', 'turn', 'river'];
const AGGRESSIVE = ['bet', 'raise', 'three-bet', 'four-bet', 'allin'];

const num = (v) => (v === null || v === undefined || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const card = (c) => (c && c.rank && c.suit ? { rank: String(c.rank).slice(0, 2), suit: String(c.suit).slice(0, 1) } : null);
const cards = (list) => (Array.isArray(list) ? list.map(card).filter(Boolean) : []);
const actorId = (a) => (a === 'hero' ? 'hero' : num(a));

/**
 * The publishable copy of a saved hand_histories row: a whitelist. Opponent
 * labels are free text (people type real names there), so they are replaced;
 * notes and the generated narrative are never copied.
 */
function sanitizeHand(row) {
  const data = row.hand_data || {};
  const opponents = (data.opponents || []).map((o, i) => ({
    id: num(o.id), label: `יריב ${i + 1}`, position: String(o.position || '').slice(0, 8), stack: num(o.stack),
  }));
  const streets = {};
  for (const name of STREETS) {
    const s = data.streets?.[name] || {};
    streets[name] = {
      ...(name === 'preflop' ? {} : { board: cards(s.board) }),
      actions: (s.actions || []).map(a => ({
        actor: actorId(a.actor),
        action: String(a.action || '').slice(0, 12),
        amount: a.amount === null || a.amount === undefined ? '' : String(a.amount).slice(0, 12),
      })),
    };
  }
  return {
    game_type: row.game_type,
    tournament_stage: row.tournament_stage || null,
    blind_sb: num(row.blind_sb), blind_bb: num(row.blind_bb), ante: num(row.ante) || 0,
    cash_stakes: row.cash_stakes ? String(row.cash_stakes).replace(/[^0-9./]/g, '').slice(0, 20) : null,
    players_count: num(row.players_count),
    hero_position: row.hero_position,
    hero_stack: num(row.hero_stack),
    hero_cards: cards(row.hero_cards),
    result: row.result,
    hero_profit: num(row.hero_profit),
    hand_data: {
      opponents,
      streets,
      showdown: {
        reached: !!data.showdown?.reached,
        opponent_cards: (data.showdown?.opponent_cards || []).map(cards),
      },
      ...(Array.isArray(data.pots) ? {
        pots: data.pots.map(p => ({
          amount: num(p.amount),
          eligible: (p.eligible || []).map(actorId),
          winners: (p.winners || []).map(actorId),
        })),
      } : {}),
    },
  };
}

/** All actions of the hand in playing order, each with its street. */
const flatActions = (hand) => STREETS.flatMap(street =>
  (hand.hand_data?.streets?.[street]?.actions || []).map(a => ({ ...a, street })));

/** The last street that has cards or actions. */
function lastStreet(hand) {
  const s = hand.hand_data?.streets || {};
  return [...STREETS].reverse().find(n => s[n]?.actions?.length || s[n]?.board?.length) || 'preflop';
}

/**
 * What the hero could do at a stop point. `stopIndex` is the number of actions
 * the reader sees (= index of the first hidden one).
 */
function voteOptions(hand, stopIndex) {
  const all = flatActions(hand);
  const street = all[stopIndex]?.street || lastStreet(hand);
  const aggressive = all.slice(0, stopIndex).some(a => a.street === street && AGGRESSIVE.includes(a.action));
  if (street === 'preflop') {
    // The blinds are a bet to everyone but an unraised big blind
    return hand.hero_position === 'BB' && !aggressive ? ['check', 'raise'] : ['fold', 'call', 'raise'];
  }
  return aggressive ? ['fold', 'call', 'raise'] : ['check', 'bet'];
}

/**
 * The points where a post can stop: before each of the hero's actions, and —
 * for a hand saved without a result ("?" in the wizard) — after the last one.
 */
function decisionPoints(hand) {
  const all = flatActions(hand);
  const points = all.flatMap((a, index) => (a.actor === 'hero'
    ? [{ stopIndex: index, street: a.street, action: a.action }] : []));
  if (hand.result === 'unknown') points.push({ stopIndex: all.length, street: lastStreet(hand), action: null });
  return points;
}

/** The hand as a reader who has not voted yet may see it. */
function truncateHand(hand, stopIndex) {
  const all = flatActions(hand);
  const stopStreet = all[stopIndex]?.street || lastStreet(hand);
  const streets = {};
  let seen = 0;
  STREETS.forEach((name, i) => {
    const s = hand.hand_data.streets[name] || { actions: [] };
    const visible = i <= STREETS.indexOf(stopStreet);
    streets[name] = {
      ...(name === 'preflop' ? {} : { board: visible ? s.board || [] : [] }),
      actions: visible ? (s.actions || []).slice(0, Math.max(0, stopIndex - seen)) : [],
    };
    seen += (s.actions || []).length;
  });
  const { result, hero_profit, ...rest } = hand;
  return {
    ...rest,
    result: 'unknown',
    hero_profit: null,
    hand_data: { opponents: hand.hand_data.opponents, streets, showdown: { reached: false, opponent_cards: [] } },
  };
}

/** http/https only; the server never fetches it. Returns '' for none, null for invalid. */
function cleanLink(raw) {
  const text = String(raw || '').trim();
  if (!text) return '';
  if (text.length > 500) return null;
  try {
    const u = new URL(text);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && u.hostname.includes('.') ? u.toString() : null;
  } catch { return null; }
}

/** Video id for links the site can embed (CSP allows youtube-nocookie only). */
function youtubeId(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^(www|m)\./, '');
    const id = host === 'youtu.be' ? u.pathname.slice(1)
      : host === 'youtube.com' ? (u.pathname === '/watch' ? u.searchParams.get('v') : u.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/)?.[1])
      : null;
    return /^[A-Za-z0-9_-]{11}$/.test(id || '') ? id : null;
  } catch { return null; }
}

/** Nickname posts never leak the real name, even if the nickname was removed since. */
const displayName = (identity, realName, nickname) => (identity === 'nickname' ? nickname || 'שחקן אנונימי' : realName);

module.exports = {
  SCHEMA_SQL, REPORTS_TO_HIDE, isCommunityPublic, hasCommunityAccess,
  sanitizeHand, decisionPoints, voteOptions, truncateHand, cleanLink, youtubeId, displayName,
};
