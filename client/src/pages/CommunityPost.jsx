import { useState, useEffect } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import api from '../utils/api';
import { useAuth } from '../context/AuthContext';
import { useCommunityAccess, CHOICE_LABELS, STATUS_LABELS } from '../utils/communityAccess';
import HandView from '../components/Community/HandView';
import HandVideoCanvas from '../components/HandLogger/HandVideoCanvas';
import { useProfile, IdentitySelect, RulesDialog, errorText, fieldClass, primaryClass } from '../components/Community/Publishing';

const linkButton = 'text-xs text-slate-500 hover:text-slate-200 transition-colors';

function VoteBox({ post, user, onVote }) {
  const { vote } = post;
  if (vote.revealed) {
    return (
      <div className="card p-4">
        <p className="text-xs text-slate-400 mb-2">ההצבעות ({vote.total})</p>
        {vote.options.map(o => {
          const pct = vote.total ? Math.round(((vote.results[o] || 0) / vote.total) * 100) : 0;
          return (
            <div key={o} className="flex items-center gap-2 text-sm text-slate-200 mb-1">
              <span className="w-16">{CHOICE_LABELS[o]}{vote.mine === o ? ' ✓' : ''}</span>
              <div className="flex-1 h-3 rounded bg-slate-800 overflow-hidden"><div className="h-full bg-blue-500" style={{ width: `${pct}%` }} /></div>
              <span className="w-10 text-left font-mono text-xs">{pct}%</span>
            </div>
          );
        })}
      </div>
    );
  }
  return (
    <div className="card p-4 text-center">
      {user ? (
        <>
          <div className="flex justify-center gap-3">
            {vote.options.map(o => <button key={o} onClick={() => onVote(o)} className={primaryClass}>{CHOICE_LABELS[o]}</button>)}
          </div>
          <p className="text-xs text-slate-500 mt-2">ההמשך והתוצאה נחשפים אחרי ההצבעה. אי אפשר לשנות אותה.</p>
        </>
      ) : (
        <p className="text-sm text-slate-300">
          <Link to="/login" className="text-blue-400 font-bold hover:underline">התחבר</Link> או <Link to="/register" className="text-blue-400 font-bold hover:underline">הירשם</Link> כדי להצביע ולראות מה קרה.
        </p>
      )}
    </div>
  );
}

export default function CommunityPost() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const access = useCommunityAccess();
  const [profile, setProfile] = useProfile(access.enabled ? user : null);
  const [post, setPost] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState('');
  const [replyTo, setReplyTo] = useState(null);
  const [identity, setIdentity] = useState('real');
  const [sending, setSending] = useState(false);
  const [askRules, setAskRules] = useState(false);

  const load = () => api.get(`/community/posts/${id}`)
    .then(r => setPost(r.data))
    .catch(err => setError(errorText(err)));

  useEffect(() => { setPost(null); setError(''); if (access.enabled) load(); }, [id, access.enabled, user?.id]);
  useEffect(() => { if (profile) setIdentity(profile.default_identity); }, [profile]);

  if (!access.loaded) return null;
  if (!access.enabled) return <Navigate to="/" replace />;

  const act = async (fn) => {
    setNotice('');
    try { await fn(); } catch (err) { setNotice(errorText(err)); }
  };

  const onVote = (choice) => act(async () => setPost((await api.post(`/community/posts/${id}/vote`, { choice })).data));

  const send = () => {
    if (!profile.rules_accepted) { setAskRules(true); return; }
    setSending(true);
    act(async () => {
      const res = await api.post(`/community/posts/${id}/comments`, { body: draft, identity, parent_id: replyTo?.id });
      setDraft('');
      setReplyTo(null);
      await load();
      if (res.data.status === 'pending') setNotice('התגובה ממתינה לאישור מנהל');
    }).finally(() => setSending(false));
  };

  const report = (target_type, target_id) => {
    const reason = window.prompt('מה הבעיה בתוכן הזה?');
    if (reason === null) return;
    act(async () => setNotice((await api.post('/community/reports', { target_type, target_id, reason })).data.message));
  };

  const removePost = () => {
    if (!window.confirm('למחוק את הפוסט? הדיון יימחק איתו.')) return;
    act(async () => { await api.delete(`/community/posts/${id}`); navigate('/community'); });
  };
  const removeComment = (commentId) => {
    if (!window.confirm('למחוק את התגובה?')) return;
    act(async () => { await api.delete(`/community/comments/${commentId}`); await load(); });
  };
  const like = (commentId) => act(async () => { await api.post(`/community/comments/${commentId}/like`); await load(); });
  const swapIdentity = (path, current) => act(async () => {
    await api.patch(`/community/${path}/identity`, { identity: current === 'real' ? 'nickname' : 'real' });
    await load();
  });

  const share = () => {
    const url = `${window.location.origin}/community/${post.id}`;
    window.open(`https://wa.me/?text=${encodeURIComponent(`${post.title}\n${url}`)}`, '_blank', 'noopener');
  };

  if (error) return <div className="min-h-screen py-16 text-center text-slate-400" dir="rtl">{error} · <Link to="/community" className="text-blue-400">לקהילה</Link></div>;
  if (!post) return <div className="min-h-screen py-16 text-center text-slate-500">טוען...</div>;

  const comment = (c, isReply) => (
    <div key={c.id} className={`card p-3 ${isReply ? 'mr-6' : ''}`}>
      <p className="text-xs text-slate-500 mb-1">
        <span className="font-bold text-slate-300">{c.author}</span>
        {c.is_post_author && <span className="text-blue-400"> · כותב הפוסט</span>}
        {' · '}{new Date(c.created_at).toLocaleDateString('he-IL')}
        {c.status !== 'published' && <span className="text-amber-400 font-bold"> · {STATUS_LABELS[c.status]}{c.status_reason ? `: ${c.status_reason}` : ''}</span>}
      </p>
      <p className="text-sm text-slate-200 whitespace-pre-wrap break-words">{c.body}</p>
      {user && (
        <div className="flex gap-3 mt-2">
          <button onClick={() => like(c.id)} className={c.liked ? 'text-xs text-blue-400 font-bold' : linkButton}>👍 {c.likes}</button>
          {!isReply && <button onClick={() => setReplyTo(c)} className={linkButton}>הגב</button>}
          {!c.mine && <button onClick={() => report('comment', c.id)} className={linkButton}>דווח</button>}
          {c.mine && profile?.nickname && <button onClick={() => swapIdentity(`comments/${c.id}`, c.identity)} className={linkButton}>{c.identity === 'real' ? 'הצג בכינוי' : 'הצג בשם אמיתי'}</button>}
          {(c.mine || user.role === 'admin') && <button onClick={() => removeComment(c.id)} className={linkButton}>מחק</button>}
        </div>
      )}
    </div>
  );

  const roots = post.comments.filter(c => !c.parent_id);

  return (
    <div className="min-h-screen py-8 px-4" dir="rtl">
      <div className="max-w-2xl mx-auto space-y-4">
        <Link to="/community" className="text-sm text-blue-400 hover:underline">→ לכל הדיונים</Link>
        <div>
          <h1 className="text-2xl font-black text-white break-words">{post.title}</h1>
          <p className="text-xs text-slate-500 mt-1">{post.author} · {new Date(post.created_at).toLocaleDateString('he-IL')}</p>
          {post.status !== 'published' && (
            <p className="text-sm text-amber-400 mt-2">{STATUS_LABELS[post.status]}{post.status_reason ? `: ${post.status_reason}` : ''} — רק אתה רואה את הפוסט.</p>
          )}
        </div>
        {post.body && <p className="text-sm text-slate-300 whitespace-pre-wrap break-words">{post.body}</p>}

        {post.youtube_id ? (
          <iframe className="w-full aspect-video rounded-2xl" title={post.title} allowFullScreen
            src={`https://www.youtube-nocookie.com/embed/${post.youtube_id}`} />
        ) : post.link_url && (
          <a href={post.link_url} target="_blank" rel="noopener noreferrer nofollow ugc" dir="ltr" className="block text-sm text-blue-400 underline break-all text-left">{post.link_url}</a>
        )}

        {post.hand && <HandView hand={post.hand} stopped={!!post.vote && !post.vote.revealed} />}
        {post.vote && <VoteBox post={post} user={user} onVote={onVote} />}
        {/* Before the vote post.hand stops at the decision, so the video does too and ends by asking */}
        {post.hand && user && <HandVideoCanvas key={`${post.id}-${!post.vote || post.vote.revealed}`} handState={post.hand} />}

        <div className="flex gap-3 flex-wrap">
          {post.status === 'published' && <button onClick={share} className="px-3 py-1.5 rounded-lg text-sm font-bold text-white bg-green-600">שתף בוואטסאפ</button>}
          {user && !post.mine && <button onClick={() => report('post', post.id)} className={linkButton}>דווח</button>}
          {post.mine && profile?.nickname && <button onClick={() => swapIdentity(`posts/${post.id}`, post.identity)} className={linkButton}>{post.identity === 'real' ? 'הצג בכינוי' : 'הצג בשם אמיתי'}</button>}
          {(post.mine || user?.role === 'admin') && <button onClick={removePost} className={linkButton}>מחק פוסט</button>}
        </div>

        {notice && <p className="text-sm text-amber-400">{notice}</p>}

        <h2 className="text-lg font-black text-white">תגובות ({post.comments.length})</h2>
        {roots.map(c => (
          <div key={c.id} className="space-y-2">
            {comment(c, false)}
            {post.comments.filter(r => r.parent_id === c.id).map(r => comment(r, true))}
          </div>
        ))}

        {post.status === 'published' && (user && profile ? (
          <div className="card p-3 space-y-2">
            {replyTo && <p className="text-xs text-slate-400">תגובה ל{replyTo.author} · <button onClick={() => setReplyTo(null)} className="text-blue-400">ביטול</button></p>}
            <textarea className={fieldClass} rows={3} maxLength={1500} placeholder="מה היית עושה, ולמה?" value={draft} onChange={e => setDraft(e.target.value)} />
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <IdentitySelect profile={profile} value={identity} onChange={setIdentity} />
              <button onClick={send} disabled={sending || !draft.trim()} className={primaryClass}>{sending ? 'בודק...' : 'הגב'}</button>
            </div>
          </div>
        ) : !user && (
          <p className="text-sm text-slate-400 text-center"><Link to="/login" className="text-blue-400 font-bold">התחבר</Link> כדי להגיב.</p>
        ))}
      </div>
      {askRules && <RulesDialog onClose={() => setAskRules(false)} onAccepted={p => { setProfile(p); setAskRules(false); }} />}
    </div>
  );
}
