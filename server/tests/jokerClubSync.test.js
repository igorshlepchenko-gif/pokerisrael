// Joker Club sync removal selection — no network and no DB (pool is replaced before loading)
const { test } = require('node:test');
const assert = require('node:assert');

let existingRows = [];
let deleted = [];
require.cache[require.resolve('../config/db')] = { exports: {
  query: async (sql, params) => {
    if (/^\s*SELECT/.test(sql)) return { rows: existingRows };
    if (/^\s*DELETE/.test(sql)) deleted.push(params[0]);
    return { rows: [] };
  },
} };

const { syncJokerClub, normalize, selectRemovals, israelWallClock } = require('../services/jokerClubSync');

const row = (id, start_local, extra = {}) =>
  ({ id, external_id: `ext-${id}`, start_local, manually_edited: false, ...extra });
const ids = rows => rows.map(r => r.id);

test('israelWallClock follows Israel time in winter and summer', () => {
  assert.strictEqual(israelWallClock(new Date('2026-12-03T22:30:00Z')), '2026-12-04 00:30:00');
  assert.strictEqual(israelWallClock(new Date('2026-07-03T09:05:07Z')), '2026-07-03 12:05:07');
});

test('only upcoming, not manually edited rows are removal candidates and counted', () => {
  const now = '2026-12-03 12:00:00';
  const rows = [
    row(1, '2026-08-01 20:00:00'),
    row(2, '2026-12-03 11:59:00'),
    row(3, '2026-12-03 12:00:00'),
    row(4, '2026-12-03 12:01:00'),
    row(5, '2026-12-10 20:00:00'),
    row(6, '2026-12-11 20:00:00', { manually_edited: true }),
  ];
  const { toRemove, eligibleCount } = selectRemovals(rows, new Set(['ext-5']), now);
  assert.strictEqual(eligibleCount, 2);
  assert.deepStrictEqual(ids(toRemove), [4]);
});

const scraped = n => ({ name: `T${n}`, date_str: '01.01.99', start_time: `1${n}:00`, cost: 100 });
const listed = (id, n) => {
  const t = normalize(scraped(n));
  return row(id, '2099-01-01 20:00:00', { external_id: t.external_id, name: t.name, cost: t.cost, start_time: t.start_time });
};
const history = () => Array.from({ length: 150 }, (_, i) => row(1000 + i, '2000-01-01 20:00:00'));

async function run(rows, fresh) {
  existingRows = rows;
  deleted = [];
  return syncJokerClub(fresh);
}

test('a cancelled upcoming tournament is removed despite a long history', async () => {
  const result = await run([...history(), listed(1, 1), listed(2, 2), listed(3, 3), row(4, '2099-02-01 20:00:00')],
    [scraped(1), scraped(2), scraped(3)]);
  assert.deepStrictEqual(deleted, [4]);
  assert.strictEqual(result.removed, 1);
  assert.strictEqual(result.removeSkipped, undefined);
});

test('empty scrape deletes nothing', async () => {
  const result = await run([...history(), row(1, '2099-02-01 20:00:00')], []);
  assert.deepStrictEqual(deleted, []);
  assert.strictEqual(result.removeSkipped, 1);
});

test('suspicious drop among upcoming rows deletes nothing', async () => {
  const upcoming = [listed(1, 1), ...[2, 3, 4].map(i => row(i, '2099-02-01 20:00:00'))];
  const result = await run([...history(), ...upcoming], [scraped(1)]);
  assert.deepStrictEqual(deleted, []);
  assert.strictEqual(result.removeSkipped, 3);
});

test('manually edited and past rows survive a normal scrape', async () => {
  const result = await run(
    [row(1, '2000-01-01 20:00:00'), row(2, '2099-02-01 20:00:00', { manually_edited: true }), listed(3, 3)],
    [scraped(3)]);
  assert.deepStrictEqual(deleted, []);
  assert.strictEqual(result.removed, 0);
});
