import { useState, useEffect } from 'react';
import CardPicker from './CardPicker';
import PositionSelector from './PositionSelector';
import ActionSelector from './ActionSelector';
import OpponentManager from './OpponentManager';
import HandSummary from './HandSummary';
import { generateNarrative } from '../../utils/handNarrative';
import { bestHandEval, compareEvals, describeHandHe } from '../../utils/handEvaluator';
import { HAND_LOGGER_DRAFT_KEY, clearHandLoggerDraft } from '../../utils/handLoggerDraft';
import { getContributions, computeSidePots, resolvePotWinners, getAllInLockStreet, getUncalledReturn } from '../../utils/handPots';

import { preflopOrder, postflopOrder } from '../../utils/pokerPositions';
const STREET_SEQUENCE = ['preflop', 'flop', 'turn', 'river'];

function sortedPlayers(heroPos, opponents, street, playersCount) {
  // Acting order depends on the table size — a 6-handed table has no LJ to sit
  // between UTG and HJ, and the blinds always act last preflop, first after it.
  const n = playersCount || opponents.length + 1;
  const order = street === 'preflop' ? preflopOrder(n) : postflopOrder(n);
  const all = [
    { actor: 'hero', position: heroPos, label: '🦸 הירו' },
    ...opponents.map(o => ({ actor: o.id, position: o.position, label: `😈 ${o.label || 'יריב'}` })),
  ];
  return all.sort((a, b) => {
    const ai = order.indexOf(a.position);
    const bi = order.indexOf(b.position);
    return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
  });
}

const BLIND_PRESETS = ['25/50', '50/100', '100/200', '200/400', '400/800', '1000/2000'];
const STAKES_PRESETS = ['1/2', '2/5', '5/10', '10/20', '25/50'];
const STAGES = [
  { key: 'early',       label: 'שלב ראשוני', icon: '🌱' },
  { key: 'middle',      label: 'אמצע',        icon: '⚔️' },
  { key: 'final_table', label: 'שולחן גמר',   icon: '🏆' },
  { key: 'bubble',      label: 'בועה',         icon: '💥' },
  { key: 'heads_up',    label: 'ראש בראש',    icon: '🤜' },
];

// זהה כרגע עבור טורניר וקאש — היה קיים בעבר כשני מערכים זהים בטעות (STEPS_TOURNAMENT/STEPS_CASH)
const STEPS = ['סוג', 'הגדרות', 'שחקנים', 'עמדה', 'קלפים', 'בקופה פרה-פלופ', 'פלופ', 'טרן', 'ריבר', 'קלפי יריב', 'תוצאה', 'סיכום'];

function initHandData() {
  return {
    opponents: [],
    streets: {
      preflop: { actions: [], pot: 0 },
      flop:    { board: [], actions: [], pot: 0 },
      turn:    { board: [], actions: [], pot: 0 },
      river:   { board: [], actions: [], pot: 0 },
    },
    showdown: { reached: false, opponent_cards: [] },
  };
}

// A completed step is a button that jumps straight back to it (onJump).
function StepIndicator({ steps, current, onJump }) {
  return (
    <div className="flex items-center gap-0.5 overflow-x-auto pb-1">
      {steps.map((s, i) => (
        <div key={s} className="flex items-center gap-0.5 flex-shrink-0">
          <button type="button" title={s} disabled={!onJump || i >= current} onClick={() => onJump(i)}
            className={`w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-bold transition-all disabled:cursor-default
            ${i < current ? 'bg-blue-600 text-white hover:bg-blue-400' : i === current ? 'bg-blue-500 text-white ring-2 ring-blue-400/40' : 'bg-slate-700 text-slate-500'}`}>
            {i < current ? '✓' : i + 1}
          </button>
          {i < steps.length - 1 && (
            <div className={`h-0.5 w-3 transition-all ${i < current ? 'bg-blue-600' : 'bg-slate-700'}`} />
          )}
        </div>
      ))}
    </div>
  );
}

const DRAFT_KEY = HAND_LOGGER_DRAFT_KEY;
function loadDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY)) || null; } catch { return null; }
}
const clearDraft = clearHandLoggerDraft;

export default function HandLoggerWizard({ onClose, onSaved }) {
  const _d = loadDraft();

  const [step, setStep] = useState(_d?.step ?? 0);
  const [gameType, setGameType] = useState(_d?.gameType ?? null);

  // Game context
  const [tournamentStage, setTournamentStage] = useState(_d?.tournamentStage ?? '');
  const [blindPreset, setBlindPreset] = useState(_d?.blindPreset ?? '');
  const [customSb, setCustomSb] = useState(_d?.customSb ?? '');
  const [customBb, setCustomBb] = useState(_d?.customBb ?? '');
  const [ante, setAnte] = useState(_d?.ante ?? 0);
  const [stakesPreset, setStakesPreset] = useState(_d?.stakesPreset ?? '');
  const [customStakes, setCustomStakes] = useState(_d?.customStakes ?? '');

  // Players
  const [playersCount, setPlayersCount] = useState(_d?.playersCount ?? 6);
  const [opponents, setOpponents] = useState(_d?.opponents ?? []);

  // Hero
  const [heroPosition, setHeroPosition] = useState(_d?.heroPosition ?? '');
  const [heroStack, setHeroStack] = useState(_d?.heroStack ?? '');
  const [heroCards, setHeroCards] = useState(_d?.heroCards ?? []);

  // Streets actions
  const [handData, setHandData] = useState(_d?.handData ?? initHandData);
  // { street, index } of the logged action being changed in place, or null
  const [editingAction, setEditingAction] = useState(null);

  // Result
  const [result, setResult] = useState(_d?.result ?? '');
  const [heroProfit, setHeroProfit] = useState(_d?.heroProfit ?? '');
  const [splitDist, setSplitDist] = useState(_d?.splitDist ?? {});
  const [notes, setNotes] = useState(_d?.notes ?? '');
  const [showShowdown, setShowShowdown] = useState(_d?.showShowdown ?? false);
  const [oppRevealedCards, setOppRevealedCards] = useState(_d?.oppRevealedCards ?? []);
  const [autoDecided, setAutoDecided] = useState(_d?.autoDecided ?? false);
  const [autoReason, setAutoReason] = useState(_d?.autoReason ?? '');
  // כשכולם באול-אין לפני שהבורד הושלם: מציגים גילוי קלפים מיד (לפני שממשיכים
  // לחלק את השלבים הנותרים), במקום לחכות לשלב 9 שמגיע רק אחרי הריבר
  const [revealedAtLock, setRevealedAtLock] = useState(_d?.revealedAtLock ?? false);
  // מנצח/ים לכל קופה בנפרד (ראשית + צדדיות) — רק כשיש יותר מקופה אחת;
  // null = טרם נקבע (עדיין מחכה לזיהוי אוטומטי או לבחירה ידנית)
  const [potWinners, setPotWinners] = useState(_d?.potWinners ?? null);

  // Narrative (generated at result step)
  const [narrative, setNarrative] = useState(_d?.narrative ?? '');

  // id of a saved hand opened for editing (savedHandToDraft) — saving updates it
  const [editingHandId, setEditingHandId] = useState(_d?.editingHandId ?? null);

  // How this hand got in, for usage stats: 'regular', or 'ai' when staged by
  // narrationToDraft. A draft without the field (edit / older build) stays null.
  const [entrySource, setEntrySource] = useState(_d ? (_d.entrySource ?? null) : 'regular');
  const [narrationSessionId, setNarrationSessionId] = useState(_d?.narrationSessionId ?? null);
  const resetEntrySource = () => { setEntrySource('regular'); setNarrationSessionId(null); };

  // Auto-save draft on every state change
  useEffect(() => {
    if (!gameType && step === 0) return; // don't save empty state
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      step, gameType, tournamentStage, blindPreset, customSb, customBb, ante,
      stakesPreset, customStakes, playersCount, opponents, heroPosition, heroStack,
      heroCards, handData, result, heroProfit, splitDist, notes, showShowdown, oppRevealedCards, narrative,
      autoDecided, autoReason, revealedAtLock, potWinners, editingHandId,
      entrySource, narrationSessionId,
    }));
  }, [step, gameType, tournamentStage, blindPreset, customSb, customBb, ante,
      stakesPreset, customStakes, playersCount, opponents, heroPosition, heroStack,
      heroCards, handData, result, heroProfit, splitDist, notes, showShowdown, oppRevealedCards, narrative,
      autoDecided, autoReason, revealedAtLock, potWinners, editingHandId, entrySource, narrationSessionId]);

  // מניעת גלילה ברקע — "overflow: hidden" לבדו לא אמין ב-iOS Safari (גלילה עדיין
  // "בורחת" לדף שמאחורי ומזיזה את סרגל הכתובת). התרגיל האמין: מוציאים את ה-body
  // מזרימת המסמך לגמרי (position: fixed) ומחזירים את מיקום הגלילה בסגירה.
  useEffect(() => {
    const scrollY = window.scrollY;
    const body = document.body;
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    return () => {
      body.style.position = '';
      body.style.top = '';
      body.style.left = '';
      body.style.right = '';
      window.scrollTo(0, scrollY);
    };
  }, []);

  // ── Auto-decide the winner at showdown ──────────────────────
  // A player who folds can never win, so a fold alone can settle the hand.
  // Otherwise, once every remaining player's cards are known, compare best 5-card hands.
  const getFoldedAll = () => new Set([
    ...getFoldedBefore('flop'),
    ...(handData.streets.flop?.actions  || []).filter(a => a.action === 'fold').map(a => a.actor),
    ...(handData.streets.turn?.actions  || []).filter(a => a.action === 'fold').map(a => a.actor),
    ...(handData.streets.river?.actions || []).filter(a => a.action === 'fold').map(a => a.actor),
  ]);

  const getShowdownPlayers = () => {
    const folded = getFoldedAll();
    return sortedPlayers(heroPosition, opponents, 'preflop', playersCount).filter(p => !folded.has(p.actor));
  };

  const getRevealedCards = (actor) => {
    if (actor === 'hero') return heroCards;
    const idx = opponents.findIndex(o => String(o.id) === String(actor));
    if (idx < 0) return [];
    const stored = handData.showdown?.opponent_cards?.[idx];
    const cards = stored?.length ? stored : (idx === 0 ? oppRevealedCards : []);
    return cards?.length === 2 ? cards : [];
  };
  // True when every opponent still in the hand has both cards entered.
  const showdownCardsKnown = () => getShowdownPlayers()
    .filter(p => p.actor !== 'hero')
    .every(p => getRevealedCards(p.actor).length === 2);

  const computeAutoResult = () => {
    const sdPlayers = getShowdownPlayers();
    const heroIn = sdPlayers.some(p => p.actor === 'hero');

    if (!heroIn) {
      const reason = sdPlayers.length === 1
        ? `קיפלת מול ${sdPlayers[0].label} — ${sdPlayers[0].label} מנצח בקופה`
        : 'קיפלת — הפסדת את הקופה';
      return { result: 'lost', winners: sdPlayers.map(p => p.actor), reason };
    }
    if (sdPlayers.length === 1) {
      return { result: 'won', winners: ['hero'], reason: 'כל היריבים קיפלו — ניצחת בקופה ללא קרב קלפים' };
    }

    // 2+ players remain — need everyone's cards to compare hand strength
    const withCards = sdPlayers.map(p => ({ ...p, cards: getRevealedCards(p.actor) }));
    if (withCards.some(p => p.cards.length !== 2)) return null;

    const evals = withCards.map(p => ({ ...p, ev: bestHandEval(p.cards, allBoardCards) }));
    if (evals.some(e => !e.ev)) return null;

    let best = evals[0].ev;
    evals.forEach(e => { if (compareEvals(e.ev, best) > 0) best = e.ev; });
    const winners = evals.filter(e => compareEvals(e.ev, best) === 0);

    if (winners.length > 1) {
      return {
        result: 'split', winners: winners.map(w => w.actor),
        reason: `חלוקה — ${winners.map(w => w.label).join(' + ')} עם ${describeHandHe(best)}`,
      };
    }
    const winner = winners[0];
    if (winner.actor === 'hero') {
      const others = evals.filter(e => e.actor !== 'hero').map(e => `${e.label} (${describeHandHe(e.ev)})`).join(', ');
      return { result: 'won', winners: ['hero'], reason: `${describeHandHe(best)} מנצח את ${others}` };
    }
    const heroEval = evals.find(e => e.actor === 'hero');
    return {
      result: 'lost', winners: [winner.actor],
      reason: `${winner.label} מנצח עם ${describeHandHe(best)} מול ${describeHandHe(heroEval.ev)} שלך`,
    };
  };

  const splitAmong = (pot, winnerActors, allPlayers) => {
    const dist = {};
    allPlayers.forEach(p => { dist[p.actor] = 0; });
    const n = Math.max(winnerActors.length, 1);
    const eq = Math.floor(pot / n);
    winnerActors.forEach((actor, i) => {
      dist[actor] = i === winnerActors.length - 1 ? pot - eq * (n - 1) : eq;
    });
    return dist;
  };

  const applyAutoResult = (auto) => {
    const finalPot = potAfterUncalledReturn();
    // heroProfit הוא רווח/הפסד נטו — לא חלק הירו הגולמי מהקופה, שכולל גם את הכסף
    // שהירו עצמו הכניס אליה. בלי החיסור: זכייה מוצגת כקופה כולה, והפסד כמינוס
    // הקופה כולה במקום מינוס מה שהירו באמת שם.
    const heroContribution = playerContribution('hero', 'river') - returnedTo('hero');
    if (result !== auto.result) setResult(auto.result);
    if (auto.result === 'won') {
      const net = String(finalPot - heroContribution);
      if (heroProfit !== net) setHeroProfit(net);
      if (Object.keys(splitDist).length) setSplitDist({});
    } else if (auto.result === 'lost') {
      const net = String(-heroContribution);
      if (heroProfit !== net) setHeroProfit(net);
      if (Object.keys(splitDist).length) setSplitDist({});
    } else if (auto.result === 'split') {
      const dist = splitAmong(finalPot, auto.winners, getShowdownPlayers());
      if (JSON.stringify(dist) !== JSON.stringify(splitDist)) setSplitDist(dist);
      const heroAmt = String((dist['hero'] ?? 0) - heroContribution);
      if (heroProfit !== heroAmt) setHeroProfit(heroAmt);
    }
    if (auto.reason !== autoReason) setAutoReason(auto.reason);
    if (!autoDecided) setAutoDecided(true);
  };

  useEffect(() => {
    if (step !== 10 || result === 'unknown') return;
    // יד עם קופות-צד מטופלת כולה ע"י האפקט/הלוגיקה הייעודיים למטה
    // (computeAutoPotWinners/applyPotWinners) — האפקט הזה מניח קופה אחת
    // בלבד, ובלי החסימה הזו הוא "מנצח" את החישוב הנכון בכל חזרה לשלב 10
    // (autoDecided נשאר true אחרי ריצה ראשונה, אז ממשיך "לתקן" לערך שגוי).
    // result==='unknown' חסום גם כאן: אחרת חזרה לשלב 10 אחרי לחיצה על "?"
    // (כפתור מצב "מה היית עושה?") "מתקנת" בשקט את התוצאה האמיתית בחזרה —
    // בדיוק מה שהכפתור הזה נועד למנוע.
    const isTournamentNow = gameType === 'tournament' || gameType === 'tournament_online';
    const potsNow = computeSidePots(getContributions(
      handData, heroPosition, opponents, getBlindSbBb().sb, getBlindSbBb().bb, ante, isTournamentNow
    ));
    if (potsNow.length > 1) return;
    const auto = computeAutoResult();
    if (!auto) return;
    if (result === '' || autoDecided) applyAutoResult(auto);
  }, [step, handData, oppRevealedCards, opponents, heroCards, heroPosition]);

  const isTournament = gameType === 'tournament' || gameType === 'tournament_online';
  const unit = isTournament ? 'BB' : '₪';

  // כמה שחקן כבר שילם כ-blind לפני האקשן (רלוונטי רק בפרה-פלופ)
  const getActorPosted = (actorId, street) => {
    if (street !== 'preflop') return 0;
    const { sb, bb } = getBlindSbBb();
    const pos = actorId === 'hero'
      ? heroPosition
      : opponents.find(o => o.id === actorId || o.id === parseInt(actorId))?.position;
    if (pos === 'BB') return bb || 0;
    if (pos === 'SB') return sb || 0;
    return 0;
  };
  const steps = STEPS;
  const usedCards = heroCards;
  const allBoardCards = [
    ...handData.streets.flop.board,
    ...handData.streets.turn.board,
    ...handData.streets.river.board,
  ];

  const getBlindSbBb = () => ({
    sb: parseInt(customSb) || null,
    bb: parseInt(customBb) || null,
  });

  const buildState = () => {
    const { sb, bb } = getBlindSbBb();
    return {
      game_type: gameType,
      tournament_stage: tournamentStage,
      blind_sb: sb,
      blind_bb: bb,
      ante,
      cash_stakes: customStakes || stakesPreset,
      players_count: playersCount,
      hero_position: heroPosition,
      hero_stack: parseInt(heroStack) || 0,
      hero_cards: heroCards,
      hand_data: {
        ...handData,
        opponents,
        // מצב "שאלה" (כפתור ? — עצירה מכוונת בנקודת החלטה, ראה exitToSummaryEarly):
        // אסור לדלוף קלפי יריב או מנצחי-קופה שכבר נקבעו קודם ביד הזו (למשל
        // אול-אין מוקדם יותר שכבר נפתר בשלב 10 לפני שחזרו אחורה ולחצו "?"),
        // אחרת השאלה "מה היית עושה" כבר "בוגדת" בתשובה בעצמה
        pots: (isMultiPot && result !== 'unknown')
          ? pots.map((p, i) => ({ ...p, winners: potWinners?.[i] || [] }))
          : undefined,
        showdown: result === 'unknown' ? { reached: false, opponent_cards: [] } : handData.showdown,
      },
      result,
      hero_profit: parseInt(heroProfit) || null,
      notes,
    };
  };

  // `index` inserts instead of appending — when a player's turn was skipped (their
  // action deleted mid-street), the re-entered action goes back to its seat
  // position rather than to the end of the street. See findTurn().
  const addAction = (street, action, index) => {
    setHandData(prev => {
      const actions = [...prev.streets[street].actions];
      actions.splice(index ?? actions.length, 0, action);
      return {
        ...prev,
        streets: { ...prev.streets, [street]: { ...prev.streets[street], actions } },
      };
    });
  };

  const replaceAction = (street, index, action) => {
    setHandData(prev => ({
      ...prev,
      streets: {
        ...prev.streets,
        [street]: {
          ...prev.streets[street],
          actions: prev.streets[street].actions.map((a, i) => (i === index ? action : a)),
        },
      },
    }));
  };

  const removeAction = (street, index) => {
    setEditingAction(null);
    setHandData(prev => ({
      ...prev,
      streets: {
        ...prev.streets,
        [street]: {
          ...prev.streets[street],
          actions: prev.streets[street].actions.filter((_, i) => i !== index),
        },
      },
    }));
  };

  const setBoard = (street, cards) => {
    setHandData(prev => ({
      ...prev,
      streets: { ...prev.streets, [street]: { ...prev.streets[street], board: cards } },
    }));
  };

  // One opponent's cards, stored at that opponent's index in
  // showdown.opponent_cards — the index the narrative and the video read by.
  // The old setters replaced the whole array with [cards] for the first
  // opponent, and for anyone else mapped over an array that had no entry at
  // their index yet — so picking cards for the 2nd opponent onward saved nothing.
  const setOpponentCards = (index, cards) => {
    setHandData(prev => {
      const next = opponents.map((_, j) => (j === index ? cards : (prev.showdown?.opponent_cards?.[j] || [])));
      return { ...prev, showdown: { reached: next.some(c => c?.length === 2), opponent_cards: next } };
    });
    if (index === 0) setOppRevealedCards(cards);
  };

  // מחזיר את רשימת השחקנים שעדיין צריכים לפעול בשלב הנוכחי
  const playersWhoNeedToAct = (actions, allPlayers) => {
    const foldedSet  = new Set(actions.filter(a => a.action === 'fold').map(a => a.actor));
    const allinSet   = new Set(actions.filter(a => a.action === 'allin').map(a => a.actor));

    // שחקנים שיכולים עדיין לפעול: לא קיפלו ולא אול-אין
    const canAct = allPlayers.filter(p => !foldedSet.has(p.actor) && !allinSet.has(p.actor));

    // מצא את הפעולה האגרסיבית האחרונה — כולל אול-אין
    let lastAggrIdx = -1, lastAggressor = null;
    for (let i = actions.length - 1; i >= 0; i--) {
      if (['bet', 'raise', 'three-bet', 'four-bet', 'allin'].includes(actions[i].action)) {
        lastAggrIdx = i; lastAggressor = actions[i].actor; break;
      }
    }

    if (lastAggrIdx === -1) {
      // אין הימור — שחקנים שעדיין לא פעלו כלל
      const actedSet = new Set(actions.map(a => a.actor));
      return canAct.filter(p => !actedSet.has(p.actor));
    }

    // יש הימור / אול-אין — כל שחקן שלא הגיב אחריו (חוץ מהמהמר עצמו)
    const actedAfter = new Set(actions.slice(lastAggrIdx + 1).map(a => a.actor));
    return canAct.filter(p => p.actor !== lastAggressor && !actedAfter.has(p.actor));
  };

  // The one player whose turn it is after `actions`: the first seat clockwise
  // from the last actor that still needs to act. `players` is in acting order.
  const nextAfter = (actions, players) => {
    const need = playersWhoNeedToAct(actions, players);
    if (!need.length) return null;
    if (!actions.length) return need[0];
    const last = String(actions[actions.length - 1].actor);
    const idx = players.findIndex(p => String(p.actor) === last);
    const rotated = [...players.slice(idx + 1), ...players.slice(0, idx + 1)];
    return rotated.find(p => need.some(n => n.actor === p.actor)) || need[0];
  };

  // Whose turn it is, and WHERE in the list their action belongs. Normally the
  // end of the list. If an action was deleted mid-street, the earliest point where
  // the recorded order skips the player who should have acted — so the
  // re-entered action lands there. A player who does act later in the list is
  // out of order, not missing, and isn't asked again.
  const findTurn = (actions, players) => {
    for (let k = 0; k < actions.length; k++) {
      const expected = nextAfter(actions.slice(0, k), players);
      if (!expected || String(expected.actor) === String(actions[k].actor)) continue;
      const actsLater = actions.slice(k).some(a => String(a.actor) === String(expected.actor));
      if (!actsLater) return { player: expected, index: k };
    }
    return { player: nextAfter(actions, players), index: actions.length };
  };

  // ערימה נוכחית של שחקן — ראשוני מינוס כל מה שהכניס עד כה (כולל שלב נוכחי)
  const getPlayerCurrentStack = (actor, street) => {
    const initial = actor === 'hero'
      ? (parseInt(heroStack) || 0)
      : (opponents.find(o => String(o.id) === String(actor))?.stack || 0);
    return Math.max(0, initial - playerContribution(actor, street));
  };

  // האם היד נגמרה בשלב זה בגלל פולד (לא בגלל אול-אין)
  // מחזיר true רק כשנשאר פחות מ-2 שחקנים שלא קיפלו (ללא קשר לאול-אין)
  const handEndedByFold = (street) => {
    const allFolded = new Set([
      ...getFoldedBefore(street),
      ...(handData.streets[street]?.actions || [])
        .filter(a => a.action === 'fold').map(a => a.actor),
    ]);
    return sortedPlayers(heroPosition, opponents, street, playersCount)
      .filter(p => !allFolded.has(p.actor)).length < 2;
  };

  // האם סיבוב ההימורים בשלב נגמר (אין שחקנים שצריכים לפעול)
  const streetRoundComplete = (street) => {
    const actions = handData.streets[street]?.actions || [];
    if (!actions.length) return false;
    const prevFolded = getFoldedBefore(street);
    const allPlayers = sortedPlayers(heroPosition, opponents, street, playersCount)
      .filter(p => !prevFolded.has(p.actor));
    return playersWhoNeedToAct(actions, allPlayers).length === 0;
  };

  // השלב שאחריו כבר אי-אפשר לבצע יותר פעולות הימור — נשאר ≤1 שחקן עם צ'יפים
  // מאחורי הקופה (השאר קיפלו/אול-אין). null אם היד לא הגיעה למצב הזה.
  const lockStreet = getAllInLockStreet(
    handData, heroPosition, heroStack, opponents,
    getBlindSbBb().sb, getBlindSbBb().bb, ante, isTournament
  );

  // שחקנים שצריכים לפעול בשלב, עם נעילה: אם היד כבר "ננעלה" בשלב קודם (כולם
  // אול-אין/קיפלו), אף אחד לא מתבקש לפעול שוב — כולל השחקן עם הצ'יפים
  // שנשארו מאחוריו, שהיום מתבקש בטעות להמר שוב מול יריבים שכבר לא יכולים
  // להגיב. ראה [[project_poker_handlogger]] — זו הבעיה שהמשתמש דיווח עליה.
  const streetPlayers = (street) => {
    if (lockStreet && STREET_SEQUENCE.indexOf(street) > STREET_SEQUENCE.indexOf(lockStreet)) return [];
    const prevFolded = getFoldedBefore(street);
    return sortedPlayers(heroPosition, opponents, street, playersCount).filter(p => !prevFolded.has(p.actor));
  };

  // A street with a skipped turn can't be left until it's filled — otherwise the
  // hand saves with a player's action missing from the middle of the street.
  const hasTurnGap = (street) => {
    const actions = handData.streets[street]?.actions || [];
    return findTurn(actions, streetPlayers(street)).index < actions.length;
  };

  // Only the player whose turn it is gets a selector. Actions are saved in tap
  // order, so offering everyone at once let a 9-handed flop save HJ's fold ahead
  // of LJ's. While an action is being edited, its selector takes that place.
  const renderTurn = (street) => {
    const actions = handData.streets[street]?.actions || [];
    const { sb, bb } = getBlindSbBb();
    const selectorProps = (actor, index) => ({
      actor, unit, street,
      priorActions: actions.slice(0, index),
      blindBb: bb, blindSb: sb,
      actorPosted: getActorPosted(actor, street),
      playerStack: getPlayerCurrentStack(actor, street),
      getActorPosted,
    });

    const editIndex = editingAction?.street === street ? editingAction.index : -1;
    const edited = actions[editIndex];
    if (edited) {
      return (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-xs">
            <button onClick={() => setEditingAction(null)} className="text-slate-400 hover:text-slate-200 underline">
              ביטול
            </button>
            <span className="text-amber-300 font-bold">✏️ עריכת פעולה {editIndex + 1}</span>
          </div>
          <ActionSelector key={`edit-${street}-${editIndex}`} label={actorName(edited.actor)}
            {...selectorProps(edited.actor, editIndex)}
            onAction={a => { replaceAction(street, editIndex, { ...a, actor: edited.actor }); setEditingAction(null); }} />
        </div>
      );
    }

    const { player, index } = findTurn(actions, streetPlayers(street));
    if (!player) return null;
    return (
      <div className="space-y-1">
        {index < actions.length && (
          <div className="text-xs text-amber-300 text-right">
            ⚠️ חסרה פעולה של {player.label} — היא תירשם במקומה לפי סדר המושבים
          </div>
        )}
        <ActionSelector key={`${street}-${player.actor}-${index}-${actions.length}`} label={player.label}
          {...selectorProps(player.actor, index)}
          onAction={a => addAction(street, { ...a, actor: player.actor }, index)} />
      </div>
    );
  };

  // הרגע הנכון להציג את פאנל גילוי הקלפים: מיד בשלב הבא אחרי שהיד ננעלה,
  // לפני שממשיכים לחלק את שאר הבורד — לא מחכים לשלב 9 שמגיע רק אחרי הריבר
  const showRevealPanelFor = (street) => {
    if (!lockStreet || revealedAtLock) return false;
    return STREET_SEQUENCE.indexOf(street) === STREET_SEQUENCE.indexOf(lockStreet) + 1;
  };

  // קופות-צד: מחושב תמיד (זול, טהור) — pots.length===1 בכל יד רגילה, כולל
  // אול-אין חד-על-חד (ראה handPots.js); רק אול-אין מרובה-שחקנים בעומקי-ערימה
  // שונים מייצר יותר מקופה אחת
  const contributions = getContributions(
    handData, heroPosition, opponents,
    getBlindSbBb().sb, getBlindSbBb().bb, ante, isTournament
  );
  // האנטה היא כסף מת בקופה הראשית. החלק של ההימור הגדול ביותר שאף אחד לא
  // השווה חוזר לבעליו — הוא לא קופה, לא נוצח ולא הופסד (ראה handPots.js)
  const pots = computeSidePots(contributions, isTournament ? (ante || 0) : 0);
  const uncalled = getUncalledReturn(contributions);
  const returnedTo = (actor) => (uncalled && uncalled.actor === String(actor) ? uncalled.amount : 0);
  const potAfterUncalledReturn = () => calculatePot('river') - (uncalled?.amount || 0);
  const isMultiPot = pots.length > 1;

  // זיהוי אוטומטי של מנצח/ים לכל קופה בנפרד — קופה עם זכאי יחיד (כל השאר
  // קיפלו) מוכרעת בלי צורך בקלפים; קופה עם 2+ זכאים דורשת שקלפי כולם ידועים
  const computeAutoPotWinners = () => {
    const evalsByActor = {};
    getShowdownPlayers().forEach(p => {
      const cards = getRevealedCards(p.actor);
      evalsByActor[p.actor] = cards.length === 2 ? bestHandEval(cards, allBoardCards) : null;
    });
    const resolved = resolvePotWinners(pots, evalsByActor);
    if (resolved.some(p => p.winners === null)) return null;
    return resolved.map(p => p.winners);
  };

  const applyPotWinners = (winnersPerPot) => {
    setPotWinners(winnersPerPot);
    const heroTotal = (contributions.find(c => c.actor === 'hero')?.contributed || 0) - returnedTo('hero');
    let heroGross = 0;
    pots.forEach((pot, i) => {
      const winners = winnersPerPot[i] || [];
      if (winners.includes('hero')) heroGross += Math.floor(pot.amount / winners.length);
    });
    setHeroProfit(String(heroGross - heroTotal));
    setResult(heroGross > heroTotal ? 'won' : heroGross < heroTotal ? 'lost' : 'split');
  };

  // בחירה/ביטול ידניים של מנצח בקופה מסוימת (תומך בכמה מנצחים לאותה קופה — חלוקה)
  // בונה תמיד מערך בגודל pots.length הנוכחי — אם המשתמש חזר אחורה ושינה
  // פעולות כך שמספר הקופות השתנה, potWinners הישן (באורך אחר) לא נסמך עליו
  const togglePotWinner = (potIndex, actor) => {
    const stale = !potWinners || potWinners.length !== pots.length;
    const current = (stale ? pots.map(() => []) : [...potWinners]).map(w => w || []);
    current[potIndex] = current[potIndex].includes(actor)
      ? current[potIndex].filter(a => a !== actor)
      : [...current[potIndex], actor];
    applyPotWinners(current);
  };

  useEffect(() => {
    // result==='unknown' חסום מאותה סיבה בדיוק כמו האפקט החד-קופתי למעלה —
    // לא "לתקן" תוצאה שהוקפאה בכוונה ע"י כפתור "?"
    if (step !== 10 || !isMultiPot || result === 'unknown') return;
    // potWinners קיים אבל באורך אחר מ-pots.length הנוכחי = נשאר מפעולה
    // שנערכה אחרי שהוא נקבע (חזרה אחורה, שינוי הימורים) — לא לסמוך עליו
    if (potWinners && potWinners.length === pots.length) return;
    const auto = computeAutoPotWinners();
    if (auto) applyPotWinners(auto);
  }, [step, isMultiPot, pots.length, handData, oppRevealedCards, opponents, heroCards, heroPosition]);

  const canNext = () => {
    if (step === 0) return !!gameType;
    if (step === 1) {
      if (isTournament) return !!customBb;
      return !!stakesPreset || !!customStakes;
    }
    if (step === 2) return opponents.length > 0;
    if (step === 3) return !!heroPosition;
    if (step === 4) return heroCards.length === 2;
    if (step === 5) {
      const actions = handData.streets.preflop.actions || [];
      if (!actions.length || hasTurnGap('preflop')) return false;
      return playersWhoNeedToAct(actions, sortedPlayers(heroPosition, opponents, 'preflop', playersCount)).length === 0;
    }
    if (step >= 6 && step <= 8) return !hasTurnGap(STREET_SEQUENCE[step - 5]);
    if (step === 10) {
      if (isMultiPot) {
        return !!potWinners && potWinners.length === pots.length && potWinners.every(w => (w || []).length > 0);
      }
      return !!result;
    }
    return true;
  };

  const goNext = () => {
    setEditingAction(null);
    if (step === 10) {
      const state = buildState();
      setNarrative(generateNarrative(state));
    }
    setStep(s => {
      let next = Math.min(s + 1, steps.length - 1);
      // שלב 9 (קלפי יריב) כבר נענה מוקדם יותר ע"י AllInRevealPanel — לא לשאול שוב
      // ...אבל רק אם באמת הוזנו שם קלפים: "דלג — לא לגלות קלפים" בפאנל הזה
      // השאיר עד עכשיו את שלב 9 חסום לתמיד, בלי שום דרך להזין את קלפי היריב
      if (next === 9 && revealedAtLock && showdownCardsKnown()) next = 10;
      return next;
    });
  };
  // חזרה לכל שלב שכבר עבר — כפתור ← צעד אחד, ומחוון השלבים ישירות. יד שמורה
  // נפתחת לעריכה בסיכום, ולהגיע משם לפלופ בשש לחיצות אחורה זה בדיוק מה שלא עבד.
  const goBack = () => jumpToStep(Math.max(step - 1, 0));
  const jumpToStep = (target) => {
    if (target < 0 || target >= step) return;
    setEditingAction(null);
    // חזרה אחורה מגיעה תמיד גם לשלב 9 — זה המקום לתקן/להזין קלפי יריב
    const prev = target;
    // חזרה מ"קפוא" (result==='unknown', אחרי לחיצה על "?") לתוך שלבי העריכה
    // עצמם (9 ומטה) — זה לא רק הצצה בתוצאה, זה סימן שהמשתמש רוצה להמשיך
    // את היד באמת. מפשירים את המצב כדי שהזיהוי האוטומטי יעבוד שוב כשמגיעים
    // לשלב 10 בפעם הבאה — בלי זה, result נשאר 'unknown' לנצח (בכוונה, כדי
    // שלא "ידרוס" את עצמו בשקט — ראה האפקטים למעלה) והכפתור "צור סיכום"
    // נשאר נעול כי אין דרך לחשב תוצאה אמיתית
    if (prev <= 9 && result === 'unknown') {
      setResult('');
      setPotWinners(null);
      setAutoDecided(false);
      setAutoReason('');
      setHeroProfit('');
      setSplitDist({});
    }
    setStep(prev);
  };

  // כפתור "?" (שלבים 5-8): עוצר את רישום היד בדיוק בנקודת ההחלטה הנוכחית
  // ומדלג ישר לסיכום (נרטיב+וידאו) — בלי גילוי קלפי יריב ובלי קביעת תוצאה —
  // כדי לשתף את ההחלטה ("יריב עשה אול-אין בטרן, מה עושים?") ולקבל פידבק בלי
  // שהנשאלים ידעו איך היד הסתיימה באמת
  const exitToSummaryEarly = () => {
    if (!confirm('לעצור את רישום היד כאן ולעבור ישר לתוצר (וידאו/טקסט), בלי לחשוף מה קרה בהמשך?')) return;
    setResult('unknown');
    setHeroProfit('');
    setSplitDist({});
    const base = buildState();
    const state = {
      ...base,
      result: 'unknown',
      hand_data: { ...base.hand_data, showdown: { reached: false, opponent_cards: [] } },
    };
    setNarrative(generateNarrative(state));
    setStep(11);
  };

  const hasDraftInProgress = step > 0 || !!gameType;
  const discardAndRestart = () => {
    if (!confirm('למחוק את רישום היד הנוכחי ולהתחיל מחדש?')) return;
    clearDraft();
    setEditingHandId(null);
    resetEntrySource();
    setStep(0);
    setGameType(null);
    setTournamentStage('');
    setBlindPreset('');
    setCustomSb('');
    setCustomBb('');
    setAnte(0);
    setStakesPreset('');
    setCustomStakes('');
    setPlayersCount(6);
    setOpponents([]);
    setHeroPosition('');
    setHeroStack('');
    setHeroCards([]);
    setHandData(initHandData());
    setResult('');
    setHeroProfit('');
    setSplitDist({});
    setNotes('');
    setShowShowdown(false);
    setOppRevealedCards([]);
    setAutoDecided(false);
    setAutoReason('');
    setNarrative('');
    setRevealedAtLock(false);
    setPotWinners(null);
  };

  // אם היד כבר הוכרעה בפולד (פחות מ-2 שחקנים נותרו) — קפוץ ישר לתוצאה
  // במקום להעביר את המשתמש דרך שלבי פלופ/טרן/ריבר/קלפי-יריב ריקים
  const skipStreet = (street) => {
    if (handEndedByFold(street)) setStep(10);
    else goNext();
  };

  const stepLabel = steps[step] || '';

  const getFoldedBefore = (street) => {
    const order = ['preflop', 'flop', 'turn', 'river'];
    const folded = new Set();
    for (let i = 0; i < order.indexOf(street); i++) {
      (handData.streets[order[i]]?.actions || []).forEach(a => {
        if (a.action === 'fold') folded.add(a.actor);
      });
    }
    return folded;
  };

  const SUIT_COLORS = { s: '#1e293b', h: '#dc2626', d: '#1d4ed8', c: '#15803d' };

  const BoardDisplay = ({ cards, label }) => {
    if (!cards?.length) return null;
    return (
      <div className="flex items-center gap-2" dir="ltr">
        {label && <span className="text-[10px] text-slate-500 flex-shrink-0">{label}</span>}
        <div className="flex gap-1.5">
          {cards.map((c, i) => {
            const col = SUIT_COLORS[c.suit] || '#64748b';
            return (
              <div key={i}
                className="flex flex-col items-center justify-center w-9 h-12 rounded-lg border shadow-md"
                style={{ background: col, borderColor: '#fff2', boxShadow: `0 2px 8px ${col}60` }}>
                <span className="text-white font-black text-sm leading-none">{c.rank}</span>
                <span className="text-white text-sm leading-none">
                  {{ s: '♠', h: '♥', d: '♦', c: '♣' }[c.suit]}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  // סכום שהשחקן הכניס לקופה עד סוף השלב הנתון
  // הערה: סכומי BET/raise הם TOTAL (כולל ה-blind שלהם),
  // לכן אם שחקן הימר בפרה-פלופ אל תוסיף את ה-blind בנפרד — הוא כבר בפנים
  const playerContribution = (actor, upToStreet) => {
    const streetOrder = ['preflop', 'flop', 'turn', 'river'];
    let total = 0;
    for (const street of streetOrder) {
      const actions = handData.streets[street]?.actions || [];
      let streetTotal = 0;
      let hasBetThisStreet = false;
      actions.forEach(a => {
        if (String(a.actor) === String(actor)) {
          if (['bet', 'raise', 'three-bet', 'four-bet'].includes(a.action) && a.amount) {
            hasBetThisStreet = true;
          }
          if (a.amount) {
            const raw = String(a.amount);
            if (!raw.endsWith('%')) {
              const num = parseFloat(raw);
              if (!isNaN(num)) streetTotal += num;
            }
          }
        }
      });
      // blind רלוונטי רק בפרה-פלופ, ורק אם השחקן לא הימר
      // (אם הימר — סכום ה-BET כבר כולל את ה-blind)
      if (street === 'preflop' && !hasBetThisStreet) {
        total += getActorPosted(actor, 'preflop');
      }
      total += streetTotal;
      if (street === upToStreet) break;
    }
    return total;
  };

  // גובה הקופה = סכום תרומות כל השחקנים (כולל אנטה)
  const calculatePot = (upToStreet) => {
    const allActors = ['hero', ...opponents.map(o => String(o.id))];
    const pot = allActors.reduce((sum, actor) => sum + playerContribution(actor, upToStreet), 0);
    return pot + (isTournament ? (ante || 0) : 0);
  };

  const StackDisplay = ({ street }) => {
    const { bb } = getBlindSbBb();
    const allPlayers = [
      { actor: 'hero', label: '🦸 הירו', isHero: true,
        initial: parseInt(heroStack) || 0 },
      ...opponents.map(o => ({
        actor: String(o.id), label: o.label || `יריב`, isHero: false,
        initial: o.stack || 0,
      })),
    ].filter(p => !getFoldedBefore(street).has(p.actor));

    return (
      <div className="rounded-xl bg-slate-800/50 border border-slate-700/40 px-3 py-2" dir="rtl">
        <div className="text-[10px] text-slate-500 font-bold mb-1.5 tracking-wide">ערימות שחקנים:</div>
        <div className="flex flex-col gap-1">
          {allPlayers.map(p => {
            const spent = playerContribution(p.actor, street);
            const remaining = Math.max(0, p.initial - spent);
            const bbs = bb && bb > 0 ? Number((remaining / bb).toFixed(1)) : null;
            return (
              <div key={p.actor} className="flex items-center justify-between text-xs">
                <span className="text-slate-300 font-mono tabular-nums">
                  {remaining.toLocaleString('he-IL')}
                  {bbs !== null && (
                    <span className="text-slate-500 ml-1">({bbs}BB)</span>
                  )}
                </span>
                <span className={`font-bold ${p.isHero ? 'text-blue-300' : 'text-orange-300'}`}>
                  {p.label}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const PotDisplay = ({ street }) => {
    const pot = calculatePot(street);
    const { bb } = getBlindSbBb();
    const bbVal = bb || 1;
    const bbs = Number((pot / bbVal).toFixed(1));
    const label = isTournament
      ? `${pot.toLocaleString('he-IL')} צ'יפים (${bbs}BB)`
      : `₪${pot.toLocaleString('he-IL')} (${bbs}BB)`;

    return (
      <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/20" dir="rtl">
        <span className="text-amber-300 font-black text-sm font-mono tabular-nums">{label}</span>
        <span className="text-amber-400/70 text-xs font-bold">💰 גובה הקופה</span>
      </div>
    );
  };

  const actorName = (actor) => {
    if (actor === 'hero') return '🦸 הירו';
    const opp = opponents.find(o => o.id === actor || o.id === parseInt(actor));
    return `😈 ${opp?.label || 'יריב'}`;
  };

  const ACTION_DISPLAY = {
    fold: 'פולד', check: "צ'ק", limp: 'לימפ', call: 'קול',
    bet: 'BET', raise: 'BET', 'three-bet': '3BET', 'four-bet': '4BET', allin: 'אול-אין',
  };

  const ActionLog = ({ street }) => {
    const actions = handData.streets[street]?.actions || [];
    if (!actions.length) return null;
    return (
      <div className="rounded-xl bg-slate-900/60 border border-slate-700 p-2 space-y-1 max-h-36 overflow-y-auto">
        {actions.map((a, i) => (
          <div key={i} className={`flex items-center justify-between text-xs gap-2 rounded ${
            editingAction?.street === street && editingAction.index === i ? 'bg-amber-500/15' : ''}`}>
            <button onClick={() => removeAction(street, i)}
              className="text-slate-600 hover:text-red-400 transition-colors flex-shrink-0 w-4 h-4 flex items-center justify-center rounded hover:bg-red-500/10">
              ✕
            </button>
            <button onClick={() => setEditingAction({ street, index: i })} title="ערוך פעולה"
              className="text-slate-500 hover:text-amber-300 transition-colors flex-shrink-0 w-4 h-4 flex items-center justify-center rounded hover:bg-amber-500/10">
              ✎
            </button>
            <span className={`flex-1 text-right ${a.actor === 'hero' ? 'text-blue-300' : 'text-orange-300'}`}>
              {actorName(a.actor)} — {ACTION_DISPLAY[a.action] || a.action}
              {a.amount && (() => {
                const bb = getBlindSbBb().bb;
                const raw = a.amount;
                const num = parseFloat(raw);
                if (raw.toString().endsWith('%') || isNaN(num)) {
                  return <span className="text-slate-300 font-mono tabular-nums mr-1"> {raw}</span>;
                }
                let displayNum = num;
                if (a.action === 'call') {
                  const lastRaise = actions.slice(0, i).reverse()
                    .find(pa => ['bet', 'raise', 'three-bet', 'four-bet', 'allin'].includes(pa.action) && pa.amount);
                  if (lastRaise) displayNum = parseFloat(lastRaise.amount) || num;
                }
                const bbs = bb && bb > 0 ? Number((displayNum / bb).toFixed(1)) : null;
                if (unit === 'BB') {
                  return (
                    <span className="text-slate-300 font-mono tabular-nums mr-1">
                      {' '}{displayNum.toLocaleString('he-IL')}{bbs ? ` (${bbs}BB)` : ''}
                    </span>
                  );
                } else {
                  return (
                    <span className="text-slate-300 font-mono tabular-nums mr-1">
                      {' '}₪{displayNum.toLocaleString('he-IL')}{bbs ? ` (${bbs}BB)` : ''}
                    </span>
                  );
                }
              })()}
            </span>
          </div>
        ))}
      </div>
    );
  };

  // רשימת CardPicker אחת ליריב — משותפת בין שלב 9 (אחרי הריבר, הזרימה
  // הרגילה) לבין פאנל הגילוי המוקדם (AllInRevealPanel, כשהיד ננעלת מוקדם)
  // Only opponents still in the hand can show cards. Listing everyone who
  // folded buried the one picker that mattered (9-handed: six pickers, one
  // relevant). Falls back to all opponents if the actions mark everyone folded.
  const OpponentCardInputs = () => {
    const folded = getFoldedAll();
    const all = opponents.map((opp, i) => ({ opp, i }));
    const inHand = all.filter(({ opp }) => !folded.has(opp.id) && !folded.has(String(opp.id)));
    const list = inHand.length ? inHand : all;
    const cardsOf = (i) => (handData.showdown?.opponent_cards?.[i]?.length
      ? handData.showdown.opponent_cards[i]
      : (i === 0 ? oppRevealedCards : []));
    return (
      <>
        {opponents.length === 0 && (
          <p className="text-xs text-slate-500 text-right">לא הוזנו יריבים בשלב 3.</p>
        )}
        {list.map(({ opp, i }) => (
          <div key={opp.id}>
            <label className="block text-sm font-bold text-slate-300 mb-2 text-right">
              קלפי {opp.label || `יריב ${i + 1}`}
            </label>
            <CardPicker
              selected={cardsOf(i)}
              onChange={c => setOpponentCards(i, c)}
              max={2}
              disabled={[...heroCards, ...allBoardCards, ...opponents.flatMap((_, j) => (j === i ? [] : cardsOf(j)))]}
            />
          </div>
        ))}
      </>
    );
  };

  // כשהיד ננעלת (כולם אול-אין) — פאנל גילוי מיידי, לפני שממשיכים לחלק את
  // שאר הבורד. ראה showRevealPanelFor למיקום המדויק בזרימה.
  const AllInRevealPanel = () => (
    <div className="space-y-3 p-3 rounded-2xl bg-amber-500/10 border border-amber-500/30" dir="rtl">
      <div className="flex items-center gap-2">
        <span className="text-xl">🔓</span>
        <div>
          <div className="text-sm font-black text-amber-300">כולם באול-אין!</div>
          <div className="text-xs text-slate-400">גלו את קלפי המשתתפים לפני שממשיכים לחלק את הבורד</div>
        </div>
      </div>
      <OpponentCardInputs />
      <button onClick={() => setRevealedAtLock(true)}
        className="w-full py-2.5 rounded-xl font-bold text-sm text-white transition-all"
        style={{ background: 'linear-gradient(135deg, #1d4ed8, #2563eb)' }}>
        המשך לחלוקת שאר הקלפים →
      </button>
      <button onClick={() => setRevealedAtLock(true)}
        className="w-full py-1.5 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
        ⏭ דלג — לא לגלות קלפים
      </button>
    </div>
  );

  const LockBanner = ({ street }) => (
    lockStreet && STREET_SEQUENCE.indexOf(street) > STREET_SEQUENCE.indexOf(lockStreet) ? (
      <div className="text-center text-xs text-amber-400/80 font-bold py-1">🔒 כולם באול-אין — משלימים את הבורד</div>
    ) : null
  );

  // ── Render steps ──────────────────────────────────
  const renderStep = () => {
    // 0: Game type
    if (step === 0) return (
      <div className="grid grid-cols-2 gap-3 py-4">
        {[
          { key: 'tournament',        icon: '🏆', label: 'טורניר לייב' },
          { key: 'cash',              icon: '💰', label: 'קאש לייב'    },
          { key: 'tournament_online', icon: '💻', label: 'טורניר אונליין' },
          { key: 'cash_online',       icon: '🖥️', label: 'קאש אונליין'   },
        ].map(g => (
          <button key={g.key} onClick={() => { setGameType(g.key); setStep(1); }}
            className={`flex flex-col items-center gap-2 p-5 rounded-2xl border-2 transition-all hover:scale-105 active:scale-95
              ${gameType === g.key ? 'border-blue-400 bg-blue-600/20 shadow-lg shadow-blue-500/20' : 'border-slate-600 bg-slate-800/40 hover:border-blue-500/50'}`}>
            <span className="text-4xl">{g.icon}</span>
            <span className="font-bold text-slate-200 text-sm">{g.label}</span>
          </button>
        ))}
      </div>
    );

    // 1: Game context
    if (step === 1) {
      if (isTournament) return (
        <div className="space-y-4">
          <div>
            <label className="block text-sm font-bold text-slate-300 mb-2 text-right">שלב הטורניר</label>
            <div className="flex flex-wrap gap-2 justify-end">
              {STAGES.map(s => (
                <button key={s.key} onClick={() => setTournamentStage(s.key)}
                  className={`px-3 py-2 rounded-xl border text-sm font-bold transition-all flex items-center gap-1.5
                    ${tournamentStage === s.key ? 'border-blue-400 bg-blue-600/20 text-white' : 'border-slate-600 bg-slate-800/40 text-slate-300 hover:border-blue-500/50'}`}>
                  <span>{s.icon}</span>{s.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-slate-300 mb-2 text-right">בליינדים</label>
            {/* Presets */}
            <div className="flex flex-wrap gap-2 justify-end mb-3">
              {BLIND_PRESETS.map(b => (
                <button key={b}
                  onClick={() => {
                    const [sb, bb] = b.split('/');
                    setBlindPreset(b);
                    setCustomSb(sb);
                    setCustomBb(bb);
                    setAnte(parseInt(bb) || 0);
                  }}
                  className={`px-3 py-1.5 rounded-lg border text-sm font-bold transition-all
                    ${blindPreset === b ? 'border-blue-400 bg-blue-600/20 text-white' : 'border-slate-600 text-slate-300 hover:border-blue-500/50'}`}>
                  {b}
                </button>
              ))}
            </div>
            {/* SB / BB split inputs */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-500 mb-1 text-right">Big Blind</label>
                <input
                  type="number" min="1" placeholder="200"
                  value={customBb}
                  onChange={e => {
                    const bb = e.target.value;
                    setCustomBb(bb);
                    setBlindPreset('');
                    const bbNum = parseInt(bb);
                    if (bbNum > 0) {
                      setCustomSb(String(bbNum / 2));
                      setAnte(bbNum);
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right focus:border-blue-500 focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-500 mb-1 text-right">Small Blind</label>
                <input
                  type="number" min="1" placeholder="100"
                  value={customSb}
                  onChange={e => { setCustomSb(e.target.value); setBlindPreset(''); }}
                  className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-slate-300 mb-2 text-right">אנטה (צ'יפים)</label>
            <input
              type="number" min="0" placeholder="200"
              value={ante}
              onChange={e => setAnte(parseInt(e.target.value) || 0)}
              className="w-28 px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right focus:border-blue-500 focus:outline-none"
            />
          </div>
        </div>
      );
      // Cash context
      return (
        <div className="space-y-4">
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">סטייקס</label>
          <div className="flex flex-wrap gap-2 justify-end">
            {STAKES_PRESETS.map(s => (
              <button key={s} onClick={() => { setStakesPreset(s); setCustomStakes(''); }}
                className={`px-4 py-2 rounded-xl border text-sm font-bold transition-all
                  ${stakesPreset === s && !customStakes ? 'border-blue-400 bg-blue-600/20 text-white' : 'border-slate-600 text-slate-300 hover:border-blue-500/50'}`}>
                {s}₪
              </button>
            ))}
          </div>
          <input type="text" placeholder="מותאם: 50/100"
            value={customStakes} onChange={e => { setCustomStakes(e.target.value); setStakesPreset(''); }}
            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right focus:border-blue-500 focus:outline-none"
          />
        </div>
      );
    }

    // 2: Players
    if (step === 2) return (
      <div className="space-y-5">
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-3 text-right">כמה שחקנים בשולחן?</label>
          <div className="flex items-center gap-4 justify-center">
            <button onClick={() => setPlayersCount(c => Math.max(2, c - 1))}
              className="w-10 h-10 rounded-full border border-slate-600 text-slate-300 text-xl font-bold hover:border-blue-500 hover:text-white transition-all">
              −
            </button>
            <div className="text-3xl font-black text-white w-12 text-center">{playersCount}</div>
            <button onClick={() => setPlayersCount(c => Math.min(9, c + 1))}
              className="w-10 h-10 rounded-full border border-slate-600 text-slate-300 text-xl font-bold hover:border-blue-500 hover:text-white transition-all">
              +
            </button>
          </div>
        </div>
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">הערימה שלך — Hero</label>
          <input type="number" min="1" placeholder={unit === 'BB' ? '50' : '200'}
            value={heroStack}
            onChange={e => {
              const val = e.target.value;
              setHeroStack(val);
              const num = parseInt(val) || 0;
              if (num > 0) {
                setOpponents(prev => prev.map(o => ({ ...o, stack: num })));
              }
            }}
            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right focus:border-blue-500 focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">יריב\ים</label>
          <OpponentManager opponents={opponents} onChange={setOpponents} heroPosition={heroPosition} unit={unit} heroStack={heroStack} playersCount={playersCount} />
        </div>
      </div>
    );

    // 3: Position
    if (step === 3) return (
      <div>
        <label className="block text-sm font-bold text-slate-300 mb-3 text-center">בחר את עמדתך בשולחן</label>
        <PositionSelector selected={heroPosition} onChange={setHeroPosition} playersCount={playersCount} />
      </div>
    );

    // 4: Hero cards
    if (step === 4) return (
      <div>
        <label className="block text-sm font-bold text-slate-300 mb-3 text-right">בחר את הקלפים שלך (2 קלפים)</label>
        <CardPicker selected={heroCards} onChange={setHeroCards} max={2} />
      </div>
    );

    // 5: Preflop
    if (step === 5) return (
      <div className="space-y-3">
        <PotDisplay street="preflop" />
        <div className="text-xs text-slate-300 text-right">פעל לפי סדר הפעולות של השחקנים שהשתתפו ביד</div>
        {/* Actions log */}
        <ActionLog street="preflop" />
        <PotDisplay street="preflop" />
        <StackDisplay street="preflop" />
        {renderTurn('preflop')}
        <button onClick={() => skipStreet('preflop')}
          className="w-full py-2 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
          ⏭ דלג לפלופ (קיפלנו / ניצחנו)
        </button>
      </div>
    );

    // 6: Flop
    if (step === 6) {
      if (showRevealPanelFor('flop')) return <AllInRevealPanel />;
      return (
      <div className="space-y-3">
        <PotDisplay street="flop" />
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">3 קלפי הפלופ</label>
          <CardPicker selected={handData.streets.flop.board} onChange={c => setBoard('flop', c)}
            max={3} disabled={[...usedCards]} />
        </div>
        {handData.streets.flop.board.length === 3 && (
          <div className="space-y-2">
            <div className="text-xs text-slate-300 font-bold text-right">פעולות פוסט-פלופ:</div>
            <ActionLog street="flop" />
            <PotDisplay street="flop" />
            <StackDisplay street="flop" />
            {renderTurn('flop')}
            <LockBanner street="flop" />
          </div>
        )}
        {handEndedByFold('flop') && (
          <button onClick={() => skipStreet('flop')}
            className="w-full py-2 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
            ⏭ דלג — היד הסתיימה בפלופ
          </button>
        )}
      </div>
      );
    }

    // 7: Turn
    if (step === 7) {
      if (showRevealPanelFor('turn')) return <AllInRevealPanel />;
      return (
      <div className="space-y-3">
        <BoardDisplay cards={handData.streets.flop.board} label="פלופ:" />
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">קלף הטרן</label>
          <CardPicker selected={handData.streets.turn.board} onChange={c => setBoard('turn', c)}
            max={1} disabled={[...usedCards, ...handData.streets.flop.board]} />
        </div>
        {handData.streets.turn.board.length === 1 && (
          <div className="space-y-2">
            <div className="text-xs text-slate-300 font-bold text-right">פעולות טרן:</div>
            <ActionLog street="turn" />
            <PotDisplay street="turn" />
            <StackDisplay street="turn" />
            {renderTurn('turn')}
            <LockBanner street="turn" />
          </div>
        )}
        {handEndedByFold('turn') && (
          <button onClick={() => skipStreet('turn')}
            className="w-full py-2 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
            ⏭ דלג — היד הסתיימה בטרן
          </button>
        )}
      </div>
      );
    }

    // 8: River
    if (step === 8) {
      if (showRevealPanelFor('river')) return <AllInRevealPanel />;
      return (
      <div className="space-y-3">
        <div className="flex flex-col gap-2">
          <BoardDisplay cards={handData.streets.flop.board} label="פלופ:" />
          <BoardDisplay cards={handData.streets.turn.board} label="טרן:" />
        </div>
        <div>
          <label className="block text-sm font-bold text-slate-300 mb-2 text-right">קלף הריבר</label>
          <CardPicker
            selected={handData.streets.river.board}
            onChange={c => setBoard('river', c)}
            max={1}
            disabled={[...usedCards, ...handData.streets.flop.board, ...handData.streets.turn.board]}
          />
        </div>
        {handData.streets.river.board.length === 1 && (
          <div className="space-y-2">
            <div className="text-xs text-slate-300 font-bold text-right">פעולות ריבר:</div>
            <ActionLog street="river" />
            <PotDisplay street="river" />
            <StackDisplay street="river" />
            {renderTurn('river')}
            <LockBanner street="river" />
          </div>
        )}
        {!streetRoundComplete('river') && (
          <button onClick={() => skipStreet('river')}
            className="w-full py-2 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
            ⏭ המשך לתוצאה
          </button>
        )}
      </div>
      );
    }

    // 10: Result
    if (step === 10) {
      // Cards of a player still in at showdown weren't entered — offer the way
      // back to step 9 right here, where the result is being decided.
      const missingOppCards = getShowdownPlayers()
        .some(p => p.actor !== 'hero' && getRevealedCards(p.actor).length !== 2);
      const cardsPrompt = missingOppCards && result !== 'unknown' ? (
        <button onClick={() => jumpToStep(9)}
          className="w-full py-2 rounded-xl text-sm font-bold text-blue-300 border border-blue-500/40 bg-blue-500/10 hover:bg-blue-500/20 transition-all">
          🃏 הזן את קלפי היריב
        </button>
      ) : null;
      if (isMultiPot) {
        const { bb } = getBlindSbBb();
        const allResolved = potWinners && potWinners.length === pots.length && potWinners.every(w => (w || []).length > 0);
        return (
          <div className="space-y-4" dir="rtl">
            {cardsPrompt}
            <div className="text-center text-sm font-bold text-amber-300">
              🎰 יד עם קופות צד — {pots.length} קופות
            </div>
            {pots.map((pot, i) => {
              const bbs = bb && bb > 0 ? Number((pot.amount / bb).toFixed(1)) : null;
              const potLabelI = isTournament
                ? `${pot.amount.toLocaleString('he-IL')} צ'יפים${bbs ? ` (${bbs}BB)` : ''}`
                : `₪${pot.amount.toLocaleString('he-IL')}${bbs ? ` (${bbs}BB)` : ''}`;
              const winners = potWinners?.[i] || [];
              return (
                <div key={i} className="rounded-2xl border border-amber-500/30 bg-amber-500/5 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-amber-300 font-black font-mono tabular-nums">{potLabelI}</span>
                    <span className="text-sm font-bold text-slate-300">
                      {i === 0 ? '💰 קופה ראשית' : `💰 קופה צדדית ${i}`}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2 justify-end">
                    {pot.eligible.map(actor => (
                      <button key={actor} onClick={() => togglePotWinner(i, actor)}
                        className={`px-3 py-1.5 rounded-lg text-sm font-bold border transition-all
                          ${winners.includes(actor)
                            ? 'border-emerald-400 bg-emerald-600/20 text-emerald-300'
                            : 'border-slate-600 bg-slate-800/40 text-slate-300 hover:border-emerald-500/50'}`}>
                        {winners.includes(actor) ? '🏆 ' : ''}{actorName(actor)}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            <div className="text-center text-xs text-blue-400/80">
              {allResolved
                ? '🤖 המנצחים זוהו אוטומטית — ניתן לשנות ידנית בלחיצה על שחקן'
                : '⚠️ סמן מנצח (או כמה, לחלוקה) לכל קופה'}
            </div>
            <div>
              <label className="block text-sm font-bold text-slate-300 mb-1 text-right">הערות אישיות (אופציונלי)</label>
              <textarea rows={2} placeholder="מה חשבתי? מה אפשר לעשות אחרת?"
                value={notes} onChange={e => setNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right resize-none focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>
        );
      }
      const finalPot = potAfterUncalledReturn();
      // רווח/הפסד נטו של הירו = חלקו הגולמי מהקופה פחות מה שהוא עצמו שם בה
      const heroContribution = playerContribution('hero', 'river') - returnedTo('hero');
      const { bb } = getBlindSbBb();
      const potBbs = bb ? Number((finalPot / bb).toFixed(1)) : null;
      const potLabel = isTournament
        ? `${finalPot.toLocaleString('he-IL')} צ'יפים${potBbs ? ` (${potBbs}BB)` : ''}`
        : `₪${finalPot.toLocaleString('he-IL')}${potBbs ? ` (${potBbs}BB)` : ''}`;

      // שחקנים שלא קיפלו — נמצאים בשואודאון
      const sdPlayers = getShowdownPlayers();

      const PLAYER_COLORS = ['#3b82f6','#f97316','#22c55e','#a855f7','#ef4444','#06b6d4'];

      const initEqualSplit = (pot, players) => {
        const n = Math.max(players.length, 1);
        const eq = Math.round(pot / n);
        const dist = {};
        players.forEach((p, i) => {
          dist[p.actor] = i === n - 1 ? pot - eq * (n - 1) : eq;
        });
        return dist;
      };

      const handleSplitChange = (actor, val) => {
        const num = parseInt(val) || 0;
        const next = { ...splitDist, [actor]: num };
        setSplitDist(next);
        // splitDist עצמו נשאר גולמי (נדרש לוולידציית "הסכום = כל הקופה" ולפס
        // האחוזים) — רק heroProfit הופך לנטו
        if (actor === 'hero') setHeroProfit(String(num - heroContribution));
      };

      const totalSplit = Object.values(splitDist).reduce((s, v) => s + (parseInt(v) || 0), 0);
      const splitValid = totalSplit === finalPot;

      return (
      <div className="space-y-4">
        {cardsPrompt}
        {/* Pot display */}
        <div className="flex items-center justify-between px-4 py-3 rounded-2xl bg-amber-500/10 border border-amber-500/30" dir="rtl">
          <span className="text-amber-300 font-black text-lg font-mono tabular-nums">{potLabel}</span>
          <span className="text-amber-400/70 text-sm font-bold">💰 קופה סופית</span>
        </div>

        {autoDecided && autoReason && (
          <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30" dir="rtl">
            <span className="text-lg flex-shrink-0">🤖</span>
            <div className="min-w-0">
              <div className="text-xs font-bold text-blue-300">התוצאה זוהתה אוטומטית</div>
              <div className="text-xs text-slate-400 mt-0.5">{autoReason}</div>
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-bold text-slate-300 mb-3 text-right">
            מי ניצח את הקופה?
            {autoDecided && <span className="text-slate-500 font-normal"> (ניתן לשנות ידנית)</span>}
          </label>
          <div className="flex gap-2 justify-center">
            {[
              { key: 'won',   icon: '🏆', label: 'ניצחתי',  color: 'border-emerald-400 bg-emerald-600/20' },
              { key: 'lost',  icon: '💀', label: 'הפסדתי',  color: 'border-red-400    bg-red-600/20'     },
              { key: 'split', icon: '🤝', label: 'חלוקה',   color: 'border-amber-400  bg-amber-600/20'   },
            ].map(r => (
              <button key={r.key}
                onClick={() => {
                  setAutoDecided(false);
                  setResult(r.key);
                  if (r.key === 'won')  { setHeroProfit(String(finalPot - heroContribution));  setSplitDist({}); }
                  if (r.key === 'lost') { setHeroProfit(String(-heroContribution)); setSplitDist({}); }
                  if (r.key === 'split') {
                    const dist = initEqualSplit(finalPot, sdPlayers);
                    setSplitDist(dist);
                    setHeroProfit(String((dist['hero'] ?? 0) - heroContribution));
                  }
                }}
                className={`flex-1 max-w-[110px] flex flex-col items-center gap-2 p-3 rounded-2xl border-2 transition-all hover:scale-105
                  ${result === r.key ? r.color + ' scale-105 shadow-lg' : 'border-slate-600 bg-slate-800/40'}`}>
                <span className="text-3xl">{r.icon}</span>
                <span className="text-sm font-bold text-slate-200">{r.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* ── Split editor ── */}
        {result === 'split' && sdPlayers.length > 0 && (
          <div className="space-y-3 p-3 rounded-xl bg-slate-800/60 border border-amber-500/30" dir="rtl">
            {/* Header */}
            <div className="flex items-center justify-between">
              <button
                onClick={() => {
                  const dist = initEqualSplit(finalPot, sdPlayers);
                  setSplitDist(dist);
                  setHeroProfit(String((dist['hero'] ?? 0) - heroContribution));
                }}
                className="text-xs text-amber-400/80 hover:text-amber-300 font-bold border border-amber-500/30 rounded-lg px-2 py-1 hover:border-amber-400/50 transition-all">
                ⚖️ חלוקה שווה
              </button>
              <span className="text-xs font-bold text-slate-400">חלוקת הקופה:</span>
            </div>

            {/* Proportional bar */}
            {finalPot > 0 && (
              <div className="flex h-6 rounded-xl overflow-hidden" dir="ltr">
                {sdPlayers.map((p, i) => {
                  const amt = parseInt(splitDist[p.actor]) || 0;
                  const pct = Math.max(0, (amt / finalPot) * 100);
                  return (
                    <div key={p.actor}
                      className="transition-all duration-300 relative flex items-center justify-center overflow-hidden"
                      style={{ width: `${pct}%`, backgroundColor: PLAYER_COLORS[i % PLAYER_COLORS.length], minWidth: pct > 3 ? undefined : 0 }}>
                      {pct > 8 && (
                        <span className="text-[10px] font-black text-white/90 truncate px-1">
                          {Math.round(pct)}%
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Player rows */}
            {sdPlayers.map((p, i) => {
              const color = PLAYER_COLORS[i % PLAYER_COLORS.length];
              const amt = parseInt(splitDist[p.actor]) || 0;
              const pct = finalPot > 0 ? Math.round(amt / finalPot * 100) : 0;
              const bbs = bb && bb > 0 ? Number((amt / bb).toFixed(1)) : null;
              return (
                <div key={p.actor} className="flex items-center gap-2 justify-between">
                  <div className="flex items-center gap-1.5" dir="ltr">
                    <span className="text-[10px] font-mono tabular-nums text-slate-500 w-8 text-right">{pct}%</span>
                    <input
                      type="number" min="0" max={finalPot}
                      value={splitDist[p.actor] ?? ''}
                      onChange={e => handleSplitChange(p.actor, e.target.value)}
                      className="w-28 px-2 py-1 rounded-lg bg-slate-900 border border-slate-600 text-white text-sm text-right focus:outline-none focus:border-blue-500 transition-colors"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    {bbs !== null && (
                      <span className="text-[10px] font-mono tabular-nums text-slate-500">{bbs}BB</span>
                    )}
                    <span className="text-sm font-bold" style={{ color }}>{p.label}</span>
                    <div className="w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
                  </div>
                </div>
              );
            })}

            {/* Validation */}
            <div className={`text-xs text-right font-bold ${splitValid ? 'text-emerald-400' : 'text-red-400'}`}>
              {splitValid
                ? '✓ חלוקה תקינה'
                : `⚠️ סה"כ: ${totalSplit.toLocaleString('he-IL')} ≠ ${finalPot.toLocaleString('he-IL')}`}
            </div>
          </div>
        )}

        <div>
          <label className="block text-sm font-bold text-slate-300 mb-1 text-right">הערות אישיות (אופציונלי)</label>
          <textarea rows={2} placeholder="מה חשבתי? מה אפשר לעשות אחרת?"
            value={notes} onChange={e => setNotes(e.target.value)}
            className="w-full px-3 py-2 rounded-xl bg-slate-900 border border-slate-600 text-slate-200 text-sm text-right resize-none focus:border-blue-500 focus:outline-none"
          />
        </div>
      </div>
      );
    }

    // 9: Opponent cards (optional)
    if (step === 9) return (
      <div className="space-y-3" dir="rtl">
        {/* Board cards */}
        {(() => {
          const f = handData.streets.flop?.board  || [];
          const t = handData.streets.turn?.board  || [];
          const r = handData.streets.river?.board || [];
          return f.length > 0 ? (
            <div className="flex flex-col gap-2 p-3 rounded-xl bg-slate-800/40 border border-slate-700">
              <BoardDisplay cards={f} label="פלופ:" />
              {t.length > 0 && <BoardDisplay cards={t} label="טרן:" />}
              {r.length > 0 && <BoardDisplay cards={r} label="ריבר:" />}
            </div>
          ) : null;
        })()}
        <PotDisplay street="river" />
        <p className="text-sm text-slate-400 text-right">
          במידה וגילינו את קלפי היריב — הזן אותם כאן. ניתן לדלג.
        </p>
        <OpponentCardInputs />
        <button onClick={goNext}
          className="w-full py-2 rounded-xl text-xs text-slate-500 border border-dashed border-slate-700 hover:border-slate-600 hover:text-slate-400 transition-all">
          ⏭ דלג — קלפי היריב לא נגלו
        </button>
      </div>
    );

    // 11: Summary
    if (step === 11) return (
      <HandSummary
        handState={buildState()}
        narrative={narrative}
        editingHandId={editingHandId}
        entrySource={entrySource}
        narrationSessionId={narrationSessionId}
        onSaveSuccess={() => { clearDraft(); onSaved?.(); }}
        onReset={() => { clearDraft(); setEditingHandId(null); resetEntrySource(); setStep(0); setGameType(null); setHandData(initHandData()); setHeroCards([]); setOpponents([]); setResult(''); setNarrative(''); setOppRevealedCards([]); setHeroProfit(''); setSplitDist({}); setNotes(''); setAutoDecided(false); setAutoReason(''); setRevealedAtLock(false); setPotWinners(null); }}
      />
    );

    return null;
  };

  return (
    <div className="modal-overlay fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4"
      style={{ background: 'rgba(0,0,0,0.85)' }}
      onClick={onClose}>
      <div className="always-dark modal-panel-h sm:max-h-[min(88vh,100%)] w-full sm:max-w-lg flex flex-col rounded-t-3xl sm:rounded-2xl overflow-hidden shadow-2xl bg-poker-felt border border-poker-green/25"
        onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pt-5 pb-3 border-b border-poker-green/15 flex-shrink-0">
          <div className="flex items-center gap-1">
            {hasDraftInProgress && (
              <button onClick={discardAndRestart} title="מחק והתחל מחדש"
                className="w-8 h-8 flex items-center justify-center rounded-full text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition-all text-base">
                🗑
              </button>
            )}
            <button onClick={onClose} title="סגור"
              className="w-8 h-8 flex items-center justify-center rounded-full text-slate-400 hover:text-white hover:bg-slate-700 transition-all text-lg">
              ✕
            </button>
          </div>
          <h2 className="text-base font-black text-white">🃏 רישום יד פוקר</h2>
          <span className="text-xs text-slate-500">{step + 1}/{steps.length}</span>
        </div>
        {editingHandId && (
          <div className="px-5 py-1.5 text-xs font-bold text-amber-300 bg-amber-500/10 border-b border-amber-500/20 text-right flex-shrink-0">
            ✏️ עריכת יד שמורה — השמירה תעדכן את היד המקורית
          </div>
        )}

        {/* Step indicator */}
        <div className="px-5 pt-3 pb-2 flex-shrink-0">
          <StepIndicator steps={steps} current={step} onJump={jumpToStep} />
          <div className="text-xs font-bold text-blue-400 text-right mt-1">{stepLabel}</div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-4" dir="rtl">
          {renderStep()}
        </div>

        {/* Footer nav */}
        {step < 12 && (
          <div className="px-5 py-4 border-t border-poker-green/15 flex gap-3 flex-shrink-0">
            {step > 0 && (
              <button onClick={goBack}
                className="px-4 py-2.5 rounded-xl border border-slate-600 text-slate-400 text-sm font-bold hover:border-slate-500 hover:text-slate-200 transition-all">
                ← חזור
              </button>
            )}
            {step >= 5 && step <= 8 && (
              <button onClick={exitToSummaryEarly} title="עצור כאן — עבור לסיכום/וידאו בלי לחשוף איך היד נגמרה"
                className="w-11 h-11 flex-shrink-0 flex items-center justify-center rounded-xl border border-blue-500/40 text-blue-400 text-lg font-black hover:bg-blue-500/10 transition-all">
                ?
              </button>
            )}
            <button onClick={goNext} disabled={!canNext()}
              className="flex-1 py-2.5 rounded-xl font-bold text-sm transition-all disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                background: canNext() ? 'linear-gradient(135deg, #1d4ed8, #2563eb)' : undefined,
                backgroundColor: canNext() ? undefined : '#1e293b',
                color: canNext() ? '#fff' : '#64748b',
                boxShadow: canNext() ? '0 0 16px rgba(29,78,216,0.3)' : 'none',
              }}>
              {step === 10 ? '✅ צור סיכום' : 'הבא →'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
