// בדיקות להודעות "טורניר חדש" ולשעות השקט — בלי DB ובלי שליחה אמיתית
const { test } = require('node:test');
const assert = require('node:assert');
const { buildMessage, isQuietHour } = require('../services/userPush');

test('a single new tournament names its club and the tournament', () => {
  const m = buildMessage([{ venue: 'מועדון הנגב', name: 'טורניר שישי' }]);
  assert.strictEqual(m.title, '🃏 טורניר חדש במועדון הנגב');
  assert.strictEqual(m.body, 'טורניר שישי');
});

test('several tournaments in one club collapse to one message', () => {
  const m = buildMessage([
    { venue: 'א', name: 'x' }, { venue: 'א', name: 'y' }, { venue: 'א', name: 'z' },
  ]);
  assert.strictEqual(m.title, '🃏 3 טורנירים חדשים');
  assert.strictEqual(m.body, 'א');
});

test('many clubs are summarised instead of listed in full', () => {
  const m = buildMessage(['א', 'ב', 'ג', 'ד'].map((venue) => ({ venue, name: 'n' })));
  assert.strictEqual(m.title, '🃏 4 טורנירים חדשים');
  assert.strictEqual(m.body, 'א, ב ועוד 2');
});

test('nothing is sent at night, Israel time', () => {
  // 2026-12-21 is winter (UTC+2)
  assert.strictEqual(isQuietHour(new Date('2026-12-21T21:30:00Z')), true);  // 23:30
  assert.strictEqual(isQuietHour(new Date('2026-12-21T04:00:00Z')), true);  // 06:00
  assert.strictEqual(isQuietHour(new Date('2026-12-21T06:00:00Z')), false); // 08:00
  assert.strictEqual(isQuietHour(new Date('2026-12-21T10:00:00Z')), false); // 12:00
  assert.strictEqual(isQuietHour(new Date('2026-12-21T19:59:00Z')), false); // 21:59
  assert.strictEqual(isQuietHour(new Date('2026-12-21T20:00:00Z')), true);  // 22:00
});
