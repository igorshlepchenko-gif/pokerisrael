// בדיקות לכללי קהילת הידיים ולסינון — רצות בלי DB ובלי קריאה ל-API
const { test } = require('node:test');
const assert = require('node:assert');
const rules = require('../services/community');
const { moderate, STATUS_OF } = require('../services/moderation');

const c = (rank, suit) => ({ rank, suit });
const saved = {
  id: 5, user_id: 7, game_type: 'tournament', blind_sb: 100, blind_bb: 200, ante: 200, players_count: 8,
  hero_position: 'BTN', hero_stack: '40', hero_cards: [c('A', 's'), c('K', 'h')],
  result: 'lost', hero_profit: '-40', notes: 'דני שיחק', narrative: 'Seat 2: דני כהן',
  hand_data: {
    opponents: [{ id: 1, label: 'דני כהן', position: 'BB', stack: 55, phone: '0500000000' }],
    streets: {
      preflop: { actions: [{ actor: 'hero', action: 'raise', amount: '2.2' }, { actor: 1, action: 'call', amount: '1.2' }] },
      flop: { board: [c('2', 'c'), c('7', 'd'), c('J', 's')], actions: [{ actor: 1, action: 'check' }, { actor: 'hero', action: 'bet', amount: '3' }, { actor: 1, action: 'raise', amount: '9' }, { actor: 'hero', action: 'call', amount: '6' }] },
      turn: { board: [c('Q', 'h')], actions: [] },
      river: { board: [c('3', 's')], actions: [] },
    },
    showdown: { reached: true, opponent_cards: [[c('J', 'h'), c('J', 'd')]] },
  },
};
const hand = rules.sanitizeHand(saved);

test('a published hand carries no names, notes, narrative or ids', () => {
  const json = JSON.stringify(hand);
  for (const leak of ['דני', '0500000000', 'narrative', 'notes', 'user_id']) assert.ok(!json.includes(leak), leak);
  assert.equal(hand.hand_data.opponents[0].label, 'יריב 1');
});

test('stop points are the hero decisions; an unfinished hand adds the end', () => {
  assert.deepEqual(rules.decisionPoints(hand).map(p => [p.stopIndex, p.street]), [[0, 'preflop'], [3, 'flop'], [5, 'flop']]);
  const open = { ...hand, result: 'unknown' };
  assert.deepEqual(rules.decisionPoints(open).at(-1), { stopIndex: 6, street: 'river', action: null });
});

test('before voting nothing after the stop point is sent', () => {
  const cut = rules.truncateHand(hand, 5);
  assert.equal(cut.hand_data.streets.flop.actions.length, 3);
  assert.deepEqual(cut.hand_data.streets.turn, { board: [], actions: [] });
  assert.deepEqual(cut.hand_data.streets.river, { board: [], actions: [] });
  assert.deepEqual(cut.hand_data.showdown, { reached: false, opponent_cards: [] });
  assert.equal(cut.result, 'unknown');
  assert.equal(cut.hero_profit, null);
  assert.ok(!JSON.stringify(cut).includes('"Q"'));
  const early = rules.truncateHand(hand, 0);
  assert.equal(early.hand_data.streets.preflop.actions.length, 0);
  assert.deepEqual(early.hand_data.streets.flop.board, []);
});

test('vote choices follow what the hero is facing', () => {
  assert.deepEqual(rules.voteOptions(hand, 0), ['fold', 'call', 'raise']); // blinds are a bet
  assert.deepEqual(rules.voteOptions(hand, 3), ['check', 'bet']);
  assert.deepEqual(rules.voteOptions(hand, 5), ['fold', 'call', 'raise']);
  assert.deepEqual(rules.voteOptions({ ...hand, hero_position: 'BB' }, 0), ['check', 'raise']);
});

test('only plain web links are accepted, and YouTube ones are recognised', () => {
  assert.equal(rules.cleanLink(''), '');
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'not a link', 'https://user@evil.com']) {
    assert.equal(rules.cleanLink(bad), null, bad);
  }
  assert.equal(rules.youtubeId('https://youtu.be/abcdefghijk'), 'abcdefghijk');
  assert.equal(rules.youtubeId('https://www.youtube.com/watch?v=abcdefghijk&t=5'), 'abcdefghijk');
  assert.equal(rules.youtubeId('https://youtube.com.evil.com/watch?v=abcdefghijk'), null);
});

test('nickname posts never show the real name', () => {
  assert.equal(rules.displayName('nickname', 'ישראל ישראלי', 'shark'), 'shark');
  assert.equal(rules.displayName('nickname', 'ישראל ישראלי', null), 'שחקן אנונימי');
  assert.equal(rules.displayName('real', 'ישראל ישראלי', 'shark'), 'ישראל ישראלי');
});

test('closed by default: only admins and chosen testers until COMMUNITY_PUBLIC=true', () => {
  delete process.env.COMMUNITY_PUBLIC;
  assert.equal(rules.hasCommunityAccess({ role: 'player' }), false);
  assert.equal(rules.hasCommunityAccess(undefined), false);
  assert.equal(rules.hasCommunityAccess({ role: 'admin' }), true);
  assert.equal(rules.hasCommunityAccess({ role: 'player', community_access: true }), true);
  process.env.COMMUNITY_PUBLIC = 'true';
  assert.equal(rules.hasCommunityAccess(undefined), true);
  delete process.env.COMMUNITY_PUBLIC;
});

const fakeClient = (reply) => ({ beta: { messages: { create: async () => reply() } } });
const answer = (verdict, stop_reason = 'end_turn') => fakeClient(() => ({
  stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ verdict, reason: 'x' }) }],
}));

test('moderation publishes only on a clear allow', async () => {
  assert.equal(STATUS_OF[(await moderate({ comment: 'a' }, answer('allow'))).verdict], 'published');
  assert.equal(STATUS_OF[(await moderate({ comment: 'a' }, answer('reject'))).verdict], 'rejected');
  const broken = [
    answer('allow', 'refusal'), answer('allow', 'max_tokens'), answer('sure'),
    fakeClient(() => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'not json' }] })),
    fakeClient(() => { throw new Error('boom'); }),
  ];
  for (const client of broken) assert.equal((await moderate({ comment: 'a' }, client)).verdict, 'review');
  assert.equal((await moderate({ comment: 'a' }, null)).verdict, 'review');
});
