import LearningHistory from './LearningHistory';
import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Card } from '../../common';
import CustomSelect from '../../components/CustomSelect';
import { fetchCourses } from '../../services/courses';
import { removeLocalDraft } from '../../services/learningSessions';
import { useLearningSession } from './useLearningSession';
import { useLearningNavigation } from './navigation';
import RecallInput from './RecallInput';
import Markdown from './LearningMarkdown';
import LearningLink from './LearningLink';
import LearningProgress from './LearningProgress';
import LearningFeedback from './LearningFeedback';
import LearningHelp from './LearningHelp';
import LearningResults from './LearningResults';
import LearningExplanation from './LearningExplanation';
import './LearningFlow.css';

function readIntroduction(key: string) {
  try { return sessionStorage.getItem(key) === 'read'; } catch { return false; }
}

export default function LearningRunner({ id, userId, onCompletedChange, introContextRef, completionActions }: {
  id: string; userId: string; onCompletedChange?: (completed: boolean) => void;
  introContextRef?: RefObject<HTMLDivElement | null>;
  completionActions?: ReactNode;
}) {
  const { session, error, busy, pendingRetry, command, retryPending, refresh, accept } = useLearningSession(id, userId);
  const { beforeLeaveRef } = useLearningNavigation();
  const [selected, setSelected] = useState<number | null>(null);
  const [report, setReport] = useState(false);
  const [reportReason, setReportReason] = useState('question');
  const [reportText, setReportText] = useState('');
  const [readItems, setReadItems] = useState<Set<string>>(() => new Set());
  const [courseName, setCourseName] = useState('');
  const [draftError, setDraftError] = useState('');
  const [savingDraft, setSavingDraft] = useState(false);
  const draftCommand = useRef(false);
  const mounted = useRef(true);
  const flushDraft = useRef<(() => Promise<void>) | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const item = session?.current;
  const courseId = session?.course_id;
  const blocked = busy || pendingRetry || savingDraft;
  const introKey = `tongkk:learning-introduction:${userId}:${id}:${item?.id}`;
  const reading = Boolean(item?.introduction && item.phase === 'recall_answering' && !item.draft.trim() && !readItems.has(item.id) && !readIntroduction(introKey));
  const status = session?.status;
  // Assistance and evaluation updates stay in place; only a new activity moves focus.
  const focusStage = reading ? 'reading' : item?.phase.startsWith('check') ? 'check' : 'recall';

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    onCompletedChange?.(status === 'completed' && session?.completed_count === session?.concept_count);
  }, [status, session?.completed_count, session?.concept_count, onCompletedChange]);

  useEffect(() => { setSelected(null); setReport(false); setReportText(''); setReportReason('question'); }, [item?.id]);
  useEffect(() => {
    if (item && item.phase !== 'recall_answering') removeLocalDraft(userId, id, item.id);
  }, [item, id, userId]);
  useEffect(() => {
    if (!courseId) return;
    let active = true;
    fetchCourses().then(courses => { if (active) setCourseName(courses.find(c => c.id === courseId)?.name || ''); }).catch(() => undefined);
    return () => { active = false; };
  }, [courseId]);
  useEffect(() => {
    beforeLeaveRef.current = async () => {
      if (blocked) throw new Error('요청 결과를 확인한 뒤 이동해 주세요.');
      await flushDraft.current?.();
    };
    return () => { beforeLeaveRef.current = null; };
  }, [beforeLeaveRef, blocked]);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    const target = focusStage === 'reading' && introContextRef?.current ? introContextRef.current : heading.current;
    target?.scrollIntoView?.({ block: 'start', behavior: 'auto' });
  }, [item?.id, focusStage, status, introContextRef]);

  async function act(action: string, extra: Record<string, unknown> = {}) {
    if (draftCommand.current || blocked) return;
    draftCommand.current = true;
    setDraftError('');
    try {
      if (['pause', 'finish', 'unknown', 'skip'].includes(action)) {
        setSavingDraft(true);
        await flushDraft.current?.();
      }
      if (mounted.current) await command('actions', { action, ...extra });
    } catch (e) { if (mounted.current) setDraftError(e instanceof Error ? e.message : '진행을 저장하지 못했습니다.'); }
    finally { draftCommand.current = false; if (mounted.current) setSavingDraft(false); }
  }
  async function requestHelp(type: string) {
    if (!item || !session?.allowed_actions.includes('help') || draftCommand.current || blocked) return;
    draftCommand.current = true;
    setSavingDraft(true);
    setDraftError('');
    try {
      // Help also updates the item revision, so accept the saved draft before sending it.
      await flushDraft.current?.();
      if (mounted.current) await command('help', { item_id: item.id, help_type: type });
    } catch (e) { if (mounted.current) setDraftError(e instanceof Error ? e.message : '도움말을 불러오지 못했습니다.'); }
    finally { draftCommand.current = false; if (mounted.current) setSavingDraft(false); }
  }
  function startRecall() {
    try { sessionStorage.setItem(introKey, 'read'); } catch { /* This visit still remembers the choice in React state. */ }
    setReadItems(previous => new Set(previous).add(item!.id));
  }
  if (!session) return <Card className="learning-card learning-state"><h1 ref={heading} tabIndex={-1}>설명 학습</h1>
    <p role="status">{error || '학습 불러오는 중…'}</p>
    {error && <button type="button" onClick={() => { void refresh(); }}>다시 불러오기</button>}
    <LearningLink to="/learn" className="learning-button">학습 설정으로</LearningLink></Card>;
  const permits = (value: string) => session.allowed_actions.includes(value);
  const operation = session.operation;
  const ended = ['completed', 'abandoned'].includes(session.status);
  const stage = ended ? '결과' : session.status === 'paused' ? '일시 중단' : ['preparing', 'failed'].includes(session.status) ? '준비 중'
    : reading ? '먼저 읽기' : item?.phase.startsWith('check') ? '기초 확인' : item?.phase === 'recall_evaluating' ? '평가 중' : ['recall_feedback', 'repair'].includes(item?.phase || '') ? '설명 확인' : '직접 설명';
  const materialUrl = courseName ? `/summary?${new URLSearchParams({ course: courseName, material: session.material_id, view: 'material' })}` : '';
  const advanceLabel = item?.phase === 'check_feedback' ? (item.position + 1 < session.concept_count ? '다음 개념 →' : '결과 보기 →') : '확인 문제 풀기 →';
  const checking = Boolean(item?.phase.startsWith('check'));
  const checkResult = item?.phase === 'check_feedback' ? item.check_result : null;
  const hasHelp = Boolean(item && Object.values(item.help).some(Boolean));
  const help = item && (permits('help') || hasHelp || permits('self_check')) ? <LearningHelp key={item.id} item={item} blocked={blocked}
    canRequest={permits('help')} selfCheck={!checking && permits('self_check')}
    onHelp={type => { void requestHelp(type); }} onSelfCheck={value => { void act('self_check', { self_check: value }); }} /> : null;
  const submitted = item?.draft ? <section className="learning-submitted learning-answer-panel" aria-label="내가 작성한 설명">
    <h3>내가 작성한 설명</h3><Markdown text={item.draft} /></section> : null;
  const feedback = item?.feedback ? <section className="learning-feedback-panel" aria-label="내 설명 피드백">
    <h3>내 설명 피드백</h3><LearningFeedback feedback={item.feedback} /></section> : null;

  return <>
    <div className="learning-page-title"><p className="learning-eyebrow">설명 학습</p>
      <h1 ref={heading} tabIndex={-1}>{session.status === 'completed' ? '학습 결과' : session.status === 'abandoned' ? '학습 취소' : session.status === 'paused' ? '일시 중단' : ['preparing', 'failed'].includes(session.status) ? '학습 준비' : stage}</h1>
    </div>
    <LearningProgress session={session} stage={stage} reading={reading} />
    {session.source_changed && <div className="learning-notice">원문이 변경되었습니다. 시작 시점의 자료로 학습합니다.</div>}
    {draftError && <div className="learning-notice learning-error" role="alert">{draftError}</div>}
    {error && <div className="learning-notice learning-error" role="alert">{error}
      {pendingRetry && <p><button type="button" disabled={busy} onClick={() => { void retryPending().catch(() => undefined); }}>이전 요청 결과 다시 확인</button></p>}</div>}
    {session.status === 'paused' ? <Card className="learning-card learning-state"><span className="learning-state-symbol" aria-hidden="true">Ⅱ</span>
      <h2>학습을 잠시 멈췄어요</h2><p>저장한 단계부터 이어서 시작해 주세요.</p>
      <button type="button" className="resume" disabled={blocked} onClick={() => { void act('resume'); }}>이어서 학습 →</button></Card>
      : session.status === 'preparing' || session.status === 'failed' ? <Card className="learning-card learning-state" role="status">
        <span className={operation?.status === 'running' ? 'learning-loading-dot' : 'learning-state-symbol'} aria-hidden="true">{operation?.status === 'running' ? '' : '↻'}</span>
        <h2>{session.status === 'failed' || operation?.status === 'expired' ? '준비하지 못했어요. 다시 시도해 주세요.' : '개념 준비 중'}</h2>
        <p>최대 {session.concept_count}개 개념을 준비해요.</p>
        {operation?.retryable && <button type="button" className="primary" disabled={blocked} onClick={() => { void command(`operations/${operation.id}/retry`).catch(() => undefined); }}>준비 다시 시도</button>}
        {operation?.status === 'running' && <p className="learning-caption">준비되면 자동으로 시작해요.</p>}
      </Card> : !ended && item && <div className="learning-grid">
        <Card className="learning-card learning-activity" role="region" aria-labelledby="learning-concept-title">
          <p className="learning-eyebrow">개념 {item.position + 1} · {stage}</p><h2 id="learning-concept-title">{item.title}</h2>
          {reading ? <><Markdown text={item.introduction!} /><p className="learning-caption">설명을 덮고 직접 설명해 주세요.</p>
            <div className="learning-actions"><button type="button" className="primary" disabled={blocked} onClick={startRecall}>직접 설명하기 →</button></div></> : <>
            {!checking && <section className="learning-flow-question" aria-label="설명할 질문"><h3>설명할 질문</h3><Markdown text={item.question} /></section>}
            {item.phase === 'recall_answering' && <RecallInput key={item.id} session={session} userId={userId} busy={busy} disabled={pendingRetry || savingDraft} flushRef={flushDraft}
              help={help} onSave={accept} onSubmit={text => command('answers', { item_id: item.id, kind: 'recall', answer: text })} />}
            {item.phase !== 'recall_answering' && !checking && <div className={`learning-answer-comparison${feedback ? ' has-feedback' : ''}`}>{submitted}{feedback}</div>}
            {item.phase === 'recall_evaluating' && <div className="learning-notice" role="status">{item.evaluation_error ? '평가가 중단됐어요. 재평가하거나 직접 점검해 주세요.' : '설명 평가 중…'}</div>}
            {item.evaluation_error && item.phase !== 'recall_evaluating' && <p role="status">평가하지 못했어요. 답변은 저장됐고 오답으로 처리하지 않았어요.</p>}
            {item.self_check && <p className="learning-caption">자기 점검은 AI 평가와 별도로 기록됩니다.</p>}
            {item.phase === 'repair' && <div className="learning-notice">힌트나 모범 설명으로 보완한 뒤, 확인 문제로 이해한 내용을 점검해요.</div>}
            {operation?.retryable && operation.kind === 'evaluate' && <button type="button" disabled={blocked} onClick={() => { void command(`operations/${operation.id}/retry`).catch(() => undefined); }}>같은 답변 다시 평가</button>}
            {item.phase !== 'recall_answering' && !checking && help}
            {checking && (submitted || feedback) && <details className="learning-flow-record"><summary>내 설명과 피드백 다시 보기</summary>
              <section className="learning-flow-question" aria-label="설명할 질문"><h3>설명할 질문</h3><Markdown text={item.question} /></section>
              <div className={`learning-answer-comparison${feedback ? ' has-feedback' : ''}`}>{submitted}{feedback}</div>
            </details>}
            {checking && help && <details className="learning-flow-record learning-help-record"><summary>{hasHelp ? '힌트·모범 설명 다시 보기' : '힌트·모범 설명 보기'}</summary>{help}</details>}
            {item.check && <fieldset className="learning-check" disabled={blocked || item.phase !== 'check_answering'}><legend>확인 문제</legend><Markdown text={item.check.question} />
              {item.check.options.map((option, index) => <label className={`learning-option${checkResult?.answer_index === index ? ' is-correct' : checkResult?.selected === index ? ' is-incorrect' : ''}`} key={index}>
                <input type="radio" name="check" value={index} checked={(checkResult?.selected ?? selected) === index} onChange={() => setSelected(index)} />
                <span className="learning-option-text">{option}</span>
                {checkResult?.answer_index === index && <span className="learning-badge">정답</span>}
                {checkResult && !checkResult.correct && checkResult.selected === index && <span className="learning-badge is-pink">내 선택</span>}
              </label>)}
            </fieldset>}
            {item.phase === 'check_answering' && <div className="learning-actions"><button type="button" className="primary" disabled={blocked || selected === null}
              onClick={() => { void command('answers', { item_id: item.id, kind: 'check', answer: selected }).catch(() => undefined); }}>답안 제출</button></div>}
            {checkResult && <section className={`learning-notice learning-check-feedback${checkResult.correct ? ' learning-positive' : ''}`} aria-label="확인 문제 정답과 해설">
              <h3>확인 문제 정답·해설</h3><strong>{checkResult.correct ? '정답이에요.' : '다시 확인해요.'}</strong>
              <LearningExplanation text={checkResult.explanation} /></section>}
            {(permits('advance') || permits('unknown') || permits('skip')) && <div className="learning-actions learning-activity-actions">
              {permits('advance') && <button type="button" className="primary" disabled={blocked} onClick={() => { void act('advance'); }}>{advanceLabel}</button>}
              {permits('unknown') && <button type="button" disabled={blocked} onClick={() => { void act('unknown'); }}>모르겠어요 · 보완하기</button>}
              {permits('skip') && <button type="button" className="learning-text-button" disabled={blocked} onClick={() => { void act('skip'); }}>{item.phase === 'check_answering' ? '확인 문제 건너뛰기' : '이 개념 건너뛰기'}</button>}
            </div>}
          </>}
        </Card>
        <aside className="learning-aside" aria-label="이번 학습과 자료">
          <Card className="learning-card learning-context" role="region" aria-label="이번 학습">
            <div className="learning-section-heading"><h2>이번 학습</h2><span className="learning-caption">개념 {item.position + 1} / {session.concept_count}</span></div>
            <p className="learning-context-title">{item.title}</p><span className="learning-badge">{stage}</span>
            {session.material_name !== item.title && <p className="learning-context-material"><span>자료</span>{session.material_name}</p>}
            {materialUrl && <LearningLink to={materialUrl} className="learning-button learning-context-link">선택한 자료 보기 ↗</LearningLink>}
          </Card>
        </aside>
      </div>}
    {ended && <><LearningResults results={session.result} actions={completionActions}
      nextRange={courseName ? `/learn?${new URLSearchParams({ course: courseName, material: session.material_id })}` : '/learn'} /><LearningHistory sessionId={id} /></>}
    {!ended && <details className="learning-session-menu"><summary>학습 관리</summary><div className="learning-row">
      {permits('pause') && <button type="button" disabled={blocked} onClick={() => { void act('pause'); }}>저장하고 잠시 중단</button>}
      {permits('finish') && <button type="button" disabled={blocked} onClick={() => { void act('finish'); }}>여기까지 학습 마치기</button>}
      {item && <button type="button" disabled={blocked || session.status !== 'active' || item.reported} onClick={() => setReport(value => !value)}>{item.reported ? '확인 필요로 표시됨' : '문항·피드백 오류 알리기'}</button>}
      {permits('abandon') && <button type="button" disabled={blocked} onClick={() => { if (window.confirm('이번 학습을 취소할까요? 제출한 기록은 취소 상태로 보관합니다.')) void act('abandon'); }}>학습 취소</button>}
      <LearningLink to="/learn" className="learning-button">학습 설정으로</LearningLink>
    </div></details>}
    {report && item && !ended && <Card className="learning-card"><h2>오류 알리기</h2>
      <label className="learning-field">오류 유형<CustomSelect aria-label="오류 유형" disabled={blocked} value={reportReason} onChange={setReportReason}
        options={[{ value: 'question', label: '질문' }, { value: 'answer', label: '정답' }, { value: 'feedback', label: '피드백' }, { value: 'source', label: '원문 근거' }]} /></label>
      <p><textarea aria-label="오류 설명 (선택)" maxLength={1000} value={reportText} onChange={e => setReportText(e.target.value)} /></p>
      <button type="button" className="primary" disabled={blocked} onClick={() => { void command(`items/${item.id}/report`, { reason: reportReason, description: reportText }).then(() => setReport(false)).catch(() => undefined); }}>기록하기</button>
    </Card>}
  </>;
}
