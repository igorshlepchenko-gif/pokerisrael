// בדיקות להודעות "טורניר חדש" ולשעות השקט — בלי DB ובלי שליחה אמיתית
const { test } = require('node:test');
const assert = require('node:assert');
const { buildMessage, buildReminder, isQuietHour, israelParts, wantsNew, wantsReminder } = require('../services/userPush');

const SUN = 0, MON = 1;
const rule = (venues = [], days = []) => ({ venues: new Map(venues), days });

test('a club without days wants every new tournament; with days only those days', () => {
  const any = rule([[7, null]]), sundays = rule([[7, [SUN]]]);
  assert.strictEqual(wantsNew(any, { venue_id: 7, dow: MON }), true);
  assert.strictEqual(wantsNew(sundays, { venue_id: 7, dow: SUN }), true);
  assert.strictEqual(wantsNew(sundays, { venue_id: 7, dow: MON }), false);
  assert.strictEqual(wantsNew(sundays, { venue_id: 8, dow: SUN }), false, 'other club');
});

test('favourite days apply to every club', () => {
  const r = rule([], [SUN]);
  assert.strictEqual(wantsNew(r, { venue_id: 99, dow: SUN }), true);
  assert.strictEqual(wantsNew(r, { venue_id: 99, dow: MON }), false);
});

test('reminders only come from days the user picked explicitly', () => {
  const followOnly = rule([[7, null]]);
  assert.strictEqual(wantsReminder(followOnly, { venue_id: 7 }, SUN), false, 'following a club alone is not a reminder');
  const suitsSunday = rule([[7, [SUN]]]);
  assert.strictEqual(wantsReminder(suitsSunday, { venue_id: 7 }, SUN), true);
  assert.strictEqual(wantsReminder(suitsSunday, { venue_id: 7 }, MON), false);
  assert.strictEqual(wantsReminder(suitsSunday, { venue_id: 8 }, SUN), false, 'only that club');
  assert.strictEqual(wantsReminder(rule([], [SUN]), { venue_id: 8 }, SUN), true, 'any club on a favourite day');
});

test('reminder text names the time and the club', () => {
  const one = buildReminder([{ venue: 'SUITS', name: 'טורניר ראשון', at: '21:00' }]);
  assert.strictEqual(one.title, '⏰ היום ב-21:00 בSUITS');
  assert.match(one.body, /טורניר ראשון/);
  const many = buildReminder([{ venue: 'א', name: 'x', at: '20:00' }, { venue: 'ב', name: 'y', at: '21:00' }, { venue: 'ג', name: 'z', at: '22:00' }]);
  assert.strictEqual(many.title, '⏰ היום 3 טורנירים שמעניינים אותך');
  assert.strictEqual(many.body, 'א 20:00, ב 21:00 ועוד 1');
});

test('Israel time parts: date, weekday and clock', () => {
  const p = israelParts(new Date('2026-12-20T19:30:00Z')); // Sunday 21:30 in Israel (UTC+2)
  assert.deepStrictEqual([p.date, p.dow, p.hour, p.minute, p.local], ['2026-12-20', 0, 21, 30, '2026-12-20 21:30']);
  const q = israelParts(new Date('2026-12-20T22:30:00Z')); // already Monday 00:30
  assert.deepStrictEqual([q.date, q.dow], ['2026-12-21', 1]);
});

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

test('a picked-tournament reminder names the club, the start time and the tournament', () => {
  const m = require('../services/userPush').buildPickedReminder({ venue: 'SUITS', name: 'טורניר ראשון', at: '21:00' });
  assert.strictEqual(m.title, '⏰ הטורניר בSUITS מתחיל ב-21:00');
  assert.match(m.body, /טורניר ראשון/);
});
