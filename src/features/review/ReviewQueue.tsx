import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../common';
import { useStudyChoice } from '../../components/studyChoices';
import { useAuth } from '../../AuthContext';
import { reviewRequest, type ReviewCard } from '../../services/reviews';
import { workflowRequest, WorkflowError } from '../../services/workflow';
import { loadFlashcards, type Flashcard } from '../../services/flashcards';
import Markdown from '../learningSession/LearningMarkdown';
import { reviewTasks, reviewTaskUrl } from './reviewTasks';
import { loadAllQuizAttemptsFromServer } from '../../services/quizAttempts';
import { buildWrongEntries, dueWrongEntries } from './wrongEntries';

const PAGE_SIZE = 10;

function Row({ card, primary, refresh }: { card: ReviewCard; primary: boolean; refresh: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const pending = useRef<{ action: string; revision: number; command_key: string; days: number } | null>(null);
  async function action(name: string) {
    if (busy) return;
    pending.current ||= { action: name, revision: card.revision || 0, command_key: crypto.randomUUID(), days: 1 };
    setBusy(true); setError('');
    try { await workflowRequest(`/learning-workflow/reviews/${card.id}/actions`, 'POST', pending.current); pending.current = null; refresh(); }
    catch (e) { if (e instanceof WorkflowError && e.status < 500) pending.current = null; setError(e instanceof Error ? e.message : '변경하지 못했어요.'); }
    finally { setBusy(false); }
  }
  return <article className="workflow-item">
    <div className="workflow-card-heading">
      <span className="workflow-badge" data-state={card.paused ? 'closed' : 'connected'}>{card.paused ? '설명 복습 · 일시 정지' : '설명 복습'}</span>
      <time className="workflow-meta" dateTime={card.due_at}>{new Date(card.due_at).toLocaleString('ko-KR')}</time>
    </div>
    <h3>{card.title}</h3>
    {card.source_changed && <p className="workflow-muted">원문이 변경되었습니다. 다시 학습해 주세요.</p>}
    <div className="workflow-actions">
      {!card.source_changed && !card.paused && <Link className={primary ? 'workflow-button workflow-primary' : 'workflow-button'} to={reviewTaskUrl({ kind: 'explanation', card })}>설명하며 복습하기</Link>}
      {[[card.paused ? 'resume' : 'pause', card.paused ? '재개' : '일시 정지'], ['postpone', '1일 미루기']].map(([name, label]) =>
      <button type="button" key={name} disabled={busy || Boolean(pending.current && pending.current.action !== name)} onClick={() => { void action(name); }}>{pending.current?.action === name ? '이전 변경 확인' : label}</button>)}</div>
    {error && <p role="alert">{error} <button type="button" onClick={refresh}>새로 불러오기</button></p>}
  </article>;
}
export default function ReviewQueue({ day, includeFlashcards = false }: { day?: string; includeFlashcards?: boolean }) {
  const { user } = useAuth();
  const userId = user?.id;
  const [cards, setCards] = useState<ReviewCard[]>([]); const [error, setError] = useState('');
  const [loading, setLoading] = useState(true); const [retry, setRetry] = useState(0);
  const [all, setAll] = useStudyChoice('review-show-all', false);
  const [visible, setVisible] = useStudyChoice('review-visible', PAGE_SIZE);
  const [flashcards, setFlashcards] = useState<Flashcard[]>([]); const [flashcardError, setFlashcardError] = useState('');
  const [checks, setChecks] = useState<{ count: number; failed: boolean } | null>(null);
  const includeChecks = includeFlashcards && !day;
  useEffect(() => {
    if (!userId || !includeChecks) return;
    let active = true;
    setChecks(null);
    void loadAllQuizAttemptsFromServer({ includeAnswers: true }).then(attempts => {
      if (active) setChecks({ count: dueWrongEntries(buildWrongEntries(attempts)).length, failed: false });
    }).catch(() => { if (active) setChecks({ count: 0, failed: true }); });
    return () => { active = false; };
  }, [userId, retry, includeChecks]);
  useEffect(() => {
    if (!userId) return;
    let active = true; setLoading(true); setError(''); setFlashcardError('');
    const request = day ? workflowRequest<{ cards: ReviewCard[] }>(`/learning-workflow/reviews/${day}`) : reviewRequest<{ cards: ReviewCard[] }>(`?due_only=${!all}&limit=100`);
    Promise.allSettled([request, includeFlashcards ? loadFlashcards() : Promise.resolve([])]).then(([reviews, memorization]) => {
      if (!active) return;
      setCards(reviews.status === 'fulfilled' ? reviews.value.cards : []);
      setError(reviews.status === 'rejected' ? reviews.reason instanceof Error ? reviews.reason.message : '설명 복습을 불러오지 못했어요.' : '');
      setFlashcards(memorization.status === 'fulfilled' ? memorization.value : []);
      setFlashcardError(memorization.status === 'rejected' ? '암기 카드를 불러오지 못했어요.' : '');
      setLoading(false);
    });
    return () => { active = false; };
  }, [userId, day, all, retry, includeFlashcards]);
  if (!user) return null;
  const tasks = reviewTasks(cards, flashcards);
  const first = tasks.find(task => task.kind === 'flashcard' || (!task.card.paused && !task.card.source_changed));
  const empty = !loading && !tasks.length && !error && !flashcardError && (!includeChecks || (checks && !checks.count && !checks.failed));
  const manageCards = <Link className="workflow-button" to="/flashcards?from=today">암기 카드 관리</Link>;
  return <Card className="workflow-surface workflow-stack workflow-panel" role="region" aria-label={day ? '선택한 날의 복습' : '복습 목록'}>
    <div className="workflow-card-heading">
      <h2>{day ? '이 날의 복습' : '오늘 복습'}</h2>
      {includeFlashcards && !loading && !error && !flashcardError && tasks.length > 0 &&
        <span className="workflow-meta">설명 복습 {cards.length}개 · 암기 카드 {tasks.length - cards.length}개</span>}
    </div>
    {!day && <label className="workflow-check"><input type="checkbox" checked={all} onChange={e => { setAll(e.target.checked); setVisible(PAGE_SIZE); }} />예정·일시 정지된 설명 복습도 보기</label>}
    {(error || flashcardError) && <p role="alert">{[error, flashcardError].filter(Boolean).join(' ')} <button type="button" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button></p>}
    {includeChecks && checks?.failed && <p role="alert">오답 복습을 불러오지 못했어요. <button type="button" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button></p>}
    {loading ? <p role="status" className="workflow-muted">복습을 불러오는 중…</p> : tasks.slice(0, visible).map(task => task.kind === 'explanation'
      ? <Row key={`review:${task.card.id}:${task.card.revision}`} card={task.card} primary={first === task} refresh={() => setRetry(n => n + 1)} />
      : <article key={`flashcard:${task.card.id}`} className="workflow-item">
          <div className="workflow-card-heading">
            <span className="workflow-badge">암기 카드</span>
            <time className="workflow-meta" dateTime={task.card.due_at}>{new Date(task.card.due_at).toLocaleString('ko-KR')}</time>
          </div>
          <Markdown text={task.card.front} />
          <Link className={first === task ? 'workflow-button workflow-primary' : 'workflow-button'} to={reviewTaskUrl(task)}>카드로 복습하기</Link>
        </article>)}
    {!loading && visible < tasks.length && <button type="button" className="workflow-button" onClick={() => setVisible(n => n + PAGE_SIZE)}>
      복습 {Math.min(PAGE_SIZE, tasks.length - visible)}개 더 보기
    </button>}
    {includeChecks && checks && checks.count > 0 && <article className="workflow-item">
      <span className="workflow-badge">퀴즈 복습</span>
      <h3>해결한 오답 {checks.count}문항</h3>
      <Link className={first ? 'workflow-button' : 'workflow-button workflow-primary'} to="/review?tab=wrong&status=due">오답 다시 확인하기</Link>
    </article>}
    {empty && (day ? <p className="workflow-muted">이 날 예정된 설명 복습이 없습니다.</p> :
      <div className="workflow-empty">
        <h3>지금 복습할 내용이 없어요</h3>
        <p className="workflow-muted">{flashcards.length ? '다음 복습 시간이 되면 암기 카드가 여기에 표시돼요.' : '설명 학습을 하거나 암기 카드를 만들면 복습할 내용이 여기에 모여요.'}</p>
        <div className="workflow-actions">
          <Link className="workflow-button workflow-primary" to="/learn">학습 시작하기</Link>
          {includeFlashcards && manageCards}
        </div>
      </div>)}
    {includeFlashcards && !loading && !empty && manageCards}
  </Card>;
}
