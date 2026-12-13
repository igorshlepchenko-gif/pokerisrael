import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../utils/api';
import { useAuth } from '../../context/AuthContext';
import { ACTION_LABELS, STREET_LABELS } from '../../utils/communityAccess';
import { useProfile, IdentitySelect, RulesDialog, errorText, fieldClass, primaryClass } from './Publishing';

/** New post. With `hand` it shares a saved hand; without, a link or video. */
export default function ShareModal({ hand, onClose }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [profile, setProfile] = useProfile(user);
  const [identity, setIdentity] = useState('real');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [link, setLink] = useState('');
  const [points, setPoints] = useState([]);
  const [stop, setStop] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [askRules, setAskRules] = useState(false);

  useEffect(() => { if (profile) setIdentity(profile.default_identity); }, [profile]);
  useEffect(() => {
    if (!hand) return;
    api.get(`/community/share-options/${hand.id}`).then(r => {
      setPoints(r.data.points);
      // Default to the last decision — usually the one worth arguing about
      setStop(r.data.points.length ? String(r.data.points[r.data.points.length - 1].stopIndex) : '');
    }).catch(err => setError(errorText(err)));
  }, [hand?.id]);

  const submit = async () => {
    if (!profile.rules_accepted) { setAskRules(true); return; }
    setSending(true);
    setError('');
    try {
      const res = await api.post('/community/posts', {
        title, body, link_url: link, identity,
        ...(hand ? { hand_id: hand.id, stop_index: stop === '' ? null : Number(stop) } : {}),
      });
      navigate(`/community/${res.data.id}`);
      onClose();
    } catch (err) {
      setError(errorText(err));
    } finally { setSending(false); }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-black/75" onClick={onClose}>
      <div className="always-dark rounded-2xl border border-slate-700 bg-slate-900 p-5 max-w-lg w-full max-h-[90vh] overflow-y-auto" dir="rtl" onClick={e => e.stopPropagation()}>
        <h3 className="text-lg font-black text-white mb-3">{hand ? 'שיתוף יד לדיון' : 'פוסט חדש'}</h3>
        <div className="space-y-3">
          <input className={fieldClass} maxLength={120} placeholder="כותרת, למשל: קול מול אול-אין בבאבל?" value={title} onChange={e => setTitle(e.target.value)} />
          <textarea className={fieldClass} rows={4} maxLength={3000} placeholder="מה השאלה שלך? מה ידעת על היריב?" value={body} onChange={e => setBody(e.target.value)} />
          <input className={fieldClass} dir="ltr" placeholder={hand ? 'קישור לסרטון (לא חובה)' : 'קישור לסרטון או לדף'} value={link} onChange={e => setLink(e.target.value)} />
          {hand && (
            <label className="block text-xs text-slate-400">
              איפה לעצור את היד להצבעה
              <select className={`${fieldClass} mt-1`} value={stop} onChange={e => setStop(e.target.value)}>
                {points.map(p => (
                  <option key={p.stopIndex} value={p.stopIndex}>
                    {p.action ? `לפני ה${ACTION_LABELS[p.action] || p.action} שלך ב${STREET_LABELS[p.street]}` : 'בסוף היד כפי שנרשמה'}
                  </option>
                ))}
                <option value="">בלי הצבעה, להציג את כל היד</option>
              </select>
            </label>
          )}
          {hand && <p className="text-xs text-slate-500">שמות היריבים וההערות הפרטיות שלך לא מתפרסמים.</p>}
          {profile && <IdentitySelect profile={profile} value={identity} onChange={setIdentity} />}
          {error && <p className="text-sm text-red-400">{error}</p>}
          <div className="flex gap-3">
            <button onClick={submit} disabled={sending || !profile || title.trim().length < 3 || (!hand && !link.trim())} className={primaryClass}>
              {sending ? 'בודק ומפרסם...' : 'פרסם'}
            </button>
            <button onClick={onClose} className="px-4 py-2 rounded-xl text-sm font-bold text-slate-400 bg-slate-800">ביטול</button>
          </div>
        </div>
      </div>
      {askRules && (
        <div onClick={e => e.stopPropagation()}>
          <RulesDialog onClose={() => setAskRules(false)} onAccepted={p => { setProfile(p); setAskRules(false); }} />
        </div>
      )}
    </div>
  );
}
