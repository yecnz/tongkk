import { PageHeader } from '../../components/PageHeader';
import type { TutorialKey } from '../../tutorialContent';
import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { Sidebar, pageTitle, pageRoutes, type PageRouteLabel, useSidebarOpen } from '../../common';
import { LearningNavigationContext } from './navigation';
import './LearningSession.css';

const guides: Partial<Record<PageRouteLabel, TutorialKey>> = {
  '학습 세션': 'learn', '학습 코스': 'study-paths', '암기 카드': 'flashcards', '오답 노트': 'review', '마이페이지': 'mypage',
};

export default function LearningLayout({ children, active = '학습 세션' }: { children: ReactNode; active?: PageRouteLabel }) {
  const navigate = useNavigate();
  const [sidebar, setSidebar] = useSidebarOpen();
  const [error, setError] = useState('');
  const beforeLeaveRef = useRef<(() => Promise<void>) | null>(null);
  const leaving = useRef(false);
  const go = useCallback(async (to: string) => {
    if (leaving.current) return;
    leaving.current = true; setError('');
    try {
      await beforeLeaveRef.current?.();
      navigate(to);
    } catch (e) {
      setError(e instanceof Error ? e.message : '답변 저장을 확인한 뒤 다시 이동해 주세요.');
    } finally { leaving.current = false; }
  }, [navigate]);
  const navigation = useMemo(() => ({ beforeLeaveRef, go }), [go]);
  return <LearningNavigationContext.Provider value={navigation}>
    <div className="learning-page">
      {sidebar && <Sidebar active={active} onNav={item => { void go(pageRoutes[item]); }} onClose={() => setSidebar(false)} />}
      <PageHeader label={pageTitle(active)} sidebar={sidebar} onOpenSidebar={() => setSidebar(!sidebar)}
        onHome={() => { void go('/'); }} tutorialKey={guides[active]} />
      <main className="app-container learning-main">
        {error && <div className="learning-notice learning-error" role="alert">{error}</div>}
        {children}
      </main>
    </div>
  </LearningNavigationContext.Provider>;
}
