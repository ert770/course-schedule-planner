import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { useAuth } from './contexts/useAuth';
import { ThemeProvider } from './contexts/ThemeContext';
import { ScheduleProvider } from './contexts/ScheduleContext';
import LoginPage from './pages/LoginPage';
import ControlledHistoryMockPage from './pages/ControlledHistoryMockPage';
import RegisterPage from './pages/RegisterPage';
import CourseHistoryImportPage from './pages/CourseHistoryImportPage';
import CourseHistoryPage from './pages/CourseHistoryPage';
import HistoryOnboardingPage from './pages/HistoryOnboardingPage';
import FirstSchedulePage from './pages/FirstSchedulePage';
import SetupPage from './pages/SetupPage';
import InterestExplorationPage from './pages/InterestExplorationPage';
import DashboardPage from './pages/DashboardPage';
import GraduationPage from './pages/GraduationPage';
import PrivacyPage from './pages/PrivacyPage';
import SearchPage from './pages/SearchPage';
import ExplorePage from './pages/ExplorePage';
import './App.css';

import { useLocation } from 'react-router-dom';
import { getUserIdentity } from './utils/userIdentity';
import { getInterestExplorationState } from './services/interestExplorationState';

// 首次設定的頁面：保存偏好 → 2選1 探索 → 首次排課（2026-11-28 把探索放回流程）。
const ONBOARDING_PATHS = ['/privacy', '/onboarding', '/setup', '/onboarding/myfcu', '/interest-exploration', '/onboarding/schedule'];
function onboardingTarget(user) {
  if (user?.initialSetupStage !== 'schedule') return '/onboarding';
  // 探索做到一半重新登入：接回探索；做完或略過才進首次排課。
  return getInterestExplorationState(getUserIdentity(user)).status === 'in_progress'
    ? '/interest-exploration' : '/onboarding/schedule';
}

function ProtectedRoute({ children }) {
  const { user, isLoggedIn, isSetupDone, privacyStatus, privacyLoading } = useAuth();
  const location = useLocation();

  if (!isLoggedIn) return <Navigate to="/login" replace />;

  if (privacyLoading) return <div className="route-loading">正在確認資料使用設定…</div>;

  if (privacyStatus?.requiresAction && location.pathname !== '/privacy') {
    return <Navigate to="/privacy" replace />;
  }

  if (!isSetupDone() && !ONBOARDING_PATHS.includes(location.pathname)) {
    return <Navigate to={onboardingTarget(user)} replace />;
  }

  return children;
}

function AppRoutes() {
  const { isLoggedIn, privacyStatus } = useAuth();

  return (
    <Routes>
      {import.meta.env.DEV && <Route path="/history-import-mock" element={<ProtectedRoute><ControlledHistoryMockPage /></ProtectedRoute>} />}
      <Route path="/history-import" element={<ProtectedRoute><CourseHistoryImportPage /></ProtectedRoute>} />
      <Route path="/course-history" element={<ProtectedRoute><CourseHistoryPage /></ProtectedRoute>} />
      <Route path="/register" element={isLoggedIn ? <Navigate to="/" replace /> : <RegisterPage />} />
      <Route
        path="/login"
        element={
          isLoggedIn ? (
            <Navigate to={privacyStatus?.requiresAction ? '/privacy' : '/'} replace />
          ) : (
            <LoginPage />
          )
        }
      />
      <Route
        path="/privacy"
        element={
          <ProtectedRoute>
            <PrivacyPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/onboarding"
        element={
          <ProtectedRoute>
            <HistoryOnboardingPage />
          </ProtectedRoute>
        }
      />
      {import.meta.env.DEV && (
        <Route path="/onboarding/myfcu" element={<ProtectedRoute><ControlledHistoryMockPage onboarding /></ProtectedRoute>} />
      )}
      <Route path="/onboarding/schedule" element={<ProtectedRoute><FirstSchedulePage /></ProtectedRoute>} />
      <Route
        path="/setup"
        element={
          <ProtectedRoute>
            <SetupPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/interest-exploration"
        element={
          <ProtectedRoute>
            <InterestExplorationPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/"
        element={
          <ProtectedRoute>
            <DashboardPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/search"
        element={
          <ProtectedRoute>
            <SearchPage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/explore"
        element={
          <ProtectedRoute>
            <ExplorePage />
          </ProtectedRoute>
        }
      />
      <Route
        path="/graduation"
        element={
          <ProtectedRoute>
            <GraduationPage />
          </ProtectedRoute>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

function App() {
  return (
    <BrowserRouter>
      <ThemeProvider>
        <AuthProvider>
          <ScheduleProvider>
            <AppRoutes />
          </ScheduleProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
