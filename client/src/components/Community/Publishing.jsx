import { useState, useEffect } from 'react';
import api from '../../utils/api';

export const errorText = (err) => err.response?.data?.message || 'משהו השתבש, נסה שוב';

export const fieldClass = 'w-full rounded-xl bg-slate-800 border border-slate-600 text-slate-100 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none';
export const primaryClass = 'px-4 py-2 rounded-xl text-sm font-black text-white bg-blue-600 hover:bg-blue-500 disabled:opacity-40 transition-all';

/** The viewer's community profile; null until loaded (or for guests). */
export function useProfile(user) {
  const [profile, setProfile] = useState(null);
  useEffect(() => {
    if (!user) { setProfile(null); return; }
    api.get('/community/me').then(r => setProfile(r.data)).catch(() => setProfile(null));
  }, [user]);
  return [profile, setProfile];
}

export function IdentitySelect({ profile, value, onChange }) {
  return (
    <label className="flex items-center gap-2 text-xs text-slate-400">
      מפרסם בתור
      <select value={value} onChange={e => onChange(e.target.value)}
        className="rounded-lg bg-slate-800 border border-slate-600 text-slate-200 px-2 py-1">
        <option value="real">{profile.real_name}</option>
        <option value="nickname" disabled={!profile.nickname}>
          {profile.nickname || 'כינוי (יש להגדיר בהגדרות הקהילה)'}
        </option>
      </select>
    </label>
  );
}

const RULES = [
  'הדיון הוא על המשחק, לא על האדם. בלי עלבונות, איומים או הטרדה.',
  'אין לפרסם שמות או פרטים של שחקנים אחרים.',
  'אין פרסום, גיוס למועדונים או לאפליקציות, ואין תיאום משחקים על כסף או העברות.',
  'מפרסמים רק תוכן שיש לך זכות לפרסם. התוכן באחריות המפרסם.',
  'תוכן נבדק אוטומטית, ומנהל האתר רשאי להסתיר תוכן ולחסום משתמשים.',
];

/** One-time rules approval, shown before the first post or comment. */
export function RulesDialog({ onAccepted, onClose }) {
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const accept = async () => {
    try {
      const res = await api.put('/community/me', { accept_rules: true });
      onAccepted(res.data);
    } catch (err) { setError(errorText(err)); }
  };
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/75" onClick={onClose}>
      <div className="always-dark rounded-2xl border border-slate-700 bg-slate-900 p-6 max-w-md w-full" dir="rtl" onClick={e => e.stopPropagation()}>
        <h3 className="text-lg font-black text-white mb-3">תקנון קהילת הידיים</h3>
        <ul className="list-disc pr-5 text-sm text-slate-300 space-y-1.5 mb-4">{RULES.map(r => <li key={r}>{r}</li>)}</ul>
        <label className="flex items-center gap-2 text-sm text-slate-200 mb-4">
          <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} />
          אני בן/בת 18 ומעלה ומסכים/ה לתקנון
        </label>
        {error && <p className="text-sm text-red-400 mb-3">{error}</p>}
        <div className="flex gap-3">
          <button onClick={accept} disabled={!agreed} className={primaryClass}>אישור</button>
          <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-400 bg-slate-800">ביטול</button>
        </div>
      </div>
    </div>
  );
}
