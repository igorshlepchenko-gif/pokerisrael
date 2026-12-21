import { useEffect, useState, useCallback } from 'react';
import api from '../utils/api';
import { isIOS, isStandalone } from '../utils/pwa';

// התראות על טורנירים חדשים במועדונים שהמשתמש בוחר (server/services/userPush.js).
// באייפון: התראות עובדות רק כשהאתר מותקן במסך הבית (iOS 16.4+).

const MAX_FOLLOWS = 20;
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

export default function Notifications() {
  const [device, setDevice] = useState('checking'); // checking | ios-install | unsupported | denied | off | on
  const [venues, setVenues] = useState([]);
  const [follows, setFollows] = useState([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const loadDevice = useCallback(async () => {
    if (!supported()) return setDevice(isIOS() && !isStandalone() ? 'ios-install' : 'unsupported');
    if (Notification.permission === 'denied') return setDevice('denied');
    const sub = await currentSubscription();
    if (!sub) return setDevice('off');
    const { data } = await api.get('/push/user/state', { params: { endpoint: sub.endpoint } });
    setFollows(data.follows);
    setDevice(data.subscribed ? 'on' : 'off');
  }, []);

  useEffect(() => {
    api.get('/tournaments/public-venues').then((r) => setVenues(r.data)).catch(() => {});
    api.get('/push/user/state').then((r) => setFollows(r.data.follows)).catch(() => {});
    loadDevice().catch(() => setDevice('unsupported'));
  }, [loadDevice]);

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
      setMsg(follows.length ? 'ההתראות הופעלו במכשיר הזה.' : 'ההתראות הופעלו. עכשיו בחר מועדונים.');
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

  const toggle = async (id) => {
    const prev = follows;
    const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
    if (next.length > MAX_FOLLOWS) return setMsg(`אפשר לעקוב אחרי עד ${MAX_FOLLOWS} מועדונים.`);
    setFollows(next); setMsg('');
    try {
      const { data } = await api.put('/push/user/follows', { venue_ids: next });
      setFollows(data.follows);
    } catch (err) {
      setFollows(prev);
      setMsg(err?.response?.data?.message || 'השמירה נכשלה, נסה שוב.');
    }
  };

  return (
    <div className="max-w-2xl mx-auto px-4 py-8" dir="rtl">
      <h1 className="text-2xl font-black text-white mb-1">🔔 התראות על טורנירים חדשים</h1>
      <p className="text-slate-400 mb-6 text-sm leading-relaxed">
        בחר מועדונים, וכשיתווסף בהם טורניר חדש תקבל התראה. לא נשלח הודעות בין 22:00 ל-08:00, וכמה טורנירים חדשים מגיעים בהתראה אחת.
      </p>

      <section className="card p-4 mb-6">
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

      <section className="card p-4">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="font-bold text-white">2. אחרי אילו מועדונים לעקוב</h2>
          <span className="text-xs text-slate-400">{follows.length}/{MAX_FOLLOWS}</span>
        </div>
        {venues.length === 0 ? <p className="text-slate-400 text-sm">טוען מועדונים...</p> : (
          <ul className="grid sm:grid-cols-2 gap-2">
            {venues.map((v) => {
              const on = follows.includes(v.id);
              return (
                <li key={v.id}>
                  <button onClick={() => toggle(v.id)} aria-pressed={on}
                    className={`w-full flex items-center gap-3 text-right rounded-xl border px-3 py-2 transition-colors ${on ? 'border-blue-500/50 bg-blue-500/10 text-white' : 'border-slate-700 bg-slate-800/50 text-slate-300 hover:bg-slate-800'}`}>
                    {v.logo_url
                      ? <img src={v.logo_url} alt="" className="w-8 h-8 rounded-full object-contain bg-slate-900 shrink-0" />
                      : <span className="w-8 h-8 rounded-full bg-slate-700 shrink-0" />}
                    <span className="flex-1 text-sm font-semibold truncate">{v.name}</span>
                    <span aria-hidden className="text-lg">{on ? '🔔' : '🔕'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {device !== 'on' && follows.length > 0 && device !== 'checking' && (
          <p className="text-amber-300/90 text-xs mt-3">שים לב: ההתראות עוד לא פעילות במכשיר הזה, ולכן עדיין לא תקבל הודעות.</p>
        )}
      </section>

      {msg && <p className="mt-4 text-emerald-300 text-sm" role="status">{msg}</p>}
    </div>
  );
}
