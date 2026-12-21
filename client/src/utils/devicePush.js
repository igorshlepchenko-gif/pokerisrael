// התראות דחיפה במכשיר של המשתמש — משותף לעמוד /notifications ולכפתור "תזכיר לי" בכרטיס
import api from './api';
import { isIOS, isStandalone } from './pwa';

export const pushSupported = () =>
  typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToUint8Array(b64) {
  const pad = '='.repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

export async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

// האם המכשיר הזה רשום להתראות משתמש: 'on' | 'off' | 'denied' | 'ios-install' | 'unsupported'
export async function deviceState() {
  if (!pushSupported()) return isIOS() && !isStandalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentSubscription();
  if (!sub) return 'off';
  const { data } = await api.get('/push/user/state', { params: { endpoint: sub.endpoint } });
  return data.subscribed ? 'on' : 'off';
}

// מפעיל התראות במכשיר (מבקש הרשאה, נרשם, שומר בשרת). מחזיר את המצב החדש
export async function enableDevicePush() {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const { data } = await api.get('/push/vapid-public-key');
  const sub = (await reg.pushManager.getSubscription())
    || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(data.publicKey) }));
  await api.post('/push/user/subscribe', { subscription: sub.toJSON() });
  return 'on';
}
