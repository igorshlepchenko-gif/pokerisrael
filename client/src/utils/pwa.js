// PWA: רישום ה-service worker והתקנה למסך הבית.
// ה-SW עצמו (public/sw.js) מטפל בהתראות דחיפה ובמסך "אין חיבור".

let deferredPrompt = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

export const isStandalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;

export const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); // iPad במצב "אתר למחשב"

// ב-iOS רק Safari יכול להוסיף למסך הבית (Chrome/Firefox/אפליקציות מובנות לא)
export const isIOSSafari = () => isIOS() && /safari/i.test(navigator.userAgent) && !/crios|fxios|edgios|opios|instagram|fban|fbav|line/i.test(navigator.userAgent);

export function initPwa() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // נציג את ההצעה בעצמנו, בזמן מתאים
    deferredPrompt = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });
}

export const canPromptInstall = () => !!deferredPrompt;

export async function promptInstall() {
  if (!deferredPrompt) return 'unavailable';
  const p = deferredPrompt;
  deferredPrompt = null;
  p.prompt();
  const { outcome } = await p.userChoice.catch(() => ({ outcome: 'dismissed' }));
  notify();
  return outcome;
}

export function subscribeInstallState(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
