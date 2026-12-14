const pool = require('../config/db');
const rules = require('../services/community');
const { moderate, STATUS_OF } = require('../services/moderation');

const PAGE = 20;
const id = (v) => (/^[1-9]\d{0,8}$/.test(String(v)) ? Number(v) : null);
const text = (v, max) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length > max ? null : s;
};
const fail = (res, status, message) => res.status(status).json({ message });

// Every handler is async; Express 4 does not catch rejections on its own
const wrap = (fn) => (req, res) => fn(req, res).catch((err) => {
  console.error('[community]', err);
  if (!res.headersSent) fail(res, 500, 'שגיאת שרת');
});

async function getProfile(userId) {
  const r = await pool.query('SELECT * FROM community_profiles WHERE user_id = $1', [userId]);
  return r.rows[0] || { nickname: null, default_identity: 'real', rules_accepted_at: null, blocked_at: null };
}

/**
 * The checks shared by posting and commenting. Sends the response and returns
 * null when the user may not publish.
 */
async function publisher(req, res) {
  const profile = await getProfile(req.user.id);
  if (profile.blocked_at) { fail(res, 403, 'הפרסום בקהילה חסום עבורך'); return null; }
  if (!profile.rules_accepted_at) {
    res.status(403).json({ code: 'RULES', message: 'יש לאשר את תקנון הקהילה לפני הפרסום הראשון' });
    return null;
  }
  const identity = req.body.identity === undefined ? profile.default_identity : req.body.identity;
  if (!['real', 'nickname'].includes(identity)) { fail(res, 400, 'בחירת זהות לא תקינה'); return null; }
  if (identity === 'nickname' && !profile.nickname) { fail(res, 400, 'יש להגדיר כינוי לפני פרסום בכינוי'); return null; }
  return { identity };
}

// ── Profile ───────────────────────────────────────────────────────────────────
const profileView = (user, p) => ({
  real_name: user.name, nickname: p.nickname, default_identity: p.default_identity,
  rules_accepted: !!p.rules_accepted_at, blocked: !!p.blocked_at,
});

exports.getMe = wrap(async (req, res) => res.json(profileView(req.user, await getProfile(req.user.id))));

exports.updateMe = wrap(async (req, res) => {
  const current = await getProfile(req.user.id);
  let { nickname, default_identity: identity } = current;

  if (req.body.nickname !== undefined) {
    const next = text(req.body.nickname, 30);
    if (next === null || (next && next.length < 2)) return fail(res, 400, 'כינוי באורך 2 עד 30 תווים');
    if (next && next !== current.nickname) {
      const check = await moderate({ nickname: next });
      // A nickname is shown everywhere, so anything short of a clear yes is refused
      if (check.verdict !== 'allow') return fail(res, 400, check.reason || 'הכינוי לא אושר, נסה כינוי אחר');
    }
    nickname = next || null;
  }
  if (req.body.default_identity !== undefined) identity = req.body.default_identity;
  if (!['real', 'nickname'].includes(identity)) return fail(res, 400, 'בחירת זהות לא תקינה');
  if (identity === 'nickname' && !nickname) return fail(res, 400, 'יש להגדיר כינוי');

  try {
    const r = await pool.query(
      `INSERT INTO community_profiles (user_id, nickname, default_identity, rules_accepted_at)
       VALUES ($1, $2, $3, CASE WHEN $4::boolean THEN NOW() END)
       ON CONFLICT (user_id) DO UPDATE SET
         nickname = EXCLUDED.nickname, default_identity = EXCLUDED.default_identity,
         rules_accepted_at = COALESCE(community_profiles.rules_accepted_at, EXCLUDED.rules_accepted_at)
       RETURNING *`,
      [req.user.id, nickname, identity, req.body.accept_rules === true]
    );
    res.json(profileView(req.user, r.rows[0]));
  } catch (err) {
    if (err.code === '23505') return fail(res, 409, 'הכינוי תפוס');
    throw err;
  }
});

// ── Posts ─────────────────────────────────────────────────────────────────────
const AUTHOR_JOIN = `JOIN users u ON u.id = x.user_id
  LEFT JOIN community_profiles cp ON cp.user_id = x.user_id`;

const listItem = (row, viewer) => ({
  id: row.id,
  title: row.title,
  author: rules.displayName(row.identity, row.name, row.nickname),
  mine: viewer?.id === row.user_id,
  status: row.status,
  created_at: row.created_at,
  game_type: row.hand?.game_type || null,
  hero_cards: row.hand?.hero_cards || null,
  hero_position: row.hand?.hero_position || null,
  has_link: !!row.link_url,
  votes: row.votes,
  comments: row.comments,
});

exports.listPosts = wrap(async (req, res) => {
  const viewerId = req.user?.id || 0;
  const offset = Math.min(Math.max(parseInt(req.query.offset) || 0, 0), 100000);
  // Authors also see their own posts that are waiting or were rejected
  const where = [`(x.status = 'published' OR x.user_id = $1)`];
  const commentCount = `(SELECT COUNT(*) FROM post_comments c WHERE c.post_id = x.id AND c.status = 'published')::int`;
  if (req.query.type === 'tournament') where.push(`x.hand->>'game_type' IN ('tournament', 'tournament_online')`);
  if (req.query.type === 'cash') where.push(`x.hand->>'game_type' IN ('cash', 'cash_online')`);
  if (req.query.venue === 'online') where.push(`x.hand->>'game_type' IN ('tournament_online', 'cash_online')`);
  if (req.query.venue === 'live') where.push(`x.hand->>'game_type' IN ('tournament', 'cash')`);
  if (req.query.sort === 'unanswered') where.push(`${commentCount} = 0`);
  const order = req.query.sort === 'active' ? 'x.last_activity_at DESC' : 'x.created_at DESC';

  const r = await pool.query(
    `SELECT x.id, x.user_id, x.title, x.hand, x.link_url, x.identity, x.status, x.created_at,
            u.name, cp.nickname,
            (SELECT COUNT(*) FROM post_votes v WHERE v.post_id = x.id)::int AS votes,
            ${commentCount} AS comments
     FROM hand_posts x ${AUTHOR_JOIN}
     WHERE ${where.join(' AND ')}
     ORDER BY ${order}, x.id DESC
     LIMIT ${PAGE + 1} OFFSET $2`,
    [viewerId, offset]
  );
  res.json({ posts: r.rows.slice(0, PAGE).map(row => listItem(row, req.user)), more: r.rows.length > PAGE });
});

/** A post the viewer is allowed to open, or null. */
async function visiblePost(postId, viewer) {
  if (!postId) return null;
  const r = await pool.query(`SELECT x.*, u.name, cp.nickname FROM hand_posts x ${AUTHOR_JOIN} WHERE x.id = $1`, [postId]);
  const post = r.rows[0];
  if (!post) return null;
  const allowed = post.status === 'published' || post.user_id === viewer?.id || viewer?.role === 'admin';
  return allowed ? post : null;
}

async function postView(post, viewer) {
  const viewerId = viewer?.id || 0;
  const [votes, comments] = await Promise.all([
    pool.query('SELECT user_id, choice FROM post_votes WHERE post_id = $1', [post.id]),
    pool.query(
      `SELECT x.id, x.user_id, x.parent_id, x.body, x.identity, x.status, x.status_reason, x.created_at,
              u.name, cp.nickname,
              (SELECT COUNT(*) FROM comment_likes l WHERE l.comment_id = x.id)::int AS likes,
              EXISTS (SELECT 1 FROM comment_likes l WHERE l.comment_id = x.id AND l.user_id = $2) AS liked
       FROM post_comments x ${AUTHOR_JOIN}
       WHERE x.post_id = $1 AND (x.status = 'published' OR x.user_id = $2)
       ORDER BY x.created_at, x.id`,
      [post.id, viewerId]
    ),
  ]);
  const mine = post.user_id === viewerId;
  const myVote = votes.rows.find(v => v.user_id === viewerId)?.choice || null;
  const hasVote = !!post.hand && post.stop_index !== null;
  const revealed = !hasVote || mine || !!myVote;
  const results = {};
  if (hasVote && revealed) for (const v of votes.rows) results[v.choice] = (results[v.choice] || 0) + 1;

  return {
    id: post.id,
    title: post.title,
    body: post.body,
    author: rules.displayName(post.identity, post.name, post.nickname),
    identity: mine ? post.identity : undefined,
    mine,
    status: post.status,
    status_reason: mine ? post.status_reason : undefined,
    created_at: post.created_at,
    link_url: post.link_url,
    youtube_id: post.link_url ? rules.youtubeId(post.link_url) : null,
    hand: !post.hand ? null : revealed ? post.hand : rules.truncateHand(post.hand, post.stop_index),
    vote: !hasVote ? null : {
      options: post.vote_options,
      mine: myVote,
      revealed,
      total: votes.rows.length,
      results: revealed ? results : null,
    },
    comments: comments.rows.map(c => ({
      id: c.id,
      parent_id: c.parent_id,
      body: c.body,
      author: rules.displayName(c.identity, c.name, c.nickname),
      is_post_author: c.user_id === post.user_id && c.identity === post.identity,
      identity: c.user_id === viewerId ? c.identity : undefined,
      mine: c.user_id === viewerId,
      status: c.status,
      status_reason: c.user_id === viewerId ? c.status_reason : undefined,
      created_at: c.created_at,
      likes: c.likes,
      liked: c.liked,
    })),
  };
}

exports.getPost = wrap(async (req, res) => {
  const post = await visiblePost(id(req.params.id), req.user);
  if (!post) return fail(res, 404, 'הפוסט לא נמצא');
  res.json(await postView(post, req.user));
});

/**
 * The one hand shown inside the tournament list: the votable post with the most
 * votes and comments in the last 48 hours, else the newest one. The viewer's
 * own posts come last — there is nothing to guess there.
 */
exports.spotlight = wrap(async (req, res) => {
  const recent = (table, extra = '') =>
    `(SELECT COUNT(*) FROM ${table} t WHERE t.post_id = x.id AND t.created_at > NOW() - INTERVAL '48 hours'${extra})`;
  const r = await pool.query(
    `SELECT x.*, u.name, cp.nickname FROM hand_posts x ${AUTHOR_JOIN}
     WHERE x.status = 'published' AND x.hand IS NOT NULL AND x.stop_index IS NOT NULL
     ORDER BY (x.user_id = $1),
              ${recent('post_votes')} + ${recent('post_comments', " AND t.status = 'published'")} DESC,
              x.created_at DESC, x.id DESC
     LIMIT 1`,
    [req.user?.id || 0]
  );
  if (!r.rows[0]) return res.json({ post: null });
  const { comments, ...post } = await postView(r.rows[0], req.user);
  res.json({ post: { ...post, comment_count: comments.filter(c => c.status === 'published').length } });
});

/** The stop points of one of the user's saved hands, for the share screen. */
async function ownHand(userId, handId) {
  if (!handId) return null;
  const r = await pool.query('SELECT * FROM hand_histories WHERE id = $1 AND user_id = $2', [handId, userId]);
  return r.rows[0] ? rules.sanitizeHand(r.rows[0]) : null;
}

exports.shareOptions = wrap(async (req, res) => {
  const hand = await ownHand(req.user.id, id(req.params.handId));
  if (!hand) return fail(res, 404, 'יד לא נמצאה');
  res.json({ points: rules.decisionPoints(hand) });
});

exports.createPost = wrap(async (req, res) => {
  const who = await publisher(req, res);
  if (!who) return;

  const title = text(req.body.title, 120);
  const body = text(req.body.body, 3000);
  const link = rules.cleanLink(req.body.link_url);
  if (!title || title.length < 3) return fail(res, 400, 'כותרת באורך 3 עד 120 תווים');
  if (body === null) return fail(res, 400, 'הטקסט ארוך מ-3000 תווים');
  if (link === null) return fail(res, 400, 'קישור לא תקין');

  let hand = null;
  let stopIndex = null;
  if (req.body.hand_id !== undefined && req.body.hand_id !== null) {
    hand = await ownHand(req.user.id, id(req.body.hand_id));
    if (!hand) return fail(res, 404, 'יד לא נמצאה');
    const stop = req.body.stop_index;
    if (stop !== null && stop !== undefined) {
      if (!rules.decisionPoints(hand).some(p => p.stopIndex === stop)) return fail(res, 400, 'נקודת העצירה לא תקינה');
      stopIndex = stop;
    }
  }
  if (!hand && !link) return fail(res, 400, 'יש לצרף יד או קישור');

  const check = await moderate({ title, body, ...(link ? { link } : {}) });
  if (check.verdict === 'reject') return fail(res, 422, check.reason || 'הפוסט לא אושר לפרסום');

  const r = await pool.query(
    `INSERT INTO hand_posts (user_id, title, body, hand, stop_index, vote_options, link_url, identity, status, status_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, status`,
    [req.user.id, title, body || null,
      hand && JSON.stringify(hand), stopIndex,
      stopIndex === null ? null : JSON.stringify(rules.voteOptions(hand, stopIndex)),
      link || null, who.identity, STATUS_OF[check.verdict], check.reason || null]
  );
  res.status(201).json(r.rows[0]);
});

// Change the shown identity of something already published, or delete it
const ownerActions = (table) => ({
  setIdentity: wrap(async (req, res) => {
    const who = await publisher(req, res);
    if (!who) return;
    const r = await pool.query(
      `UPDATE ${table} SET identity = $1 WHERE id = $2 AND user_id = $3 RETURNING id`,
      [who.identity, id(req.params.id), req.user.id]
    );
    if (!r.rows[0]) return fail(res, 404, 'לא נמצא');
    res.json({ identity: who.identity });
  }),
  remove: wrap(async (req, res) => {
    const r = await pool.query(
      `DELETE FROM ${table} WHERE id = $1 AND (user_id = $2 OR $3) RETURNING id`,
      [id(req.params.id), req.user.id, req.user.role === 'admin']
    );
    if (!r.rows[0]) return fail(res, 404, 'לא נמצא');
    res.json({ message: 'נמחק' });
  }),
});
exports.postOwner = ownerActions('hand_posts');
exports.commentOwner = ownerActions('post_comments');

exports.vote = wrap(async (req, res) => {
  const post = await visiblePost(id(req.params.id), req.user);
  if (!post || post.status !== 'published') return fail(res, 404, 'הפוסט לא נמצא');
  if (post.stop_index === null || !post.vote_options?.includes(req.body.choice)) return fail(res, 400, 'הצבעה לא תקינה');
  if (post.user_id === req.user.id) return fail(res, 400, 'אי אפשר להצביע על יד שלך');
  // The first vote stands: after it the answer is on screen
  await pool.query(
    'INSERT INTO post_votes (post_id, user_id, choice) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
    [post.id, req.user.id, req.body.choice]
  );
  res.json(await postView(post, req.user));
});

// ── Comments ──────────────────────────────────────────────────────────────────
exports.createComment = wrap(async (req, res) => {
  const who = await publisher(req, res);
  if (!who) return;
  const post = await visiblePost(id(req.params.id), req.user);
  if (!post || post.status !== 'published') return fail(res, 404, 'הפוסט לא נמצא');

  const body = text(req.body.body, 1500);
  if (!body) return fail(res, 400, 'תגובה באורך עד 1500 תווים');

  let parentId = null;
  if (req.body.parent_id) {
    const parent = (await pool.query(
      `SELECT id, parent_id FROM post_comments WHERE id = $1 AND post_id = $2 AND status = 'published'`,
      [id(req.body.parent_id), post.id]
    )).rows[0];
    if (!parent) return fail(res, 404, 'התגובה שעליה ענית לא נמצאה');
    parentId = parent.parent_id || parent.id; // one level of threading
  }

  const check = await moderate({ post_title: post.title, comment: body });
  if (check.verdict === 'reject') return fail(res, 422, check.reason || 'התגובה לא אושרה לפרסום');

  const r = await pool.query(
    `INSERT INTO post_comments (post_id, user_id, parent_id, body, identity, status, status_reason)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, status`,
    [post.id, req.user.id, parentId, body, who.identity, STATUS_OF[check.verdict], check.reason || null]
  );
  if (check.verdict === 'allow') {
    await pool.query('UPDATE hand_posts SET last_activity_at = NOW() WHERE id = $1', [post.id]);
  }
  res.status(201).json(r.rows[0]);
});

exports.toggleLike = wrap(async (req, res) => {
  const commentId = id(req.params.id);
  const removed = await pool.query('DELETE FROM comment_likes WHERE comment_id = $1 AND user_id = $2 RETURNING 1', [commentId, req.user.id]);
  if (!removed.rows.length) {
    await pool.query(
      `INSERT INTO comment_likes (comment_id, user_id)
       SELECT id, $2 FROM post_comments WHERE id = $1 AND status = 'published' ON CONFLICT DO NOTHING`,
      [commentId, req.user.id]
    );
  }
  res.json({ liked: !removed.rows.length });
});

// ── Reports ───────────────────────────────────────────────────────────────────
const TABLES = { post: 'hand_posts', comment: 'post_comments' };

exports.report = wrap(async (req, res) => {
  const table = TABLES[req.body.target_type];
  const targetId = id(req.body.target_id);
  if (!table || !targetId) return fail(res, 400, 'דיווח לא תקין');
  const exists = await pool.query(`SELECT 1 FROM ${table} WHERE id = $1 AND status = 'published'`, [targetId]);
  if (!exists.rows.length) return fail(res, 404, 'התוכן לא נמצא');

  await pool.query(
    `INSERT INTO content_reports (target_type, target_id, user_id, reason) VALUES ($1,$2,$3,$4)
     ON CONFLICT (target_type, target_id, user_id) DO NOTHING`,
    [req.body.target_type, targetId, req.user.id, text(req.body.reason, 300) || null]
  );
  await pool.query(
    `UPDATE ${table} SET status = 'hidden', status_reason = 'הוסתר בעקבות דיווחים, ממתין לבדיקה'
     WHERE id = $1 AND status = 'published'
       AND (SELECT COUNT(*) FROM content_reports
            WHERE target_type = $2 AND target_id = $1 AND resolved_at IS NULL) >= $3`,
    [targetId, req.body.target_type, rules.REPORTS_TO_HIDE]
  );
  res.json({ message: 'הדיווח התקבל, תודה' });
});

// ── Admin ─────────────────────────────────────────────────────────────────────
const queueSql = (type, table, title, postId) => `
  SELECT '${type}' AS type, x.id, ${postId} AS post_id, ${title} AS title, x.body, x.status, x.status_reason,
         x.created_at, x.user_id, u.name AS user_name, u.email AS user_email, cp.nickname, x.identity,
         (cp.blocked_at IS NOT NULL) AS blocked,
         (SELECT COUNT(*) FROM content_reports r WHERE r.target_type = '${type}' AND r.target_id = x.id AND r.resolved_at IS NULL)::int AS reports,
         (SELECT string_agg(r.reason, ' | ') FROM content_reports r WHERE r.target_type = '${type}' AND r.target_id = x.id AND r.resolved_at IS NULL) AS report_reasons
  FROM ${table} x ${AUTHOR_JOIN}
  WHERE x.status IN ('pending', 'hidden')
     OR EXISTS (SELECT 1 FROM content_reports r WHERE r.target_type = '${type}' AND r.target_id = x.id AND r.resolved_at IS NULL)`;

exports.adminQueue = wrap(async (req, res) => {
  const [queue, blocked] = await Promise.all([
    pool.query(`${queueSql('post', 'hand_posts', 'x.title', 'x.id')}
      UNION ALL ${queueSql('comment', 'post_comments', 'NULL', 'x.post_id')}
      ORDER BY created_at LIMIT 200`),
    pool.query(`SELECT cp.user_id, cp.nickname, cp.blocked_at, u.name AS user_name, u.email AS user_email
      FROM community_profiles cp JOIN users u ON u.id = cp.user_id
      WHERE cp.blocked_at IS NOT NULL ORDER BY cp.blocked_at DESC`),
  ]);
  res.json({ items: queue.rows, blocked: blocked.rows, public: rules.isCommunityPublic() });
});

exports.adminDecide = wrap(async (req, res) => {
  const table = TABLES[req.params.type];
  const targetId = id(req.params.id);
  const status = { approve: 'published', reject: 'rejected' }[req.body.action];
  if (!table || !targetId || !status) return fail(res, 400, 'פעולה לא תקינה');
  const r = await pool.query(
    `UPDATE ${table} SET status = $1, status_reason = $2 WHERE id = $3 RETURNING id`,
    [status, status === 'rejected' ? 'לא אושר על ידי מנהל' : null, targetId]
  );
  if (!r.rows[0]) return fail(res, 404, 'לא נמצא');
  await pool.query(
    'UPDATE content_reports SET resolved_at = NOW() WHERE target_type = $1 AND target_id = $2 AND resolved_at IS NULL',
    [req.params.type, targetId]
  );
  res.json({ status });
});

exports.adminBlock = wrap(async (req, res) => {
  const userId = id(req.params.id);
  if (!userId || typeof req.body.blocked !== 'boolean') return fail(res, 400, 'פעולה לא תקינה');
  await pool.query(
    `INSERT INTO community_profiles (user_id, blocked_at)
     SELECT id, CASE WHEN $2::boolean THEN NOW() END FROM users WHERE id = $1
     ON CONFLICT (user_id) DO UPDATE SET blocked_at = EXCLUDED.blocked_at`,
    [userId, req.body.blocked]
  );
  res.json({ blocked: req.body.blocked });
});
