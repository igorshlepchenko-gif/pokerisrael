import { useEffect, useState, useCallback, useRef } from 'react';
import api from '../utils/api';
import { isIOS, isStandalone } from '../utils/pwa';

// התראות על טורנירים (server/services/userPush.js):
//  • מועדון: הודעה כשנוסף בו טורניר חדש. אם נבחרו גם ימים, מקבלים גם תזכורת בבוקר של יום הטורניר.
//  • ימים מועדפים בכל המועדונים: אותו דבר, לכל מועדון.
// באייפון: התראות עובדות רק כשהאתר מותקן במסך הבית (iOS 16.4+).

const MAX_FOLLOWS = 20;
const DAYS = ['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ש']; // 0 = ראשון
const DAY_NAMES = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'];
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

const toggleDay = (days, d) => (days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort());

// שורת ימים: כפתור לכל יום. activeDays = ימים שבהם באמת יש טורנירים (מודגשים)
function DayChips({ selected, onToggle, activeDays, label }) {
  return (
    <div className="flex gap-1.5" role="group" aria-label={label}>
      {DAYS.map((name, d) => {
        const on = selected.includes(d);
        const hasTournaments = !activeDays || activeDays.includes(d);
        return (
          <button key={d} onClick={() => onToggle(d)} aria-pressed={on} title={`יום ${DAY_NAMES[d]}`}
            className={`w-9 h-9 rounded-full text-sm font-bold border transition-colors
              ${on ? 'bg-blue-600 border-blue-500 text-white'
                : hasTournaments ? 'bg-slate-800 border-slate-600 text-slate-200 hover:bg-slate-700'
                  : 'bg-transparent border-slate-800 text-slate-600 hover:text-slate-300'}`}>
            {name}
          </button>
        );
      })}
    </div>
  );
}

export default function Notifications() {
  const [device, setDevice] = useState('checking'); // checking | ios-install | unsupported | denied | off | on
  const [venues, setVenues] = useState([]);
  const [venueDays, setVenueDays] = useState({});   // באילו ימים יש טורנירים בכל מועדון
  const [follows, setFollows] = useState({});       // { venueId: [ימים] } — מערך ריק = כל הימים (רק "טורניר חדש")
  const [globalDays, setGlobalDays] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const saveTimer = useRef(null);
  const pending = useRef(null);

  const loadDevice = useCallback(async () => {
    if (!supported()) return setDevice(isIOS() && !isStandalone() ? 'ios-install' : 'unsupported');
    if (Notification.permission === 'denied') return setDevice('denied');
    const sub = await currentSubscription();
    if (!sub) return setDevice('off');
    const { data } = await api.get('/push/user/state', { params: { endpoint: sub.endpoint } });
    setDevice(data.subscribed ? 'on' : 'off');
  }, []);

  // שמירה אוטומטית (הכול נשלח יחד, אחרי שהמשתמש מפסיק ללחוץ לרגע)
  const flush = useCallback(async () => {
    clearTimeout(saveTimer.current);
    const p = pending.current;
    if (!p) return;
    pending.current = null;
    try {
      await api.put('/push/user/prefs', {
        follows: Object.entries(p.follows).map(([id, days]) => ({ venue_id: Number(id), days: days.length ? days : null })),
        days: p.days,
      });
      setMsg('');
    } catch (err) {
      setMsg(err?.response?.data?.message || 'השמירה נכשלה, נסה שוב.');
    }
  }, []);

  const save = (nextFollows, nextDays) => {
    pending.current = { follows: nextFollows, days: nextDays };
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(flush, 400);
  };

  useEffect(() => {
    api.get('/tournaments/public-venues').then((r) => setVenues(r.data)).catch(() => {});
    api.get('/push/user/state').then(({ data }) => {
      setFollows(Object.fromEntries(data.follows.map((f) => [f.venue_id, f.days || []])));
      setGlobalDays(data.days || []);
      setVenueDays(data.venue_days || {});
      setLoaded(true);
    }).catch(() => {});
    loadDevice().catch(() => setDevice('unsupported'));
    return () => { flush(); }; // יציאה מהעמוד באמצע המתנה לא מאבדת שינוי
  }, [loadDevice, flush]);

  const toggleVenue = (id) => {
    const next = { ...follows };
    if (id in next) delete next[id];
    else if (Object.keys(next).length >= MAX_FOLLOWS) return setMsg(`אפשר לעקוב אחרי עד ${MAX_FOLLOWS} מועדונים.`);
    else next[id] = [];
    setFollows(next); setMsg(''); save(next, globalDays);
  };
  const toggleVenueDay = (id, d) => {
    const next = { ...follows, [id]: toggleDay(follows[id] || [], d) };
    setFollows(next); save(next, globalDays);
  };
  const toggleGlobalDay = (d) => {
    const next = toggleDay(globalDays, d);
    setGlobalDays(next); save(follows, next);
  };

  const enable = async () => {
    setBusy(true); setMsg('');
    try {
      const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setDevice(perm === 'denied' ? 'denied' : 'off'); return; }
      const { data } = await api.get('/push/vapid-public-key');
      const sub = (await reg.pushManager.getSubscription())
        || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(data.publicKey) }));
      await api.post('/push/user/subscribe', { subscription: sub.toJSON() });
      setDevice('on');
      setMsg('ההתראות הופעלו במכשיר הזה.');
    } catch (err) {
      setMsg('לא הצלחתי להפעיל: ' + (err?.message || 'שגיאה'));
    } finally {
      setBusy(false);
    }
  };

  const disable = async () => {
    setBusy(true); setMsg('');
    try {
      const sub = await currentSubscription();
      if (sub) {
        const r = await api.post('/push/user/unsubscribe', { endpoint: sub.endpoint }).catch(() => null);
        if (!r || r.data?.removedFully !== false) await sub.unsubscribe().catch(() => {});
      }
      setDevice('off'); setMsg('ההתראות בוטלו במכשיר הזה.');
    } finally { setBusy(false); }
  };

  const test = async () => {
    setBusy(true); setMsg('');
    try {
      const r = await api.post('/push/user/test');
      setMsg(r.data.sent ? 'נשלחה התראת בדיקה. היא אמורה להופיע בעוד כמה שניות.' : 'לא נמצא מכשיר רשום. נסה להפעיל מחדש.');
    } catch { setMsg('שגיאה בשליחה'); } finally { setBusy(false); }
  };

  const followedCount = Object.keys(follows).length;
  const anyRule = followedCount > 0 || globalDays.length > 0;

  return (
    <div className="max-w-2xl mx-auto px-4 py-8" dir="rtl">
      <h1 className="text-2xl font-black text-white mb-1">🔔 התראות על טורנירים</h1>
      <p className="text-slate-400 mb-6 text-sm leading-relaxed">
        נודיע לך כשנוסף טורניר חדש, ובבוקר של יום שסימנת נזכיר לך להירשם, כדי שלא תפספס. לא נשלח הודעות בין 22:00 ל-08:00.
      </p>

      <section className="card p-4 mb-5">
        <h2 className="font-bold text-white mb-3">1. התראות במכשיר הזה</h2>
        {device === 'checking' && <p className="text-slate-400 text-sm">בודק...</p>}
        {device === 'unsupported' && <p className="text-slate-400 text-sm">הדפדפן הזה לא תומך בהתראות. באייפון יש להוסיף את האתר למסך הבית (iOS 16.4 ומעלה).</p>}
        {device === 'ios-install' && (
          <ol className="list-decimal pr-5 space-y-1 text-sm text-slate-300">
            <li>פתח את האתר ב-<b>Safari</b> באייפון.</li>
            <li>לחץ על כפתור השיתוף <span aria-hidden>⬆️</span> בתחתית המסך.</li>
            <li>בחר <b>&quot;הוסף למסך הבית&quot;</b>.</li>
            <li>פתח את &quot;פוקר ישראל&quot; מהמסך הבית, התחבר, וחזור לעמוד הזה.</li>
          </ol>
        )}
        {device === 'denied' && <p className="text-slate-400 text-sm">ההתראות חסומות למכשיר הזה. כדי לאפשר: הגדרות הדפדפן או הגדרות המכשיר ← התראות ← פוקר ישראל.</p>}
        {device === 'off' && (
          <button onClick={enable} disabled={busy} className="btn-primary w-full disabled:opacity-50">{busy ? 'מפעיל...' : 'הפעל התראות במכשיר הזה'}</button>
        )}
        {device === 'on' && (
          <div className="flex gap-2">
            <span className="flex-1 text-emerald-300 text-sm self-center">✓ התראות פעילות במכשיר הזה</span>
            <button onClick={test} disabled={busy} className="py-2 px-3 rounded-xl text-sm font-bold text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-50">שלח בדיקה</button>
            <button onClick={disable} disabled={busy} className="py-2 px-3 rounded-xl text-sm text-slate-300 bg-slate-800 hover:bg-slate-700">בטל</button>
          </div>
        )}
      </section>

      <section className="card p-4 mb-5">
        <h2 className="font-bold text-white mb-1">2. ימים מועדפים בכל המועדונים</h2>
        <p className="text-slate-400 text-xs mb-3">למשל &quot;ראשון&quot;: בבוקר של כל יום ראשון נזכיר לך מה מתקיים היום.</p>
        <DayChips selected={globalDays} onToggle={toggleGlobalDay} label="ימים מועדפים בכל המועדונים" />
      </section>

      <section className="card p-4">
        <div className="flex items-baseline justify-between mb-1">
          <h2 className="font-bold text-white">3. מועדונים</h2>
          <span className="text-xs text-slate-400">{followedCount}/{MAX_FOLLOWS}</span>
        </div>
        <p className="text-slate-400 text-xs mb-3">
          לחץ על מועדון כדי לקבל הודעה על טורניר חדש בו. כדי לקבל גם תזכורת בבוקר של הטורניר, סמן את הימים שמעניינים אותך
          (ימים מודגשים הם ימים שבהם יש שם טורנירים). בלי ימים מסומנים תקבל רק הודעה על טורניר חדש.
        </p>
        {!loaded || venues.length === 0 ? <p className="text-slate-400 text-sm">טוען מועדונים...</p> : (
          <ul className="space-y-2">
            {venues.map((v) => {
              const on = v.id in follows;
              return (
                <li key={v.id} className={`rounded-xl border transition-colors ${on ? 'border-blue-500/50 bg-blue-500/10' : 'border-slate-700 bg-slate-800/50'}`}>
                  <button onClick={() => toggleVenue(v.id)} aria-pressed={on}
                    className={`w-full flex items-center gap-3 text-right px-3 py-2 ${on ? 'text-white' : 'text-slate-300 hover:bg-slate-800'} rounded-xl`}>
                    {v.logo_url
                      ? <img src={v.logo_url} alt="" className="w-8 h-8 rounded-full object-contain bg-slate-900 shrink-0" />
                      : <span className="w-8 h-8 rounded-full bg-slate-700 shrink-0" />}
                    <span className="flex-1 text-sm font-semibold truncate">{v.name}</span>
                    <span aria-hidden className="text-lg">{on ? '🔔' : '🔕'}</span>
                  </button>
                  {on && (
                    <div className="px-3 pb-3 pt-1">
                      <p className="text-xs text-slate-400 mb-2">
                        {follows[v.id].length ? 'תזכורת בבוקר של הימים:' : 'תזכורת ביום הטורניר (אופציונלי):'}
                      </p>
                      <DayChips selected={follows[v.id]} onToggle={(d) => toggleVenueDay(v.id, d)} activeDays={venueDays[v.id]} label={`ימים ב${v.name}`} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {device !== 'on' && device !== 'checking' && anyRule && (
          <p className="text-amber-300/90 text-xs mt-3">שים לב: ההתראות עוד לא פעילות במכשיר הזה, ולכן עדיין לא תקבל הודעות.</p>
        )}
      </section>

      {msg && <p className="mt-4 text-emerald-300 text-sm" role="status">{msg}</p>}
    </div>
  );
}
