import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import api from '../../utils/api';
import { deviceState, enableDevicePush } from '../../utils/devicePush';
import { eventDisplayDate } from '../../utils/whatsapp';

// כפתור "תזכיר לי" בכרטיס/שורת טורניר: לחיצה אחת שומרת תזכורת למופע הקרוב, והשרת שולח
// התראה שעתיים לפני ההתחלה (services/userPush.js). אם ההתראות עוד לא פעילות במכשיר —
// הלחיצה מפעילה אותן (בקשת הרשאה אחת).

// מצב משותף לכל הכפתורים בעמוד: נטען פעם אחת למשתמש, ולא פעם לכל כרטיס
let reminds = new Set();
let loadedFor = null;
const listeners = new Set();
const key = (id, day) => `${id}|${day}`;
const emit = () => listeners.forEach((l) => l());
const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const snapshot = () => reminds;

function ensureLoaded(userId) {
  if (loadedFor === userId) return;
  loadedFor = userId;
  if (!userId) { reminds = new Set(); emit(); return; }
  api.get('/push/user/reminds')
    .then(({ data }) => { reminds = new Set(data.map((r) => key(r.tournament_id, r.day))); emit(); })
    .catch(() => { loadedFor = null; });
}

const IL_DAY = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

export default function RemindButton({ t, compact = false }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const set = useSyncExternalStore(subscribe, snapshot);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');

  useEffect(() => { ensureLoaded(user?.id ?? null); }, [user?.id]);
  useEffect(() => { if (!note) return undefined; const id = setTimeout(() => setNote(''), 6000); return () => clearTimeout(id); }, [note]);

  const startIso = eventDisplayDate(t);
  const msLeft = startIso ? new Date(startIso) - Date.now() : -1;
  // לא מציעים תזכורת לטורניר שמתחיל בעוד פחות מ-15 דקות, שכבר התחיל, או רחוק מדי
  if (!(msLeft > 15 * 60000 && msLeft < 14 * 86400000)) return null;
  if (t.tournament_type === 'cash' || t.tournament_type === 'online_cash') return null;

  const day = IL_DAY(startIso);
  const on = set.has(key(t.id, day));

  const toggle = async (e) => {
    e.stopPropagation();
    if (busy) return;
    if (!user) return navigate('/login');
    setBusy(true); setNote('');
    try {
      if (on) {
        await api.post('/push/user/unremind', { tournament_id: t.id, day });
        reminds = new Set(reminds); reminds.delete(key(t.id, day)); emit();
        return;
      }
      let state = await deviceState();
      if (state === 'ios-install') return navigate('/notifications');
      if (state === 'off') state = await enableDevicePush();
      if (state === 'denied') return setNote('ההתראות חסומות במכשיר הזה. אפשר לאפשר בהגדרות הדפדפן.');
      if (state === 'unsupported') return setNote('הדפדפן הזה לא תומך בהתראות.');
      if (state !== 'on') return setNote('כדי לקבל תזכורת צריך לאשר התראות.');
      await api.post('/push/user/remind', { tournament_id: t.id, day });
      reminds = new Set(reminds).add(key(t.id, day)); emit();
      setNote('נזכיר לך שעתיים לפני ההתחלה.');
    } catch (err) {
      setNote(err?.response?.data?.message || 'לא הצלחתי לקבוע תזכורת, נסה שוב.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={compact ? '' : 'mt-2'}>
      <button
        onClick={toggle} disabled={busy} aria-pressed={on} title={on ? 'לחץ לביטול התזכורת' : 'תזכורת שעתיים לפני ההתחלה'}
        className={`flex items-center justify-center gap-1.5 w-full font-bold rounded-xl border transition-colors disabled:opacity-60
          ${compact ? 'py-1.5 px-3 text-[11px] whitespace-nowrap' : 'min-h-[40px] py-2 px-4 text-sm'}
          ${on ? 'bg-amber-500/15 border-amber-500/50 text-amber-300' : 'bg-slate-800/60 border-slate-600 text-slate-200 hover:bg-slate-700'}`}
      >
        <span aria-hidden>{on ? '🔔' : '⏰'}</span>
        {busy ? 'רגע...' : on ? 'נזכיר לך ✓' : 'תזכיר לי'}
      </button>
      {note && <p className="text-[11px] text-slate-300 mt-1 text-center" role="status">{note}</p>}
    </div>
  );
}
