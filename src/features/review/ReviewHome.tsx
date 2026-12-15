import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { Card } from '../../common';
import LearningLayout from '../learningSession/LearningLayout';
import ReviewQueue from './ReviewQueue';
import LearningIssues from './LearningIssues';
import ReviewNotes from '../../pages/ReviewNotes';
import { reviewTab } from '../../services/learningTargets';

export default function ReviewHome() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = reviewTab(params.get('tab'));
  return <LearningLayout active="오답 노트"><div className="workflow-page-heading"><h1>복습 관리</h1><p className="workflow-muted">복습할 내용과 보완할 개념을 확인해 주세요.</p></div>
    <nav className="workflow-tabs" aria-label="복습 보기">
      {([['today', '오늘 복습'], ['issues', '학습 이슈'], ['wrong', '오답 문항']] as const).map(([id, label]) =>
        <button type="button" key={id} aria-pressed={tab === id} onClick={() => setParams({ tab: id })}>{label}</button>)}
    </nav>
    {!user ? <Card className="workflow-surface workflow-panel workflow-empty">
      <h2>로그인하고 복습을 시작하세요</h2>
      <p className="workflow-muted">학습 기록에 맞춰 복습할 내용을 모아 드려요.</p>
      <Link className="workflow-button workflow-primary" to="/auth">로그인</Link>
    </Card> : tab === 'issues' ? <LearningIssues key={user.id} /> : tab === 'wrong' ? <ReviewNotes key={user.id} /> : <ReviewQueue key={user.id} includeFlashcards />}
  </LearningLayout>;
}
