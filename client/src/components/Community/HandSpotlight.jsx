import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../../utils/api';
import { useAuth } from '../../context/AuthContext';
import { useCommunityAccess, CHOICE_LABELS, ACTION_LABELS } from '../../utils/communityAccess';
import { Cards, gameLabel } from './HandView';
import { errorText, primaryClass } from './Publishing';

// אחרי כמה טורנירים בלוז משתלבת היד (הפרסום הממומן מגיע אחרי 4)
export const SPOTLIGHT_SLOT_AFTER = 3;

/** The hand to show in the tournament list, or null. Voting updates it in place. */
export function useSpotlight() {
  const { user } = useAuth();
  const { enabled } = useCommunityAccess();
  const [post, setPost] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setPost(null);
    setError('');
    if (!enabled) return undefined;
    let alive = true;
    api.get('/community/spotlight')
      .then(r => { if (alive) setPost(r.data.post); })
      .catch(() => {});
    return () => { alive = false; };
  }, [enabled, user?.id]);

  const vote = async (choice) => {
    setError('');
    try {
      const { data } = await api.post(`/community/posts/${post.id}/vote`, { choice });
      setPost({ ...data, comment_count: post.comment_count });
    } catch (err) { setError(errorText(err)); }
  };

  return { post, error, vote, user };
}

/** Where the hero stands at the stop point: the board and the last action faced. */
function situation(hand) {
  const streets = ['preflop', 'flop', 'turn', 'river'].map(n => hand.hand_data?.streets?.[n] || {});
  const board = streets.flatMap(s => s.board || []);
  const last = streets.flatMap(s => s.actions || []).at(-1);
  const who = last && (last.actor === 'hero' ? 'הירו' : (hand.hand_data.opponents || []).find(o => o.id === last.actor)?.label || 'יריב');
  return { board, facing: last ? `${who}: ${ACTION_LABELS[last.action] || last.action}${last.amount ? ` ${last.amount}` : ''}` : '' };
}

export default function HandSpotlight({ spotlight, row = false }) {
  const { post, error, vote, user } = spotlight;
  if (!post?.hand || !post.vote) return null;
  const { board, facing } = situation(post.hand);
  const { options, revealed, mine, total, results } = post.vote;

  return (
    <div dir="rtl" className={`bg-blue-950/30 ${row ? 'px-4 py-3 border-r-4 border-blue-500' : 'rounded-2xl p-4 border border-blue-500/40'}`}>
      <div className={row ? 'flex flex-col md:flex-row md:items-center gap-3 md:gap-6' : 'flex flex-col gap-3 h-full'}>
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-3 text-xs">
            <span className="font-black text-blue-400">🃏 יד לדיון</span>
            <span className="text-slate-500">{total} הצביעו · {post.comment_count} תגובות</span>
          </div>
          <Link to={`/community/${post.id}`} className="block font-black text-white mt-1 hover:underline">{post.title}</Link>
          <div className="flex items-center gap-x-3 gap-y-1 flex-wrap mt-2 text-xs text-slate-400">
            <span>{gameLabel(post.hand)} · <bdi>{post.hand.hero_position}</bdi></span>
            <Cards cards={post.hand.hero_cards} />
            {!revealed && board.length > 0 && <span className="flex items-center gap-2">בורד <Cards cards={board} /></span>}
            {!revealed && facing && <bdi>{facing}</bdi>}
          </div>
        </div>

        <div className={row ? 'md:w-64 shrink-0' : 'mt-auto'}>
          {revealed ? (
            options.map(o => {
              const pct = total ? Math.round(((results[o] || 0) / total) * 100) : 0;
              return (
                <div key={o} className="flex items-center gap-2 text-xs text-slate-200 mb-1">
                  <span className="w-12">{CHOICE_LABELS[o]}{mine === o ? ' ✓' : ''}</span>
                  <div className="flex-1 h-2 rounded bg-slate-800 overflow-hidden"><div className="h-full bg-blue-500" style={{ width: `${pct}%` }} /></div>
                  <span className="w-9 text-left font-mono">{pct}%</span>
                </div>
              );
            })
          ) : user ? (
            <div className="flex gap-2">
              {options.map(o => <button key={o} type="button" onClick={() => vote(o)} className={`${primaryClass} flex-1`}>{CHOICE_LABELS[o]}</button>)}
            </div>
          ) : (
            <Link to="/login" className="text-sm font-bold text-blue-400 hover:underline">התחבר כדי להצביע</Link>
          )}
          {error && <p className="text-xs text-red-400 mt-1">{error}</p>}
          <Link to={`/community/${post.id}`} className="inline-block text-xs font-bold text-blue-400 mt-2 hover:underline">
            {revealed ? 'לתוצאה ולדיון ←' : 'ליד המלאה ←'}
          </Link>
        </div>
      </div>
    </div>
  );
}
