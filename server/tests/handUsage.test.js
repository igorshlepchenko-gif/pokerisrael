// בדיקות לדוח השימוש ברישום ידיים — רצות בלי DB
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-hand-usage';
const { test } = require('node:test');
const assert = require('node:assert');
const express = require('express');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { classifyHand, indexNarrationLogs, monthlyUsage, listHands, recordHandSave } = require('../services/handUsage');

const cards = [{ rank: 'A', suit: 's' }, { rank: 'K', suit: 'h' }];
const row = (over) => ({
  hand_id: 1, user_id: 7, entry_source: null, used_audio: false, created_at: '2026-10-05T10:00:00Z',
  hero_cards: cards, hero_position: 'BTN', user_name: 'דנה', user_email: 'dana@example.com', ...over,
});
const handoff = (over) => ({
  user_id: 7, session_id: 's1', kind: 'handoff', created_at: '2026-10-05T09:50:00Z',
  details: { wizardState: { hero_cards: [cards[1], cards[0]], hero_position: 'CO' }, overrides: { hero_position: 'BTN' } }, ...over,
});
const transcribe = { user_id: 7, session_id: 's1', kind: 'transcribe', error: null, created_at: '2026-10-05T09:45:00Z' };
const classify = (r, logs = []) => classifyHand(r, indexNarrationLogs(logs));

test('recorded source is used as is', () => {
  assert.deepEqual(classify(row({ entry_source: 'ai', used_audio: true })), { flow: 'ai', inferred: false, usedAudio: true });
  assert.deepEqual(classify(row({ entry_source: 'regular' }), [handoff()]), { flow: 'regular', inferred: false, usedAudio: false });
});

test('old hand: before the AI entry existed it can only be regular', () => {
  assert.equal(classify(row({ created_at: '2026-07-01T10:00:00Z' })).flow, 'regular');
});

test('old hand: matching handoff means AI, with voice when that session transcribed', () => {
  assert.deepEqual(classify(row(), [transcribe, handoff()]), { flow: 'ai', inferred: true, usedAudio: true });
  assert.deepEqual(classify(row(), [handoff()]), { flow: 'ai', inferred: true, usedAudio: false });
});

test('old hand: no AI activity by that player means regular', () => {
  assert.equal(classify(row(), [handoff({ user_id: 8 })]).flow, 'regular');
  // first AI use only after the hand was saved
  assert.equal(classify(row(), [handoff({ created_at: '2026-10-09T10:00:00Z' })]).flow, 'regular');
});

test('old hand: no evidence either way stays unknown', () => {
  const other = handoff({ details: { wizardState: { hero_cards: cards, hero_position: 'SB' } } });
  assert.equal(classify(row(), [other]).flow, 'unknown');
  // handoff too long before the save
  assert.equal(classify(row(), [handoff({ created_at: '2026-09-20T09:00:00Z' })]).flow, 'unknown');
  // released but not yet logged
  assert.equal(classify(row({ created_at: '2026-09-10T10:00:00Z' })).flow, 'unknown');
});

test('monthly usage counts distinct users per flow, with Israel-time months and no gaps', () => {
  const rows = [
    row({ hand_id: 1, entry_source: 'regular' }),
    row({ hand_id: 2, entry_source: 'regular' }),
    row({ hand_id: 3, entry_source: 'ai', used_audio: true }),
    row({ hand_id: 4, user_id: 8, entry_source: 'regular' }),
    // 22:30 UTC on 31.10 is already November in Israel
    row({ hand_id: 5, user_id: 8, entry_source: 'ai', created_at: '2026-10-31T22:30:00Z' }),
  ];
  // tried the AI entry, saved nothing
  const logs = [{ user_id: 9, kind: 'parse', created_at: '2026-12-01T10:00:00Z' }];
  const months = monthlyUsage(rows, logs, new Date('2027-01-15T10:00:00Z'));
  assert.deepEqual(months.map(m => m.month), ['2026-10', '2026-11', '2026-12', '2027-01']);
  const [oct, nov, dec, jan] = months;
  assert.deepEqual([oct.regular, oct.ai, oct.audio, oct.unknown, oct.total], [2, 1, 1, 0, 2]);
  assert.deepEqual(oct.hands, { regular: 3, ai: 1, unknown: 0 });
  assert.deepEqual([nov.regular, nov.ai, nov.total], [0, 1, 1]);
  assert.deepEqual([dec.ai, dec.audio, dec.total, dec.hands.ai], [1, 0, 1, 0]);
  assert.equal(jan.total, 0);
  assert.deepEqual(monthlyUsage([], []), []);
});

test('list filters by flow and user, and paginates', () => {
  const rows = [
    row({ hand_id: 1, entry_source: 'ai', used_audio: true }),
    row({ hand_id: 2, entry_source: 'regular', user_id: 8, user_name: 'יוסי', user_email: 'yossi@example.com' }),
    row({ hand_id: 3, entry_source: 'regular' }),
  ];
  assert.deepEqual(listHands(rows, [], { flow: 'audio' }).hands.map(h => h.hand_id), [1]);
  assert.deepEqual(listHands(rows, [], { search: 'YOSSI' }).hands.map(h => h.hand_id), [2]);
  const page = listHands(rows, [], { limit: 1, offset: 1 });
  assert.deepEqual([page.total, page.users, page.hands.length, page.hands[0].hand_id], [3, 2, 1, 2]);
});

test('recording never throws, so a statistics failure cannot fail a save', async () => {
  const original = console.error;
  console.error = () => {};
  try {
    await recordHandSave({ query: async () => { throw new Error('boom'); } }, { handId: 1, userId: 7, body: {} });
  } finally { console.error = original; }
});

test('admin endpoints reject anonymous and non-admin users, and answer an admin', async (t) => {
  // pool is stubbed — no query reaches a database
  let role = 'user';
  t.mock.method(pool, 'query', async (sql) => {
    if (sql.includes('FROM users WHERE id')) return { rows: [{ id: 1, role, is_active: true, token_version: 0 }] };
    return { rows: [] };
  });
  const app = express();
  app.use(require('cookie-parser')());
  app.use('/api/admin', require('../routes/admin'));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/admin`;
  const headers = { Authorization: `Bearer ${jwt.sign({ id: 1, tokenVersion: 0 }, process.env.JWT_SECRET)}` };

  for (const path of ['/hands', '/hands/usage']) {
    assert.equal((await fetch(base + path)).status, 401);
    role = 'user';
    assert.equal((await fetch(base + path, { headers })).status, 403);
    role = 'venue_owner';
    assert.equal((await fetch(base + path, { headers })).status, 403);
    role = 'admin';
    assert.equal((await fetch(base + path, { headers })).status, 200);
  }
  assert.equal((await fetch(`${base}/hands?flow=bogus`, { headers })).status, 400);
  assert.equal((await fetch(`${base}/hands?limit=-1`, { headers })).status, 400);
});
