import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { StudyChoices } from "./components/studyChoices";
import { useStudyScroll } from "./components/useStudyScroll";
import { AuthProvider, useAuth } from "./AuthContext";
import { AuthGateProvider } from "./AuthGateContext";
import { CourseProvider } from "./CourseContext";
import { ToastProvider } from "./ToastContext";
import { TutorialProvider } from "./TutorialContext";
import { SampleDemoProvider } from "./SampleDemoContext";
import Dashboard from "./pages/Dashboard";
import Calendar from "./pages/Calendar";
import Summary from "./pages/Summary";
import Quiz from "./pages/Quiz";
import ReviewHome from "./features/review/ReviewHome";
import Stats from "./pages/Stats";
import MyPage from "./pages/MyPage";
import Auth from "./pages/Auth";
import Legal from "./pages/Legal";
import LearningSession from "./pages/LearningSession";
import ConnectedLearning from './features/learningHistory/ConnectedLearning';
import Mini from "./pages/Mini";
import MiniTutor from "./pages/MiniTutor";
import MenubarLayout from "./components/MenubarLayout";
import SourceCallback from './features/integrations/SourceCallback';
import CalendarCallback from "./features/integrations/CalendarCallback";
import LearningContextProvider from "./features/learningMate/LearningContextProvider";
import LearningMateHost from "./features/learningMate/LearningMateHost";
import ExplanationRevision from "./features/review/ExplanationRevision";
import ReviewPractice from "./features/learningSession/ReviewPractice";
import { loadUserProfile } from "./services/profile";
import { applyTheme } from "./services/theme";
import UpdatePrompt from "./UpdatePrompt";
import { RESET_PASSWORD_PATH } from "./services/authFlow";
import AuthCallbackBoundary from "./components/AuthCallbackBoundary";

const MenubarSettings = lazy(() => import("./pages/MenubarSettings"));
const Flashcards = lazy(() => import('./features/flashcards/Flashcards'));
const StudyPaths = lazy(() => import('./features/studyPath/StudyPaths'));
const SourcePage = lazy(() => import('./features/sources/SourcePage'));
const Teachers = lazy(() => import('./features/teachers/Teachers'));

function ThemeSync() {
  const { user, loading } = useAuth();

  useEffect(() => {
    // 인증 확인이 끝나기 전에는 테마를 건드리지 않는다 — user가 아직 null이라
    // applyTheme(false)가 실행되면 index.html이 선적용한 다크 테마(캐시)를 매번 덮어쓴다.
    if (loading) return;
    if (!user) {
      applyTheme(false);
      return;
    }

    let ignore = false;
    loadUserProfile()
      .then(profile => {
        if (!ignore) applyTheme(profile.darkMode);
      })
      .catch(() => {
        if (!ignore) applyTheme(false);
      });

    return () => {
      ignore = true;
    };
  }, [user, loading]);

  return null;
}

function StudyHistory({ children }: { children: ReactNode }) {
  const [entries] = useState(() => new Map<string, unknown>());
  return <StudyChoices.Provider value={entries}>{children}</StudyChoices.Provider>;
}

function AppShell() {
  const { user, loading } = useAuth();
  useStudyScroll(user?.id || 'guest');

  if (loading) {
    return (
      <div style={{ minHeight: "100vh", display: "grid", placeItems: "center", color: "var(--color-muted)" }}>
        불러오는 중...
      </div>
    );
  }

  return (
    <CourseProvider>
      <LearningContextProvider key={user?.id || 'guest'}>
      <StudyHistory>
      <Routes>
        <Route path="/" element={<Dashboard />} />
        <Route path="/calendar" element={<Calendar />} />
        <Route path="/summary" element={<Summary />} />
        <Route path="/quiz" element={<Quiz />} />
        <Route path="/learn" element={<LearningSession />} />
        <Route path="/learn/connected/:conceptId" element={<ConnectedLearning />} />
        <Route path="/flashcards" element={<Suspense fallback={<p role="status">불러오는 중…</p>}><Flashcards /></Suspense>} />
        <Route path="/study-paths" element={<Suspense fallback={<p role="status">불러오는 중…</p>}><StudyPaths /></Suspense>} />
        <Route path="/source" element={<Suspense fallback={<p role="status">불러오는 중…</p>}><SourcePage /></Suspense>} />
        <Route path="/learn/review/:cardId" element={<ReviewPractice />} />
        <Route path="/learn/:sessionId/revisions/:revisionId" element={<ExplanationRevision />} />
        <Route path="/learn/:sessionId" element={<LearningSession />} />
        <Route path="/review" element={<ReviewHome />} />
        <Route path="/stats" element={<Stats />} />
        <Route path="/integrations/:provider/callback" element={<SourceCallback />} />
        <Route path="/integrations/google-calendar/callback" element={<CalendarCallback />} />
        <Route path="/mypage" element={<MyPage />} />
        <Route path="*" element={<Navigate to="/" />} />
      </Routes>
      </StudyHistory>
      <LearningMateHost />
      </LearningContextProvider>
    </CourseProvider>
  );
}

function App() {
  return (
    <ToastProvider>
      <AuthProvider>
        <ThemeSync />
        <BrowserRouter>
          <AuthGateProvider>
            <SampleDemoProvider>
              <TutorialProvider>
                <AuthCallbackBoundary>
                  <Routes>
                    <Route path="/auth" element={<Auth />} />
                    <Route path={RESET_PASSWORD_PATH} element={<Auth />} />
                    <Route path="/mini" element={<MenubarLayout />}>
                      <Route index element={<Mini />} />
                      <Route path="tutor" element={<MiniTutor />} />
                      <Route path="settings" element={<Suspense fallback={null}><MenubarSettings /></Suspense>} />
                    </Route>
                    <Route path="/privacy" element={<Legal kind="privacy" />} />
                    <Route path="/terms" element={<Legal kind="terms" />} />
                    <Route path="/teachers" element={<Suspense fallback={<p role="status">불러오는 중…</p>}><Teachers /></Suspense>} />
                    <Route path="/*" element={<AppShell />} />
                  </Routes>
                </AuthCallbackBoundary>
              </TutorialProvider>
            </SampleDemoProvider>
          </AuthGateProvider>
        </BrowserRouter>
      </AuthProvider>
      <UpdatePrompt />
    </ToastProvider>
  );
}

export default App;
