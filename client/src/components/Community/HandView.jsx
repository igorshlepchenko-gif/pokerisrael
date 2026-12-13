import { ACTION_LABELS, STREET_LABELS } from '../../utils/communityAccess';

const SUITS = { s: '♠', h: '♥', d: '♦', c: '♣' };
const STREETS = ['preflop', 'flop', 'turn', 'river'];

// A stylesheet rule overrides the dir attribute here, so direction is set inline
const LTR = { direction: 'ltr', unicodeBidi: 'isolate' };

export function Card({ card }) {
  const red = card.suit === 'h' || card.suit === 'd';
  return (
    <span style={LTR} className={`inline-flex items-center justify-center min-w-[2rem] px-1 py-1 rounded-md bg-white font-black text-sm font-mono ${red ? 'text-red-600' : 'text-slate-900'}`}>
      {card.rank}{SUITS[card.suit]}
    </span>
  );
}

export function Cards({ cards, className = '' }) {
  return (
    <span style={LTR} className={`flex gap-1 ${className}`}>{(cards || []).map((c, i) => <Card key={i} card={c} />)}</span>
  );
}

export const gameLabel = (hand) => {
  if (!hand) return '';
  const online = hand.game_type?.endsWith('_online') ? ' אונליין' : '';
  if (hand.game_type?.startsWith('tournament')) return `טורניר${online}`;
  return `קאש${online}${hand.cash_stakes ? ` ${hand.cash_stakes}₪` : ''}`;
};

/**
 * A hand street by street. It draws whatever the server sent — before a vote
 * that is only the part up to the stop point, marked by `stopped`.
 */
export default function HandView({ hand, stopped }) {
  const data = hand.hand_data || {};
  const opponents = data.opponents || [];
  const tournament = hand.game_type?.startsWith('tournament');
  const unit = tournament ? 'BB' : '₪';
  const who = (actor) => {
    if (actor === 'hero') return 'הירו';
    const o = opponents.find(x => x.id === actor);
    return o ? `${o.label} (${o.position})` : 'יריב';
  };
  const shown = (data.showdown?.opponent_cards || [])
    .map((list, i) => ({ list, opp: opponents[i] }))
    .filter(x => x.list?.length);

  return (
    <div className="rounded-2xl border border-slate-700 bg-slate-800/50 p-4 space-y-3">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="text-xs text-slate-400">
          {gameLabel(hand)}
          {hand.blind_sb && hand.blind_bb ? <span className="font-mono"> · <bdi>{hand.blind_sb}/{hand.blind_bb}</bdi></span> : null}
          {hand.players_count ? ` · ${hand.players_count} שחקנים` : ''}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-slate-400">הירו · <bdi>{hand.hero_position}</bdi>{hand.hero_stack ? <> · <bdi>{hand.hero_stack}{unit}</bdi></> : null}</span>
          <Cards cards={hand.hero_cards} />
        </div>
      </div>

      {opponents.length > 0 && (
        <p className="text-xs text-slate-500">
          {opponents.map(o => `${o.label}: ${o.position}${o.stack ? ` (${o.stack}${unit})` : ''}`).join(' · ')}
        </p>
      )}

      {STREETS.map(name => {
        const street = data.streets?.[name];
        if (!street?.actions?.length && !street?.board?.length) return null;
        return (
          <div key={name} className="border-t border-slate-700/60 pt-2">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-bold text-blue-400">{STREET_LABELS[name]}</span>
              <Cards cards={street.board} />
            </div>
            <ul className="text-sm text-slate-300 space-y-0.5">
              {street.actions.map((a, i) => (
                <li key={i} className={a.actor === 'hero' ? 'font-bold text-slate-100' : ''}>
                  {who(a.actor)}: {ACTION_LABELS[a.action] || a.action}
                  {a.amount ? <bdi className="font-mono"> {a.amount}</bdi> : null}
                </li>
              ))}
            </ul>
          </div>
        );
      })}

      {stopped && <p className="border-t border-slate-700/60 pt-3 text-center font-black text-amber-400">🤔 מה היית עושה עכשיו?</p>}

      {!stopped && (shown.length > 0 || hand.result !== 'unknown') && (
        <div className="border-t border-slate-700/60 pt-2 space-y-1">
          {shown.map(({ list, opp }, i) => (
            <div key={i} className="flex items-center gap-2 text-sm text-slate-300">
              <span>{opp?.label || 'יריב'} הראה:</span>
              <Cards cards={list} />
            </div>
          ))}
          {hand.result !== 'unknown' && (
            <p className="text-sm font-bold text-slate-100">
              תוצאה: {{ won: 'הירו זכה', lost: 'הירו הפסיד', split: 'חלוקה' }[hand.result]}
              {hand.hero_profit ? <span> (<bdi style={LTR}>{hand.hero_profit}</bdi> {unit})</span> : null}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
