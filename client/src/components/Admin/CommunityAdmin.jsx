import { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import api from '../../utils/api';
import { STATUS_LABELS } from '../../utils/communityAccess';

/** Community moderation: content waiting for approval, reports, blocked users. */
export default function CommunityAdmin() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  const load = () => api.get('/admin/community/queue')
    .then(r => { setData(r.data); setError(''); })
    .catch(err => setError(err.response?.data?.message || 'שגיאה בטעינה'));
  useEffect(() => { load(); }, []);

  const act = async (fn) => {
    try { await fn(); await load(); } catch (err) { setError(err.response?.data?.message || 'הפעולה נכשלה'); }
  };
  const decide = (item, action) => act(() => api.post(`/admin/community/${item.type}/${item.id}/decide`, { action }));
  const block = (userId, blocked) => {
    if (blocked && !window.confirm('לחסום את המשתמש מפרסום בקהילה?')) return;
    act(() => api.patch(`/admin/community/users/${userId}/block`, { blocked }));
  };

  if (!data) return <p className="text-slate-500">{error || 'טוען...'}</p>;

  return (
    <div className="space-y-4" dir="rtl">
      <p className="text-sm text-slate-400">
        {data.public ? 'הקהילה פתוחה לציבור.' : 'הקהילה סגורה לציבור (רק מנהלים). לפתיחה: משתנה הסביבה COMMUNITY_PUBLIC=true בשרת.'}
        {' '}<Link to="/community" className="text-blue-400 hover:underline">לעמוד הקהילה</Link>
      </p>
      {error && <p className="text-sm text-red-400">{error}</p>}
      {data.items.length === 0 && <p className="text-slate-500">אין תוכן שממתין לטיפול.</p>}
      {data.items.map(item => (
        <div key={`${item.type}-${item.id}`} className="card p-4">
          <p className="text-xs text-slate-500 mb-1">
            {item.type === 'post' ? 'פוסט' : 'תגובה'} · {STATUS_LABELS[item.status] || 'מפורסם'} · {item.user_name} ({item.user_email})
            {item.identity === 'nickname' && ` · בכינוי ${item.nickname}`}
            {item.reports > 0 && <span className="text-red-400 font-bold"> · {item.reports} דיווחים</span>}
          </p>
          {item.title && <p className="font-bold text-slate-100">{item.title}</p>}
          <p className="text-sm text-slate-300 whitespace-pre-wrap break-words">{item.body}</p>
          {item.status_reason && <p className="text-xs text-amber-400 mt-1">{item.status_reason}</p>}
          {item.report_reasons && <p className="text-xs text-red-300 mt-1">{item.report_reasons}</p>}
          <div className="flex gap-2 mt-3 flex-wrap">
            <button onClick={() => decide(item, 'approve')} className="px-3 py-1.5 rounded-lg text-sm font-bold text-white bg-green-600">אשר</button>
            <button onClick={() => decide(item, 'reject')} className="px-3 py-1.5 rounded-lg text-sm font-bold text-white bg-red-600">דחה</button>
            <Link to={`/community/${item.post_id}`} className="px-3 py-1.5 text-sm text-blue-400">פתח</Link>
            <button onClick={() => block(item.user_id, !item.blocked)} className="px-3 py-1.5 text-sm text-slate-400">
              {item.blocked ? 'בטל חסימה' : 'חסום משתמש'}
            </button>
          </div>
        </div>
      ))}
      {data.blocked.length > 0 && (
        <div>
          <h3 className="font-bold text-slate-300 mb-2">משתמשים חסומים</h3>
          {data.blocked.map(u => (
            <p key={u.user_id} className="text-sm text-slate-400">
              {u.user_name} ({u.user_email}) · <button onClick={() => block(u.user_id, false)} className="text-blue-400">בטל חסימה</button>
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
