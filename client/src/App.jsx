import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './contexts/AuthContext';
import { useAuth } from './contexts/useAuth';
import { ThemeProvider } from './contexts/ThemeContext';
import { ScheduleProvider } from './contexts/ScheduleContext';
import './App.css';

import { useLocation } from 'react-router-dom';
import { getUserIdentity } from './utils/userIdentity';
import { getInterestExplorationState } from './services/interestExplorationState';
import { InlineLoading } from './components/Loading/Loading';

const LoginPage = lazy(() => import('./pages/LoginPage'));
// MyFCU 同步頁：打包版也要能用（2026-12-05）。頁面自己向後端確認模式，後端沒開這個功能時顯示不可用。
const ControlledHistoryMockPage = lazy(() => import('./pages/ControlledHistoryMockPage'));
const RegisterPage = lazy(() => import('./pages/RegisterPage'));
const CourseHistoryImportPage = lazy(() => import('./pages/CourseHistoryImportPage'));
const CourseHistoryPage = lazy(() => import('./pages/CourseHistoryPage'));
const HistoryOnboardingPage = lazy(() => import('./pages/HistoryOnboardingPage'));
const FirstSchedulePage = lazy(() => import('./pages/FirstSchedulePage'));
const SetupPage = lazy(() => import('./pages/SetupPage'));
const InterestExplorationPage = lazy(() => import('./pages/InterestExplorationPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const GraduationPage = lazy(() => import('./pages/GraduationPage'));
const PrivacyPage = lazy(() => import('./pages/PrivacyPage'));
const SearchPage = lazy(() => import('./pages/SearchPage'));
const ExplorePage = lazy(() => import('./pages/ExplorePage'));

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

  if (privacyLoading) return <div className="route-loading"><InlineLoading text="正在確認資料使用設定…" /></div>;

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
      <Route path="/history-import-mock" element={<ProtectedRoute><ControlledHistoryMockPage /></ProtectedRoute>} />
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
      <Route path="/onboarding/myfcu" element={<ProtectedRoute><ControlledHistoryMockPage onboarding /></ProtectedRoute>} />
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
            <Suspense fallback={<div className="route-loading"><InlineLoading text="正在載入頁面…" /></div>}>
              <AppRoutes />
            </Suspense>
          </ScheduleProvider>
        </AuthProvider>
      </ThemeProvider>
    </BrowserRouter>
  );
}

export default App;
