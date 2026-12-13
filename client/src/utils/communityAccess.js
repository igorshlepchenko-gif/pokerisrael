import { useState, useEffect } from 'react';
import api from './api';
import { useAuth } from '../context/AuthContext';

/**
 * Whether the hand community is open to the current visitor, and to everyone.
 * The server decides (COMMUNITY_PUBLIC); `loaded` keeps pages from redirecting
 * before the answer is in.
 */
let cache = { key: null, promise: null };

export function useCommunityAccess() {
  const { user, loading } = useAuth();
  const [state, setState] = useState({ enabled: false, public: false, loaded: false });

  useEffect(() => {
    if (loading) return undefined;
    const key = user?.id || 'guest';
    if (cache.key !== key) {
      cache = { key, promise: api.get('/community/access').then(r => r.data) };
      cache.promise.catch(() => { cache = { key: null, promise: null }; });
    }
    let alive = true;
    cache.promise
      .then(data => { if (alive) setState({ ...data, loaded: true }); })
      .catch(() => { if (alive) setState({ enabled: false, public: false, loaded: true }); });
    return () => { alive = false; };
  }, [user, loading]);

  return state;
}

export const CHOICE_LABELS = { fold: 'פולד', call: 'קול', raise: 'רייז', check: 'צ׳ק', bet: 'בט' };
export const STREET_LABELS = { preflop: 'פרה-פלופ', flop: 'פלופ', turn: 'טרן', river: 'ריבר' };
export const ACTION_LABELS = {
  ...CHOICE_LABELS, limp: 'לימפ', 'three-bet': '3-בט', 'four-bet': '4-בט', allin: 'אול-אין',
};
export const STATUS_LABELS = { pending: 'ממתין לאישור', rejected: 'לא אושר', hidden: 'מוסתר' };
