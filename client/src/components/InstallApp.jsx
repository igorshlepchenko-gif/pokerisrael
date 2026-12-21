import { useEffect, useState } from 'react';
import { canPromptInstall, isIOS, isIOSSafari, isStandalone, promptInstall, subscribeInstallState } from '../utils/pwa';

// הצעה להתקין את האתר כאפליקציה (מסך הבית). מופיעה רק בנייד, אחרי אישור העוגיות,
// אחרי כמה שניות באתר, ופעם בחודש לכל היותר אם נסגרה.
const DISMISS_KEY = 'pli_install_dismissed';
const DISMISS_DAYS = 30;
const DELAY_MS = 15000;

const isMobile = () => window.matchMedia?.('(max-width: 820px)').matches && (navigator.maxTouchPoints > 0);
const dismissedRecently = () => {
  const t = Number(localStorage.getItem(DISMISS_KEY) || 0);
  return t && Date.now() - t < DISMISS_DAYS * 86400000;
};

export default function InstallApp() {
  const [ready, setReady] = useState(false);
  const [canPrompt, setCanPrompt] = useState(canPromptInstall());
  const [open, setOpen] = useState(false);       // הסבר התקנה ב-iOS
  const [closed, setClosed] = useState(false);

  useEffect(() => {
    if (isStandalone() || !isMobile() || dismissedRecently()) return undefined;
    const unsub = subscribeInstallState(() => setCanPrompt(canPromptInstall()));
    const timer = setTimeout(() => {
      // לא מערימים על באנר העוגיות
      if (localStorage.getItem('pli_cookie_consent')) setReady(true);
    }, DELAY_MS);
    return () => { unsub(); clearTimeout(timer); };
  }, []);

  const ios = isIOS();
  // באנדרואיד מציגים רק כשהדפדפן באמת מוכן להתקנה; ב-iOS תמיד (אין אירוע כזה)
  if (!ready || closed || (!ios && !canPrompt)) return null;

  const dismiss = () => { localStorage.setItem(DISMISS_KEY, String(Date.now())); setClosed(true); setOpen(false); };

  const install = async () => {
    if (ios) return setOpen(true);
    const outcome = await promptInstall();
    if (outcome === 'accepted') setClosed(true); else dismiss();
  };

  return (
    <>
      {/* bottom-16: כדי לא לכסות על כפתור הנגישות שבפינה השמאלית התחתונה */}
      <div className="fixed bottom-16 inset-x-0 z-[70] p-3 animate-slide-up" dir="rtl">
        <div className="max-w-md mx-auto rounded-2xl border border-slate-700 bg-slate-900/95 backdrop-blur shadow-2xl px-4 py-3 flex items-center gap-3">
          <img src="/icons/icon-192.png" alt="" className="w-11 h-11 rounded-xl shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-white leading-tight">פוקר ישראל באפליקציה</p>
            <p className="text-xs text-slate-400 leading-snug">גישה מהירה ממסך הבית, בלי דפדפן</p>
          </div>
          <button onClick={install} className="btn-primary text-sm px-4 py-2 shrink-0 whitespace-nowrap">
            {ios ? 'איך מתקינים' : 'התקן'}
          </button>
          <button onClick={dismiss} aria-label="סגור" className="text-slate-400 hover:text-white text-xl leading-none px-1 shrink-0">×</button>
        </div>
      </div>

      {open && (
        <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/60 p-3" dir="rtl" onClick={() => setOpen(false)}>
          <div className="w-full max-w-sm rounded-2xl border border-slate-700 bg-slate-900 p-5 text-slate-200" onClick={(e) => e.stopPropagation()}>
            <p className="font-bold text-white text-lg mb-3">הוספה למסך הבית באייפון</p>
            {isIOSSafari() ? (
              <ol className="list-decimal pr-5 space-y-2 text-sm">
                <li>לחץ על כפתור השיתוף <span aria-hidden>⬆️</span> בתחתית Safari.</li>
                <li>גלול ובחר <b>&quot;הוסף למסך הבית&quot;</b>.</li>
                <li>לחץ <b>&quot;הוסף&quot;</b>. האייקון יופיע בין האפליקציות שלך.</li>
              </ol>
            ) : (
              <p className="text-sm">באייפון אפשר להתקין רק מתוך <b>Safari</b>. פתח את pokerisrael.org ב-Safari ונסה שוב.</p>
            )}
            <button onClick={() => setOpen(false)} className="mt-4 w-full py-2 rounded-xl font-bold text-white bg-blue-600 hover:bg-blue-500">הבנתי</button>
          </div>
        </div>
      )}
    </>
  );
}
