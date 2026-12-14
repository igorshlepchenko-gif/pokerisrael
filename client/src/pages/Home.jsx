import { useState, useEffect, useRef, useCallback, Fragment } from 'react';
import api from '../utils/api';
import { splitCanaries } from '../utils/pageToken';
import TournamentCard from '../components/Tournament/TournamentCard';
import TournamentListRow from '../components/Tournament/TournamentListRow';
import TournamentDetailModal from '../components/Tournament/TournamentDetailModal';
import NearbyTournamentModal from '../components/Tournament/NearbyTournamentModal';
import VenueMultiSelect from '../components/VenueMultiSelect';
import { DAYS_HE } from '../utils/whatsapp';
import HandLoggerSection from '../components/HandLogger/HandLoggerSection';
import ServiceShowcase from '../components/ServiceShowcase';
import NextTournamentPill from '../components/NextTournamentPill';
import { useAuth } from '../context/AuthContext';
import { getVariant, trackAb } from '../utils/ab';
import NearbyPromoVideo from '../components/NearbyPromoVideo';
import LiveTournamentsBanner from '../components/LiveTournamentsBanner';
import { OnlineEmptyCard } from '../components/OnlinePromo';
import PromoCarousel, { PromoListRow, PROMO_SLOT_AFTER } from '../components/PromoCarousel';
import HandSpotlight, { useSpotlight, SPOTLIGHT_SLOT_AFTER } from '../components/Community/HandSpotlight';

// עטיפה לטורנירי פיתיון: מחוץ למסך, מוסתר מקוראי מסך, לא ניתן לפוקוס/לחיצה,
// ו-data-nosnippet כדי שגוגל לא יציג את הטקסט שלהם בתוצאות חיפוש
const HIDDEN_PROPS = {
  'aria-hidden': 'true',
  'data-nosnippet': '',
  inert: '',
  style: { position: 'absolute', left: '-10000px', top: 'auto', width: '1px', height: '1px', overflow: 'hidden' },
};

export default function Home() {
  const { user } = useAuth();

  const [tournaments, setTournaments] = useState([]);
  // טורנירי "פיתיון" (canary) — נשארים ב-DOM כדי שמי שמעתיק את הדף יקבל אותם, אבל מוסתרים מהגולש
  const [hiddenTournaments, setHiddenTournaments] = useState([]);
  const [loading, setLoading] = useState(true);
  // עימוד — השרת מחזיר עמוד אחד בכל פעם; העמוד הבא נטען אוטומטית בגלילה לתחתית הרשימה
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);
  const [tournamentType, setTournamentType] = useState('live');
  const [search, setSearch] = useState('');
  const [city, setCity] = useState('');
  const [day, setDay] = useState('');
  const [gtdMin, setGtdMin] = useState('');
  const [cities, setCities] = useState([]);
  const [viewMode, setViewMode] = useState(() => localStorage.getItem('pli_view') || 'list');
  const [sort, setSort] = useState('start_time');
  const [selectedTournament, setSelectedTournament] = useState(null);
  const [showNearby, setShowNearby] = useState(false);
  // יד לדיון בתוך הלוז (קהילת הידיים) — null למי שאין לו גישה
  const spotlight = useSpotlight();

  // ניסוי A/B על הכיתוב של כפתור "מצא טורניר קרוב אליי".
  // הווריאנט נקבע פעם אחת למבקר, וה-impression נרשם פעם אחת לטעינה — השרת
  // ממילא מנטרל כפילויות לפי מבקר, כך שריענון לא מנפח את התוצאות.
  const [nearbyVariant] = useState(() => getVariant('nearby_button'));
  useEffect(() => { trackAb('nearby_button', nearbyVariant, 'impression'); }, [nearbyVariant]);
  const [allVenues, setAllVenues] = useState([]);
  const [selectedVenues, setSelectedVenues] = useState([]);
  const [stats, setStats] = useState({ tournaments: null, venues: null, users: null });
  const [allBrands, setAllBrands] = useState([]);

  useEffect(() => {
    api.get('/tournaments/public-venues')
      .then(res => setAllVenues(res.data))
      .catch(() => {});
    api.get('/stats')
      .then(res => setStats(res.data))
      .catch(() => {});
    api.get('/tournaments/all-brands')
      .then(res => setAllBrands(res.data))
      .catch(() => {});
  }, []);

  // דיבאונס גם לחיפוש (שכעת מיושם אוטומטית כמו שאר הפילטרים, לא רק ב-Enter/לחיצה)
  // וגם ל-GTD מינימום, שקודם ירה בקשה על כל הקשת מקש בשדה המספר
  useEffect(() => {
    const timer = setTimeout(() => fetchTournaments(), 400);
    return () => clearTimeout(timer);
  }, [tournamentType, city, day, sort, selectedVenues, gtdMin, search]);

  const buildParams = () => {
      const params = { sort };
      if (city) params.city = city;
      if (day !== '') params.day = day;
      if (search) params.search = search;
      if (selectedVenues.length > 0) params.venue_ids = selectedVenues.join(',');
      if (gtdMin) params.gtd_min = gtdMin;
      if (tournamentType !== 'all') params.tournament_type = tournamentType;
      return params;
  };

  const fetchTournaments = async () => {
    const myId = ++requestId.current;
    setLoading(true);
    try {
      const res = await api.get('/tournaments', { params: { ...buildParams(), page: 1 } });
      if (myId !== requestId.current) return; // סינון חדש כבר בדרך
      const { visible, hidden } = await splitCanaries(res.data.items);
      setTournaments(visible);
      setHiddenTournaments(hidden);
      setTotal(res.data.total);
      setPage(1);
      setHasMore(res.data.has_more);
      if (res.data.cities?.length > 0) setCities(res.data.cities);
    } catch {
      // show empty
      if (myId === requestId.current) { setTournaments([]); setHiddenTournaments([]); setTotal(0); setHasMore(false); }
    } finally {
      if (myId === requestId.current) setLoading(false);
    }
  };

  const loadMore = useCallback(async () => {
    if (loadingMore || !hasMore) return;
    const myId = requestId.current;
    setLoadingMore(true);
    try {
      const res = await api.get('/tournaments', { params: { ...buildParams(), page: page + 1 } });
      if (myId !== requestId.current) return;
      const { visible, hidden } = await splitCanaries(res.data.items);
      // בלי כפילויות, למקרה שטורניר זז בין עמודים בזמן הגלילה
      setTournaments(prev => [...prev, ...visible.filter(t => !prev.some(p => p.id === t.id))]);
      setHiddenTournaments(prev => [...prev, ...hidden.filter(t => !prev.some(p => p.id === t.id))]);
      setPage(page + 1);
      setHasMore(res.data.has_more);
    } catch {
      setHasMore(false);
    } finally {
      setLoadingMore(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadingMore, hasMore, page, tournamentType, city, day, sort, selectedVenues, gtdMin, search]);

  // טעינת העמוד הבא כשהגולש מתקרב לתחתית הרשימה
  const sentinelRef = useRef(null);
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const obs = new IntersectionObserver(entries => {
      if (entries[0].isIntersecting) loadMore();
    }, { rootMargin: '600px' });
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasMore, loadMore, viewMode, loading]);

  // ספירה: הסך מהשרת, פחות פיתיונות שכבר זוהו בעמודים שנטענו
  const shownCount = Math.max(tournaments.length, total - hiddenTournaments.length);

  const handleSearch = (e) => { e.preventDefault(); fetchTournaments(); };

  const switchView = (mode) => {
    setViewMode(mode);
    localStorage.setItem('pli_view', mode);
  };

  return (
    <div className="min-h-screen">
      {/* Tournament detail modal */}
      {selectedTournament && (
        <TournamentDetailModal
          tournament={selectedTournament}
          onClose={() => setSelectedTournament(null)}
          brands={allBrands}
        />
      )}
      {showNearby && (
        <NearbyTournamentModal
          onClose={() => setShowNearby(false)}
          onShowDetails={(t) => { setShowNearby(false); setSelectedTournament(t); }}
        />
      )}
      {/* Hero */}
      <div className="hero-bg relative overflow-hidden py-20 px-4">
        {/* Animated background dots */}
        <div className="absolute inset-0 pointer-events-none select-none overflow-hidden">
          <div className="absolute top-1/4 right-1/4 w-96 h-96 rounded-full opacity-[0.06]"
            style={{ background: 'radial-gradient(circle, #1d4ed8, transparent)' }} />
          <div className="absolute bottom-0 left-1/3 w-64 h-64 rounded-full opacity-[0.05]"
            style={{ background: 'radial-gradient(circle, #22d3ee, transparent)' }} />
          {/* Subtle grid */}
          <div className="absolute inset-0 opacity-[0.03]"
            style={{ backgroundImage: 'linear-gradient(rgba(96,165,250,1) 1px, transparent 1px), linear-gradient(90deg, rgba(96,165,250,1) 1px, transparent 1px)', backgroundSize: '60px 60px' }} />
        </div>

        <div className="relative max-w-7xl mx-auto flex flex-col lg:flex-row items-center gap-10 lg:gap-8">
          {/* Service showcase — מסתובב בין השירותים באתר, לוחצים כדי לעבור אליהם */}
          <div className="w-full lg:w-[380px] shrink-0 lg:order-2">
            <ServiceShowcase />
          </div>

          <div className="flex-1 text-center lg:order-1">
            {/* Next tournament pill — real data, cycles through the upcoming list */}
            <NextTournamentPill tournaments={tournaments} />

            {/* Main heading */}
            <h1 className="text-5xl sm:text-6xl lg:text-7xl font-black text-white leading-tight mb-6 animate-slide-up">
              כל הפוקר{' '}
              <span style={{
                background: 'linear-gradient(to bottom, #fff 0%, #fff 16%, #0038b8 16%, #0038b8 40%, #fff 40%, #fff 60%, #0038b8 60%, #0038b8 84%, #fff 84%, #fff 100%)',
                WebkitBackgroundClip: 'text',
                WebkitTextFillColor: 'transparent',
                backgroundClip: 'text',
                filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.7))',
              }}>
                בישראל
              </span>
              <br />
              <span style={{ background: 'linear-gradient(135deg, #60a5fa, #22d3ee)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent' }}>
                במקום אחד
              </span>
            </h1>

            {/* Stats */}
            <div className="flex justify-center gap-4 sm:gap-8 mb-10 flex-wrap">
              {[
                { icon: '🏆', value: stats.tournaments, label: 'טורנירים זמינים להרשמה' },
                { icon: '📍', value: stats.venues,      label: 'מועדונים פעילים' },
                { icon: '👥', value: stats.users,       label: 'משתמשים' },
              ].map(s => (
                <div key={s.label} className="stat-card text-center min-w-[110px]">
                  <div className="text-2xl mb-1">{s.icon}</div>
                  <div className="text-2xl font-black text-white">
                    {s.value === null ? '...' : s.value.toLocaleString('he-IL')}
                  </div>
                  <div className="text-xs text-slate-400 mt-0.5">{s.label}</div>
                </div>
              ))}
            </div>

            {/* מציאת הטורניר הקרוב ביותר — הכפתור מוטמע בתוך סרטון שרץ בלופ */}
            <div className="mb-4">
              <NearbyPromoVideo>
                <button
                  onClick={() => { trackAb('nearby_button', nearbyVariant, 'click'); setShowNearby(true); }}
                  className="inline-flex flex-col items-start gap-0 min-h-[44px] justify-center
                    bg-blue-600/55 hover:bg-blue-600/80 backdrop-blur-md border border-white/25
                    text-white py-1.5 px-3 rounded-xl
                    hover:scale-[1.03] active:scale-95 transition-all duration-200"
                >
                  <span className="font-black text-sm leading-tight drop-shadow-[0_1px_3px_rgba(0,0,0,0.9)]">
                    {nearbyVariant === 'a' ? '🔥 מגרד לך?' : '⚡ אקשן בסביבה'}
                  </span>
                  <span className="text-[10px] font-semibold text-white/85 leading-tight drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
                    מצא טורניר קרוב אליי
                  </span>
                </button>
              </NearbyPromoVideo>
            </div>
          </div>
        </div>
      </div>

      {/* ── רץ עכשיו: שלב נוכחי + ספירה לסגירת הרשמה מאוחרת ── */}
      <LiveTournamentsBanner onSelect={setSelectedTournament} />

      {/* ── Hand Logger Section ── */}
      <HandLoggerSection />

      {/* ── Type selector (מוסתר זמנית — רק טורניר לייב מוצג) ── */}
      {/* להפעיל בעתיד:
      <div className="max-w-7xl mx-auto px-4 mb-6">
        <div className="flex gap-3 justify-center flex-wrap">
          { all / live / cash / online tabs }
        </div>
      </div>
      */}

      {/* Filters */}
      <div className="max-w-7xl mx-auto px-4 mb-8">
        <form onSubmit={handleSearch} className="card p-4 flex flex-wrap gap-3 items-end">
          <div className="flex-1 min-w-[160px]">
            <label className="block text-xs text-slate-400 mb-1">חיפוש</label>
            <input type="text" value={search} onChange={e => setSearch(e.target.value)}
              className="input-field text-sm" placeholder="שם טורניר, מועדון..." />
          </div>
          <div className="min-w-[140px]">
            <label className="block text-xs text-slate-400 mb-1">עיר</label>
            <select value={city} onChange={e => setCity(e.target.value)} className="input-field text-sm">
              <option value="">כל הערים</option>
              {cities.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="min-w-[140px]">
            <label className="block text-xs text-slate-400 mb-1">יום</label>
            <select value={day} onChange={e => setDay(e.target.value)} className="input-field text-sm">
              <option value="">כל הימים</option>
              {DAYS_HE.map((d, i) => <option key={i} value={i}>{d}</option>)}
            </select>
          </div>
          <VenueMultiSelect
            venues={allVenues}
            selected={selectedVenues}
            onChange={setSelectedVenues}
          />
          <div className="min-w-[130px]">
            <label className="block text-xs text-slate-400 mb-1">💰 GTD מינימום (₪)</label>
            <input type="number" value={gtdMin} onChange={e => setGtdMin(e.target.value)}
              className="input-field text-sm" placeholder="ללא הגבלה" min="0" />
          </div>
          <button type="submit" className="btn-primary text-sm py-2 px-5 min-w-[90px]">🔍 חיפוש</button>
          {(search || city || day !== '' || selectedVenues.length > 0 || gtdMin) && (
            <button type="button" className="btn-ghost text-sm py-2 px-5 min-w-[90px]"
              onClick={() => { setSearch(''); setCity(''); setDay(''); setSelectedVenues([]); setGtdMin(''); fetchTournaments(); }}>
              נקה
            </button>
          )}
        </form>
      </div>

      {/* Results */}
      <div className="max-w-7xl mx-auto px-4 pb-12">
        {loading ? (
          <div className="text-center py-20">
            <div className="text-5xl mb-4 animate-spin inline-block">🂡</div>
            <p className="text-slate-400">טוען טורנירים...</p>
          </div>
        ) : tournaments.length === 0 ? (
          <div className="text-center py-20">
            <div className="text-6xl mb-4 opacity-20">🃏</div>
            <h3 className="text-xl font-semibold text-slate-400 mb-2">לא נמצאו טורנירים</h3>
            <p className="text-slate-500 text-sm">נסה לשנות את פרמטרי החיפוש</p>
            <OnlineEmptyCard source="home_empty" title="אין טורניר לייב בסינון הזה? באונליין תמיד יש משחק" className="mt-8" />
          </div>
        ) : (
          <>
            {/* Toolbar: count + sort + view toggle */}
            <div className="flex items-center justify-between gap-3 mb-5 min-h-[36px]">
              <h2 className="text-lg font-bold text-slate-300 flex items-center">
                {shownCount} טורנירים נמצאו
              </h2>

              <div className="flex items-center gap-2">
                {/* Sort selector */}
                <div className="flex items-center gap-2 bg-slate-800 border border-slate-700 rounded-xl px-3 py-1.5">
                  <span className="text-xs text-slate-400">מיון:</span>
                  <select
                    value={sort}
                    onChange={e => setSort(e.target.value)}
                    className="text-sm text-slate-200 outline-none cursor-pointer"
                    style={{ background: '#0d1526' }}
                  >
                    <option value="start_time"  style={{ background: '#0d1526', color: '#e2e8f0' }}>הקרובים ביותר</option>
                    <option value="day"          style={{ background: '#0d1526', color: '#e2e8f0' }}>לפי יום בשבוע</option>
                    <option value="cost_asc"     style={{ background: '#0d1526', color: '#e2e8f0' }}>עלות: נמוך לגבוה</option>
                    <option value="cost_desc"    style={{ background: '#0d1526', color: '#e2e8f0' }}>עלות: גבוה לנמוך</option>
                    <option value="venue_name"   style={{ background: '#0d1526', color: '#e2e8f0' }}>שם מועדון א-ת</option>
                  </select>
                </div>

                {/* View toggle */}
                <div className="flex items-center gap-1 bg-slate-800 p-1 rounded-xl border border-slate-700">
                  <button onClick={() => switchView('grid')} title="תצוגת כרטיסים"
                    className={`px-3 py-1.5 rounded-lg text-sm transition-all ${viewMode === 'grid' ? 'bg-poker-green text-white' : 'text-slate-400 hover:text-slate-200'}`}>
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                      <path fillRule="evenodd" d="M4.25 2A2.25 2.25 0 002 4.25v2.5A2.25 2.25 0 004.25 9h2.5A2.25 2.25 0 009 6.75v-2.5A2.25 2.25 0 006.75 2h-2.5zm0 9A2.25 2.25 0 002 13.25v2.5A2.25 2.25 0 004.25 18h2.5A2.25 2.25 0 009 15.75v-2.5A2.25 2.25 0 006.75 11h-2.5zm9-9A2.25 2.25 0 0011 4.25v2.5A2.25 2.25 0 0013.25 9h2.5A2.25 2.25 0 0018 6.75v-2.5A2.25 2.25 0 0015.75 2h-2.5zm0 9A2.25 2.25 0 0011 13.25v2.5A2.25 2.25 0 0013.25 18h2.5A2.25 2.25 0 0018 15.75v-2.5A2.25 2.25 0 0015.75 11h-2.5z" clipRule="evenodd" />
                    </svg>
                  </button>
                  <button onClick={() => switchView('list')} title="תצוגת רשימה"
                    className={`px-3 py-1.5 rounded-lg text-sm transition-all ${viewMode === 'list' ? 'bg-poker-green text-white' : 'text-slate-400 hover:text-slate-200'}`}>
                    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-4 h-4">
                      <path fillRule="evenodd" d="M2 4.75A.75.75 0 012.75 4h14.5a.75.75 0 010 1.5H2.75A.75.75 0 012 4.75zm0 5A.75.75 0 012.75 9h14.5a.75.75 0 010 1.5H2.75A.75.75 0 012 9.75zm0 5a.75.75 0 01.75-.75h14.5a.75.75 0 010 1.5H2.75a.75.75 0 01-.75-.75z" clipRule="evenodd" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>

            {/* Grid view */}
            {viewMode === 'grid' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                {tournaments.map((t, i) => (
                  <Fragment key={t.id}>
                    <TournamentCard t={t} index={i} onClick={() => setSelectedTournament(t)} brands={allBrands} />
                    {i === Math.min(SPOTLIGHT_SLOT_AFTER, tournaments.length) - 1 && <HandSpotlight spotlight={spotlight} />}
                    {i === Math.min(PROMO_SLOT_AFTER, tournaments.length) - 1 && <PromoCarousel source="home_grid" />}
                  </Fragment>
                ))}
                {hiddenTournaments.map((t, i) => (
                  <div key={`h${t.id}`} {...HIDDEN_PROPS}>
                    <TournamentCard t={t} index={tournaments.length + i} onClick={() => {}} brands={allBrands} />
                  </div>
                ))}
              </div>
            )}

            {/* List view */}
            {viewMode === 'list' && (
              <div className="card overflow-hidden pi-watermark">
                {/* Table header */}
                <div className="hidden md:grid tournament-list-grid gap-4 px-5 py-3 border-b border-slate-700 text-xs font-bold text-slate-400 uppercase tracking-wider">
                  <span>טורניר / מועדון</span>
                  <span>כתובת</span>
                  <span>התחלה</span>
                  <span>עלות</span>
                  <span></span>
                </div>
                <div className="divide-y divide-slate-700/50">
                  {tournaments.map((t, i) => (
                    <Fragment key={t.id}>
                      <TournamentListRow t={t} index={i} onClick={() => setSelectedTournament(t)} />
                      {i === Math.min(SPOTLIGHT_SLOT_AFTER, tournaments.length) - 1 && <HandSpotlight spotlight={spotlight} row />}
                      {i === Math.min(PROMO_SLOT_AFTER, tournaments.length) - 1 && <PromoListRow source="home_list" />}
                    </Fragment>
                  ))}
                  {hiddenTournaments.map((t, i) => (
                    <div key={`h${t.id}`} {...HIDDEN_PROPS}>
                      <TournamentListRow t={t} index={tournaments.length + i} onClick={() => {}} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* עימוד: נקודת טריגר לגלילה + כפתור גיבוי */}
            {hasMore && (
              <div ref={sentinelRef} className="text-center py-6">
                {loadingMore ? (
                  <span className="text-slate-400 text-sm">טוען עוד טורנירים...</span>
                ) : (
                  <button onClick={loadMore} className="text-sm font-semibold text-slate-300 bg-slate-800 border border-slate-700 rounded-xl px-5 py-2 hover:bg-slate-700">
                    הצג עוד טורנירים
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
