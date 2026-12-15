import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { Card } from '../../common';
import { listLearningSessions, type SessionSummary } from '../../services/learningSessions';
import { learningTargetUrl } from '../../services/learningTargets';
import type { ResumePoint } from '../../services/dashboardState';
import ResumeDismissButton from '../../components/ResumeDismissButton';
import { useResumeDismissals } from '../../services/useResumeDismissals';

export default function LearningBriefing({ resumePoint }: { resumePoint?: ResumePoint | null }) {
  const { user } = useAuth();
  const [sessionList, setSessionList] = useState<{ ownerId: string; sessions: SessionSummary[] }>({ ownerId: '', sessions: [] });
  const sessions = sessionList.ownerId === user?.id ? sessionList.sessions : [];
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [dismissError, setDismissError] = useState('');
  const { isDismissed, dismiss } = useResumeDismissals(user?.id);
  const resumeKey = `resume:${resumePoint?.at}`;
  const visibleResume = resumePoint && !isDismissed(resumeKey) ? resumePoint : null;
  const visibleSessions = sessions.filter(session => !isDismissed(`session:${session.id}`));
  const dismissItem = (key: string) => {
    try { dismiss(key); setDismissError(''); }
    catch { setDismissError('목록에서 삭제하지 못했어요. 브라우저 저장 공간을 확인한 뒤 다시 시도해 주세요.'); }
  };
  useEffect(() => {
    if (!user) return;
    let active = true;
    setLoading(true);
    setError(false);
    listLearningSessions().then(result => {
      if (!active) return;
      setSessionList({ ownerId: user.id, sessions: result.sessions.filter(session => !['completed', 'abandoned'].includes(session.status)) });
      setLoading(false);
    }).catch(() => {
      if (!active) return;
      setError(true);
      setLoading(false);
    });
    return () => { active = false; };
  }, [user, retry]);
  if (!user) return null;
  return <Card className="workflow-surface workflow-panel workflow-briefing" role="region" aria-labelledby="resume-heading">
    <div className="workflow-heading"><h2 id="resume-heading">이어서 학습하기</h2><Link to="/learn" className="workflow-button">학습 시작하기</Link></div>
    {(visibleResume || visibleSessions.length > 0) && <ul className="workflow-briefing-list">
      {visibleResume && <li className="workflow-briefing-item"><Link className="workflow-briefing-link" to={visibleResume.route} state={visibleResume.state}><span><strong>{visibleResume.title}</strong><small>{visibleResume.course} · {visibleResume.activity}</small></span><span className="workflow-row-action">이어서 하기 →</span></Link>
        <ResumeDismissButton title={visibleResume.title} onDismiss={() => dismissItem(resumeKey)} /></li>}
      {visibleSessions.slice(0, 1).map(session => <li key={session.id} className="workflow-briefing-item"><Link className="workflow-briefing-link" to={learningTargetUrl({ kind: 'session', id: session.id })}><span><strong>{session.material_name}</strong><small>진행 중인 설명 학습</small></span><span className="workflow-row-action">이어서 하기 →</span></Link>
        <ResumeDismissButton title={session.material_name} onDismiss={() => dismissItem(`session:${session.id}`)} /></li>)}
    </ul>}
    {loading && <p role="status">학습을 확인하는 중…</p>}
    {!loading && !visibleResume && !visibleSessions.length && !error && <p>이어갈 학습이 없습니다. 새 학습을 시작해 주세요.</p>}
    {dismissError && <p role="alert">{dismissError}</p>}
    {error && <p role="alert">진행 중 학습을 불러오지 못했어요. <button type="button" onClick={() => setRetry(n => n + 1)}>학습 다시 불러오기</button></p>}
  </Card>;
}
