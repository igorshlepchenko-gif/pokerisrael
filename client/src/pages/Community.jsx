import { useState, useEffect } from 'react';
import { Link, Navigate } from 'react-router-dom';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { useCommunityAccess, STATUS_LABELS } from '../utils/communityAccess';
import { Cards, gameLabel } from '../components/Community/HandView';
import ShareModal from '../components/Community/ShareModal';
import { useProfile, errorText, fieldClass, primaryClass } from '../components/Community/Publishing';

const SORTS = [['new', 'חדשים'], ['active', 'פעילים'], ['unanswered', 'בלי תגובות']];

function ProfileSettings({ profile, onSaved }) {
  const [nickname, setNickname] = useState(profile.nickname || '');
  const [identity, setIdentity] = useState(profile.default_identity);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    setMessage('');
    try {
      const res = await api.put('/community/me', { nickname, default_identity: identity });
      onSaved(res.data);
      setMessage('נשמר');
    } catch (err) { setMessage(errorText(err)); } finally { setSaving(false); }
  };
  return (
    <div className="card p-4 mb-4 space-y-3">
      <label className="block text-xs text-slate-400">כינוי
        <input className={`${fieldClass} mt-1`} maxLength={30} value={nickname} onChange={e => setNickname(e.target.value)} />
      </label>
      <label className="block text-xs text-slate-400">ברירת מחדל לפרסום
        <select className={`${fieldClass} mt-1`} value={identity} onChange={e => setIdentity(e.target.value)}>
          <option value="real">שם אמיתי ({profile.real_name})</option>
          <option value="nickname">כינוי</option>
        </select>
      </label>
      <div className="flex items-center gap-3">
        <button onClick={save} disabled={saving} className={primaryClass}>שמור</button>
        {message && <span className="text-sm text-slate-300">{message}</span>}
      </div>
    </div>
  );
}

export default function Community() {
  const { user } = useAuth();
  const access = useCommunityAccess();
  const [profile, setProfile] = useProfile(access.enabled ? user : null);
  const [posts, setPosts] = useState(null);
  const [more, setMore] = useState(false);
  const [sort, setSort] = useState('new');
  const [type, setType] = useState('');
  const [venue, setVenue] = useState('');
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [composing, setComposing] = useState(false);

  const load = (offset = 0) => api.get('/community/posts', { params: { sort, type, venue, offset } })
    .then(r => {
      setPosts(prev => (offset ? [...prev, ...r.data.posts] : r.data.posts));
      setMore(r.data.more);
      setError('');
    })
    .catch(err => { setPosts([]); setError(errorText(err)); });

  useEffect(() => { if (access.enabled) load(); }, [access.enabled, sort, type, venue, user?.id]);

  if (!access.loaded) return null;
  if (!access.enabled) return <Navigate to="/" replace />;

  return (
    <div className="min-h-screen py-8 px-4" dir="rtl">
      <div className="max-w-2xl mx-auto">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-2">
          <h1 className="text-2xl font-black text-white">💬 קהילת הידיים</h1>
          {user ? (
            <div className="flex gap-2">
              <button onClick={() => setSettingsOpen(o => !o)} className="px-3 py-2 rounded-xl border border-slate-600 text-slate-300 text-sm font-bold">⚙️ ההגדרות שלי</button>
              <button onClick={() => setComposing(true)} className={primaryClass}>+ פוסט עם קישור</button>
            </div>
          ) : <Link to="/register" className={primaryClass}>הרשמה כדי להגיב</Link>}
        </div>
        <p className="text-sm text-slate-400 mb-4">
          מצביעים לפני שרואים מה קרה. {user && <>לשיתוף יד: <Link to="/hands" className="text-blue-400 hover:underline">הידיים שלי</Link>.</>}
        </p>
        {!access.public && <p className="text-xs text-amber-400 mb-3">הקהילה סגורה לציבור — רק מנהלים רואים אותה כרגע.</p>}

        {settingsOpen && profile && <ProfileSettings profile={profile} onSaved={setProfile} />}
        {composing && <ShareModal onClose={() => setComposing(false)} />}

        <div className="flex gap-2 flex-wrap mb-4">
          {SORTS.map(([id, label]) => (
            <button key={id} onClick={() => setSort(id)}
              className={`px-3 py-1.5 rounded-lg text-sm font-semibold ${sort === id ? 'bg-blue-600 text-white' : 'text-slate-400 border border-slate-700'}`}>
              {label}
            </button>
          ))}
          <select value={type} onChange={e => setType(e.target.value)} className="rounded-lg bg-slate-800 border border-slate-700 text-slate-300 text-sm px-2">
            <option value="">קאש וטורניר</option><option value="cash">קאש</option><option value="tournament">טורניר</option>
          </select>
          <select value={venue} onChange={e => setVenue(e.target.value)} className="rounded-lg bg-slate-800 border border-slate-700 text-slate-300 text-sm px-2">
            <option value="">לייב ואונליין</option><option value="live">לייב</option><option value="online">אונליין</option>
          </select>
        </div>

        {error && <p className="text-sm text-red-400 mb-3">{error}</p>}
        {posts === null ? <p className="text-slate-500 text-center py-12">טוען...</p>
          : posts.length === 0 ? <p className="text-slate-500 text-center py-12">אין עדיין פוסטים כאן.</p>
            : (
              <div className="space-y-3">
                {posts.map(p => (
                  <Link key={p.id} to={`/community/${p.id}`} className="card block p-4 hover:border-blue-500/40 transition-all">
                    <div className="flex items-start justify-between gap-3">
                      <h2 className="font-black text-slate-100">{p.title}</h2>
                      {p.hero_cards && <Cards cards={p.hero_cards} className="shrink-0" />}
                    </div>
                    <p className="text-xs text-slate-500 mt-1">
                      {p.author} · {new Date(p.created_at).toLocaleDateString('he-IL')}
                      {p.game_type ? <> · {gameLabel(p)} · <bdi>{p.hero_position}</bdi></> : null}
                      {p.has_link ? ' · 🔗' : ''} · {p.votes} הצבעות · {p.comments} תגובות
                      {p.status !== 'published' && <span className="text-amber-400 font-bold"> · {STATUS_LABELS[p.status]}</span>}
                    </p>
                  </Link>
                ))}
              </div>
            )}
        {more && <button onClick={() => load(posts.length)} className="mt-4 w-full py-2 rounded-xl border border-slate-700 text-slate-300 text-sm font-bold">טען עוד</button>}
      </div>
    </div>
  );
}
