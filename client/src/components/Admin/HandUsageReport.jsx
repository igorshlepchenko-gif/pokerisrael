import { useState, useEffect } from 'react';
import api from '../../utils/api';

// שימוש ברישום ידיים (server/services/handUsage.js): גרף משתמשים חודשי + כל הידיים שנרשמו.
// "AI" = "ספר לי את היד" (טקסט / תמונה / שמע); "רגיל" = אשף הרישום.

const PAGE = 50;
const LTR = { direction: 'ltr' };

// כחול וכתום עברו את בדיקת הפלטה (עיוורון צבעים + ניגודיות) בכהה ובבהיר; אפור = לא ידוע
const SERIES = [
  { key: 'regular', label: 'רגיל', color: '#3b82f6' },
  { key: 'ai', label: 'AI', color: '#d97706' },
  { key: 'unknown', label: 'לא ידוע', color: '#64748b' },
];

const GAME_LABELS = { tournament: 'טורניר לייב', cash: 'קאש לייב', tournament_online: 'טורניר אונליין', cash_online: 'קאש אונליין' };
const RESULT_LABELS = { won: '🏆 ניצחון', lost: '💀 הפסד', split: '🤝 חלוקה', unknown: '🤔 נקודת החלטה' };
const SUITS = { s: '♠', h: '♥', d: '♦', c: '♣' };

const monthLabel = (m, long) => new Date(`${m}-01T00:00:00`)
  .toLocaleDateString('he-IL', { month: long ? 'long' : 'short', year: long ? 'numeric' : '2-digit' });
const dateTime = (d) => new Date(d).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', dateStyle: 'short', timeStyle: 'short' });

function FlowBadge({ hand }) {
  const s = SERIES.find(x => x.key === hand.flow);
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-bold px-2 py-0.5 rounded-full border border-slate-600 text-slate-200 whitespace-nowrap">
      <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
      {s.label}{hand.used_audio ? ' · 🎙️ שמע' : ''}{hand.inferred ? ' (הוסק)' : ''}
    </span>
  );
}

function UsageChart({ months }) {
  const [hover, setHover] = useState(null);
  const shownMonths = months.slice(-12);
  const index = Math.min(hover ?? shownMonths.length - 1, shownMonths.length - 1);
  const current = shownMonths[index];
  const series = SERIES.filter(s => s.key !== 'unknown' || shownMonths.some(m => m.unknown));
  const max = Math.max(1, ...shownMonths.flatMap(m => series.map(s => m[s.key])));

  return (
    <div className="card p-4">
      <div className="flex items-baseline justify-between gap-3 flex-wrap mb-2">
        <h3 className="font-black text-white">משתמשים בפיצ'ר לפי חודש</h3>
        <div className="flex gap-3 text-xs text-slate-300">
          {series.map(s => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm" style={{ background: s.color }} />{s.label}
            </span>
          ))}
        </div>
      </div>
      <p className="text-sm text-slate-300 mb-4">
        {monthLabel(current.month, true)}: <b className="text-white">{current.total}</b> משתמשים ·
        {' '}רגיל {current.regular} · AI {current.ai} (מתוכם בשמע {current.audio})
        {current.unknown > 0 && <> · לא ידוע {current.unknown}</>}
      </p>
      {/* index.css מכריח direction:rtl על כל אלמנט — ציר הזמן צריך ltr מפורש בכל רמה */}
      <div className="flex items-end gap-2 h-44 border-b border-slate-700" style={LTR} onMouseLeave={() => setHover(null)}>
        {shownMonths.map((m, i) => (
          <div key={m.month}
            className={`flex-1 h-full flex items-end justify-center gap-[2px] rounded-t ${i === index ? 'bg-slate-500/10' : ''}`}
            style={LTR} onMouseEnter={() => setHover(i)} onClick={() => setHover(i)}>
            {series.map(s => (
              <div key={s.key} className="flex-1 max-w-6 h-full flex flex-col justify-end items-center" style={LTR}
                title={`${monthLabel(m.month, true)} · ${s.label}: ${m[s.key]} משתמשים`}>
                {m[s.key] > 0 && <span className="text-[10px] leading-4 text-slate-300 tabular-nums">{m[s.key]}</span>}
                <div className="w-full rounded-t"
                  style={{ background: s.color, height: `${(m[s.key] / max) * 85}%`, minHeight: m[s.key] ? 3 : 0 }} />
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="flex gap-2 mt-1 text-[10px] text-slate-500" style={LTR}>
        {shownMonths.map(m => <span key={m.month} className="flex-1 text-center">{monthLabel(m.month)}</span>)}
      </div>
    </div>
  );
}

function UsageTable({ months }) {
  return (
    <details className="card p-4">
      <summary className="cursor-pointer font-bold text-white text-sm">טבלה חודשית מלאה</summary>
      <div className="overflow-x-auto mt-3">
        <table className="w-full text-sm">
          <thead className="text-xs text-slate-400 border-b border-slate-700">
            <tr>
              {['חודש', 'משתמשים (סה״כ)', 'רגיל', 'AI', 'AI בשמע', 'לא ידוע', 'ידיים שנשמרו (רגיל / AI / לא ידוע)'].map(h =>
                <th key={h} className="text-right p-2">{h}</th>)}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-700/50">
            {[...months].reverse().map(m => (
              <tr key={m.month} className="tabular-nums text-slate-300">
                <td className="p-2 whitespace-nowrap">{monthLabel(m.month, true)}</td>
                <td className="p-2 font-bold text-white">{m.total}</td>
                <td className="p-2">{m.regular}</td>
                <td className="p-2">{m.ai}</td>
                <td className="p-2">{m.audio}</td>
                <td className="p-2">{m.unknown}</td>
                <td className="p-2">{m.hands.regular} / {m.hands.ai} / {m.hands.unknown}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function HandRow({ hand }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="card p-3">
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <div className="font-bold text-slate-100">{hand.user_name || `משתמש שנמחק (#${hand.user_id})`}
            {hand.user_role === 'admin' && <span className="text-xs text-slate-500 font-normal"> · אדמין</span>}
          </div>
          <div className="text-xs text-slate-500 break-all">{hand.user_email}</div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <FlowBadge hand={hand} />
          <span className="text-xs text-slate-400 tabular-nums whitespace-nowrap">{dateTime(hand.created_at)}</span>
        </div>
      </div>
      {hand.deleted ? (
        <p className="text-xs text-slate-500 mt-2">היד נמחקה ע״י המשתמש — נשאר רק הרישום (מי, מתי, איך).</p>
      ) : (
        <div className="flex items-center gap-3 flex-wrap mt-2 text-sm text-slate-300">
          <span className="font-mono font-bold" style={LTR}>
            {(hand.hero_cards || []).map((c, i) => (
              <span key={i} className={c.suit === 'h' || c.suit === 'd' ? 'text-red-400' : 'text-slate-200'}>{c.rank}{SUITS[c.suit]} </span>
            ))}
          </span>
          <span>{hand.hero_position}</span>
          <span>{GAME_LABELS[hand.game_type] || hand.game_type}</span>
          <span>{RESULT_LABELS[hand.result] || hand.result}</span>
          {(hand.narrative || hand.notes) && (
            <button onClick={() => setOpen(o => !o)} className="text-xs font-bold text-blue-400 hover:underline">
              {open ? 'הסתר' : 'הצג יד'}
            </button>
          )}
        </div>
      )}
      {open && (
        <div className="mt-2 rounded-xl bg-slate-800/60 border border-slate-700 p-3 text-sm text-slate-300 whitespace-pre-wrap">
          {hand.narrative}
          {hand.notes && <p className="mt-2 text-slate-400">📝 {hand.notes}</p>}
        </div>
      )}
    </div>
  );
}

export default function HandUsageReport() {
  const [usage, setUsage] = useState(null);
  const [list, setList] = useState(null);
  const [flow, setFlow] = useState('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [error, setError] = useState('');

  useEffect(() => {
    api.get('/admin/hands/usage')
      .then(r => setUsage(r.data))
      .catch(() => setError('לא ניתן לטעון את נתוני השימוש'));
  }, []);

  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      // השרת מחזיר עד 200 בבקשה — "טען עוד" מבקש את העמוד הבא ומחבר
      const pages = [];
      for (let offset = 0; offset < limit; offset += PAGE) {
        pages.push(api.get('/admin/hands', { params: { flow, search, limit: PAGE, offset } }));
      }
      Promise.all(pages)
        .then(res => alive && setList({ ...res[0].data, hands: res.flatMap(r => r.data.hands) }))
        .catch(() => alive && setError('לא ניתן לטעון את רשימת הידיים'));
    }, search ? 300 : 0);
    return () => { alive = false; clearTimeout(t); };
  }, [flow, search, limit]);

  if (error) return <div className="card p-12 text-center text-slate-500">{error}</div>;
  if (!usage || !list) return <div className="text-center py-10 text-slate-400">טוען…</div>;

  return (
    <div className="space-y-4" dir="rtl">
      {usage.months.length ? (
        <>
          <UsageChart months={usage.months} />
          <UsageTable months={usage.months} />
        </>
      ) : <div className="card p-10 text-center text-slate-500">עדיין לא נרשמו ידיים</div>}

      <p className="text-xs text-slate-500 leading-relaxed">
        משתמש "רגיל" = שמר באותו חודש יד דרך אשף הרישום. משתמש "AI" = השתמש ב"ספר לי את היד" (גם בלי לשמור) או שמר יד שהגיעה משם.
        אותו אדם יכול להופיע בשתי הקבוצות, ובסה״כ הוא נספר פעם אחת. לפני הוספת המעקב המקור לא נשמר: "(הוסק)" = שוחזר מתאריך היד
        ומיומן ה-AI, "לא ידוע" = אין ראיה לכאן או לכאן. ידיים שנמחקו לפני הוספת המעקב אינן נספרות, ושימוש ב-AI נרשם רק
        מ-{new Date(usage.narration_log_start).toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem' })}.
      </p>

      <div className="flex items-center justify-between gap-3 flex-wrap pt-2">
        <h3 className="font-black text-white">כל הידיים <span className="text-sm text-slate-400 font-normal">
          ({list.total} ידיים · {list.users} משתמשים)</span></h3>
        <div className="flex gap-2 flex-wrap">
          <select value={flow} onChange={e => { setFlow(e.target.value); setLimit(PAGE); }} className="input-field text-sm w-36 py-1.5" aria-label="סינון לפי מסלול">
            <option value="">כל המסלולים</option>
            <option value="regular">רגיל</option>
            <option value="ai">AI</option>
            <option value="audio">AI בשמע</option>
            <option value="unknown">לא ידוע</option>
          </select>
          <input type="text" value={search} onChange={e => { setSearch(e.target.value); setLimit(PAGE); }}
            placeholder="חיפוש לפי שם או מייל..." className="input-field text-sm w-52 py-1.5" />
        </div>
      </div>

      {list.hands.length === 0
        ? <div className="card p-10 text-center text-slate-500">לא נמצאו ידיים</div>
        : <div className="space-y-2">{list.hands.map(h => <HandRow key={h.hand_id} hand={h} />)}</div>}

      {list.hands.length < list.total && (
        <div className="text-center">
          <button onClick={() => setLimit(l => l + PAGE)} className="btn-ghost text-sm px-4">טען עוד</button>
        </div>
      )}
    </div>
  );
}
