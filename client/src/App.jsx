import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import Navbar from './components/Layout/Navbar';
import Footer from './components/Layout/Footer';
import Home from './pages/Home';
import Login from './pages/Login';
import Register from './pages/Register';
import VerifyEmail from './pages/VerifyEmail';
import Dashboard from './pages/Dashboard';
import AdminPanel from './pages/AdminPanel';
import Privacy from './pages/Privacy';
import Terms from './pages/Terms';
import TodayShare from './pages/TodayShare';
import Accessibility from './pages/Accessibility';
import HandHistoryPage from './pages/HandHistoryPage';
import Rules from './pages/Rules';
import Podcasts from './pages/Podcasts';
import Communities from './pages/Communities';
import Lessons from './pages/Lessons';
import OnlinePoker from './pages/OnlinePoker';
import Quiz from './pages/Quiz';
import Community from './pages/Community';
import CommunityPost from './pages/CommunityPost';
import Notifications from './pages/Notifications';
import CookieConsent from './components/CookieConsent';
import InstallApp from './components/InstallApp';
import HolidayGreeting from './components/HolidayGreeting';
import QuizLaunchPopup from './components/QuizLaunchPopup';
import { ReturnAfterLogin } from './utils/returnTo';
import AccessibilityWidget from './components/AccessibilityWidget';
import IsraeliBackground from './components/IsraeliBackground';
import PageViewTracker from './components/PageViewTracker';

function ProtectedRoute({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return <div className="min-h-screen flex items-center justify-center text-slate-400">טוען...</div>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) return <Navigate to="/" replace />;
  return children;
}

function AppRoutes() {
  return (
    <div className="min-h-screen flex flex-col relative">
      <IsraeliBackground />
      <a href="#main-content" className="skip-link">דלג לתוכן הראשי</a>
      <Navbar />
      {/* בלי z-index: `relative z-10` יצר stacking context שכלא מודלים (z-50/60) מתחת לנאבבר (z-50).
          `relative` לבדו מספיק כדי להישאר מעל IsraeliBackground (fixed, zIndex:0) — הוא קודם ב-DOM. */}
      <main id="main-content" className="flex-1 relative">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/verify-email" element={<VerifyEmail />} />
          <Route path="/rules" element={<Rules />} />
          <Route path="/podcasts" element={<Podcasts />} />
          <Route path="/communities" element={<Communities />} />
          <Route path="/lessons" element={<Lessons />} />
          <Route path="/online" element={<OnlinePoker />} />
          <Route path="/quiz" element={<Quiz />} />
          <Route path="/community" element={<Community />} />
          <Route path="/community/:id" element={<CommunityPost />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/terms" element={<Terms />} />
          <Route path="/today" element={<TodayShare />} />
          <Route path="/accessibility" element={<Accessibility />} />
          <Route path="/dashboard" element={
            <ProtectedRoute roles={['venue_owner', 'admin']}>
              <Dashboard />
            </ProtectedRoute>
          } />
          <Route path="/admin" element={
            <ProtectedRoute roles={['admin']}>
              <AdminPanel />
            </ProtectedRoute>
          } />
          <Route path="/notifications" element={
            <ProtectedRoute>
              <Notifications />
            </ProtectedRoute>
          } />
          <Route path="/hands" element={
            <ProtectedRoute>
              <HandHistoryPage />
            </ProtectedRoute>
          } />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      <Footer />
      <CookieConsent />
      <InstallApp />
      <HolidayGreeting />
      <QuizLaunchPopup />
      <ReturnAfterLogin />
      <AccessibilityWidget />
      <PageViewTracker />
    </div>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}
