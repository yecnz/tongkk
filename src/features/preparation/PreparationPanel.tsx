import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../common';
import { PageRangeField } from '../../components/PageRangeField';
import { fetchCourses } from '../../services/courses';
import { PreparationRequestRejectedError, queuePreparation, type Preparation, type PreparationKind } from '../../services/preparation';
import { workflowRequest } from '../../services/workflow';
import { invalidateSummariesCache } from '../../services/summaries';
import { invalidateQuizSetsCache } from '../../services/quizSets';
import { useAuth } from '../../AuthContext';
import { learningRequest, type Scopes } from '../../services/learningSessions';
import { formatLearningNumbers, learningPageNumbers, resolveLearningScope } from '../../utils/learningScope';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './UploadPreparation.css';
const labels: Record<PreparationKind, string> = { summary: '요약', quiz: '퀴즈', pack: '설명 학습' };
type PreparationOptionsProps = { value: PreparationKind[]; onChange: (value: PreparationKind[]) => void; disabled?: boolean };
function PreparationOptions({ value, onChange, disabled }: PreparationOptionsProps) {
  return <div className="workflow-options">{(Object.keys(labels) as PreparationKind[]).map(kind => <label key={kind}><input type="checkbox" disabled={disabled} checked={value.includes(kind)} onChange={e => onChange(e.target.checked ? [...value, kind] : value.filter(k => k !== kind))} />{labels[kind]}</label>)}</div>;
}
export function UploadPreparation(props: PreparationOptionsProps) {
  const [expanded, setExpanded] = useState(false);
  return <section className="upload-preparation" aria-label="함께 준비할 학습 자료">
    <div className="upload-preparation-heading">
      <h3>함께 준비할 학습 자료 <span className="workflow-muted">(선택)</span></h3>
      <button type="button" aria-label="학습 자료 자동 준비 안내" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
        </svg>
      </button>
    </div>
    {expanded && <div className="upload-preparation-details workflow-muted">
      <p>자료마다 선택한 초안(기본 요약 1개, 객관식 퀴즈 5문항, 설명 학습 최대 2개 개념)을 만들어요. 자료 상세에서 초안을 확인하고 저장해 주세요.</p>
      <p>원문이 12,000자를 넘으면 업로드 후 자료 상세에서 페이지 범위를 나눠 준비해 주세요.</p>
    </div>}
    <PreparationOptions {...props} />
    <p className="workflow-muted" aria-live="polite">{props.value.length
      ? <>새 자료마다 선택한 초안을 만들며 <strong>AI 사용량이 추가돼요.</strong></>
      : '업로드 전에 선택하면 새로 추가하는 자료의 초안을 함께 만들어요.'}</p>
  </section>;
}
export default function PreparationPanel({ course, materialId, onApplied }: { course: string; materialId: string; onApplied?: (kind: PreparationKind, id: string) => void }) {
  const { user } = useAuth();
  return user ? <PreparationContent key={`${user.id}:${course}:${materialId}`} owner={user.id} course={course} materialId={materialId} onApplied={onApplied} /> : null;
}
type PendingPreparation = { id: string; courseId?: string; kinds: PreparationKind[]; pages: string; regenerate: boolean };
function readPending(key: string): PendingPreparation | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value && typeof value.id === 'string' && typeof value.pages === 'string'
      && typeof value.regenerate === 'boolean' && Array.isArray(value.kinds) && value.kinds.length
      && (value.courseId === undefined || typeof value.courseId === 'string')
      && value.kinds.every((k: string) => Object.hasOwn(labels, k)) ? value : null;
  } catch { return null; }
}
function clearPending(key: string, id: string) {
  try { if (readPending(key)?.id === id) localStorage.removeItem(key); } catch { /* Optional browser storage. */ }
}
function PreparationContent({ owner, course, materialId, onApplied }: { owner: string; course: string; materialId: string; onApplied?: (kind: PreparationKind, id: string) => void }) {
  const storageKey = `tongkk:preparation:${JSON.stringify([owner, course, materialId])}`;
  const [initial] = useState(() => readPending(storageKey));
  const [open, setOpen] = useState(true); const [items, setItems] = useState<Preparation[]>([]);
  const [kinds, setKinds] = useState<PreparationKind[]>(initial?.kinds || ['summary']); const [pages, setPages] = useState(initial?.pages || '');
  const [regenerate, setRegenerate] = useState(initial?.regenerate || false); const [error, setError] = useState(''); const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0); const entry = useRef<PendingPreparation | null>(initial);
  const [scopes, setScopes] = useState<Scopes | null>(null);
  const [courseId, setCourseId] = useState('');
  const [scopeError, setScopeError] = useState('');
  const [listError, setListError] = useState('');
  const [storageError, setStorageError] = useState('');
  const lifetime = useRef(new AbortController());
  useEffect(() => { lifetime.current = new AbortController(); return () => lifetime.current.abort(); }, []);
  const locked = busy || Boolean(entry.current);
  const pageNumbers = scopes ? learningPageNumbers(scopes) : [];
  const selection = scopes ? resolveLearningScope(pages.trim().toLowerCase() === 'all' ? '' : pages, scopes) : null;
  const polling = items.some(r => r.artifacts.some(a => a.status === 'queued'));
  useEffect(() => {
    const controller = new AbortController();
    setScopeError('');
    void fetchCourses().then(async courses => {
      const id = courses.find(c => c.name === course)?.id;
      if (controller.signal.aborted) return;
      if (!id) throw new Error('과목을 찾을 수 없어요.');
      const value = await learningRequest<Scopes>(`/scopes?${new URLSearchParams({ course_id: id, material_id: materialId })}`, 'GET', undefined, controller.signal);
      if (!controller.signal.aborted) {
        setCourseId(id); setScopes(value);
        if (!entry.current && !learningPageNumbers(value).length) setPages('');
      }
    }).catch(e => { if (!controller.signal.aborted) setScopeError(e instanceof Error ? e.message : '자료 범위를 불러오지 못했어요.'); });
    return () => controller.abort();
  }, [course, materialId, retry]);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const id = (await fetchCourses()).find(c => c.name === course)?.id;
        if (controller.signal.aborted) return;
        if (!id) throw new Error('과목을 찾을 수 없습니다.');
        const value = await workflowRequest<{ requests: Preparation[] }>(`/preparation-requests?${new URLSearchParams({ course_id: id, material_id: materialId })}`, 'GET', undefined, controller.signal);
        if (!controller.signal.aborted) { setItems(value.requests); setListError(''); }
      } finally { loading = false; }
    }
    void load().catch(e => { if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : '준비 상태를 불러오지 못했어요.'); });
    const timer = polling ? setInterval(() => { void load().catch(e => { if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : '준비 상태를 불러오지 못했어요.'); }); }, 2500) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [open, course, materialId, retry, polling]);
  async function create() {
    if (busy) return;
    const recover = Boolean(entry.current);
    if (!entry.current && (!courseId || !selection?.scope)) return;
    entry.current ||= { id: crypto.randomUUID(), courseId, kinds: [...kinds], pages, regenerate };
    // Upgrade a pending record written before course IDs were retained.
    if (!entry.current.courseId && courseId) entry.current.courseId = courseId;
    const pending = entry.current; const controller = lifetime.current;
    try { localStorage.setItem(storageKey, JSON.stringify(pending)); setStorageError(''); }
    catch { setStorageError('이 브라우저에 요청을 임시 저장할 수 없어요. 화면을 닫기 전에 요청 결과를 확인해 주세요.'); }
    setBusy(true); setError('');
    try {
      const result = await queuePreparation(course, materialId, pending.kinds, pending.pages, pending.regenerate, pending.id, controller.signal,
        { ownerId: owner, courseId: pending.courseId, recover });
      if (controller.signal.aborted) return;
      clearPending(storageKey, pending.id);
      entry.current = null;
      setStorageError('');
      setItems(previous => [result, ...previous.filter(item => item.id !== result.id)]);
      setRetry(n => n + 1);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof PreparationRequestRejectedError) {
        entry.current = null; clearPending(storageKey, pending.id);
        if (!pageNumbers.length) setPages('');
      }
      setError(e instanceof Error ? e.message : '준비를 시작하지 못했어요.');
    } finally { if (!controller.signal.aborted) setBusy(false); }
  }
  async function action(id: string, name: string) {
    if (busy) return;
    const controller = lifetime.current;
    setBusy(true); setError('');
    try {
      const result = await workflowRequest<{ applied_id: string | null }>(`/preparation-requests/artifacts/${id}/actions`, 'POST', { action: name }, controller.signal);
      if (controller.signal.aborted) return;
      invalidateSummariesCache(course); invalidateQuizSetsCache(course);
      if (name === 'apply' && result.applied_id) { const artifact = items.flatMap(r => r.artifacts).find(a => a.id === id); if (artifact) onApplied?.(artifact.kind, result.applied_id); }
      setRetry(n => n + 1);
    } catch (e) { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '결과를 적용하지 못했어요.'); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  return <Card className="workflow-surface workflow-panel workflow-stack workflow-preparation"><button type="button" className="workflow-preparation-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>학습 자료 자동 준비 {open ? '접기' : '열기'}</button>
    {open && <><p className="workflow-muted">기본 요약 1개 · 객관식 퀴즈 5문항 · 설명 학습 최대 2개 개념. 선택한 종류의 초안을 만든 뒤 확인하고 저장해 주세요. 새 생성에는 AI 사용량이 추가됩니다.</p>
      <PreparationOptions value={kinds} disabled={locked} onChange={setKinds} />
      <PageRangeField value={pages} onChange={setPages} maxLength={1000} disabled={locked || !scopes || !pageNumbers.length}
        hint={pageNumbers.length ? `자료에 있는 페이지: ${formatLearningNumbers(pageNumbers)} · 비워 두면 전체 범위를 준비해요.` : scopes ? '페이지 정보가 없는 자료는 전체로 준비해요.' : scopeError ? '자료 범위를 먼저 확인해 주세요.' : '자료 범위를 확인하고 있어요.'}
        error={selection?.error && selection.error + (!pageNumbers.length ? ' 긴 텍스트는 필요한 부분을 별도 자료로 추가해 주세요.' : ' 페이지 범위를 나눠 준비할 수 있어요.')} />
      {scopes && <p className="workflow-muted">선택한 원문 {(selection?.chars || 0).toLocaleString()} / {scopes.max_chars.toLocaleString()}자</p>}
      <label className="workflow-check"><input type="checkbox" checked={regenerate} disabled={locked} onChange={e => setRegenerate(e.target.checked)} />같은 범위도 새로 생성 (기존 학습 기록은 보존)</label>
      <button type="button" className="workflow-button workflow-primary" disabled={busy || !kinds.length || (!entry.current && (!scopes || !courseId || Boolean(scopeError) || Boolean(selection?.error)))} onClick={() => { void create(); }}>{entry.current ? '이전 준비 요청 결과 확인' : '선택한 학습 자료 준비'}</button>
      {entry.current && !busy && <p className="workflow-muted">연결이 끊겨도 같은 요청으로 확인하므로 중복 생성하지 않아요.</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => setRetry(n => n + 1)}>상태 확인</button></p>}
      {listError && <p role="alert">{listError} <button type="button" onClick={() => setRetry(n => n + 1)}>준비 상태 다시 불러오기</button></p>}
      {scopeError && <p role="alert">{scopeError} <button type="button" onClick={() => setRetry(n => n + 1)}>자료 범위 다시 불러오기</button></p>}
      {storageError && <p role="alert">{storageError}</p>}
      {items.map(request => <section className="workflow-stack" key={request.id}><p className="workflow-meta">{request.pages ? `${request.pages}쪽` : '전체 범위'}{request.source_changed ? ' · 원문 변경' : ''}</p>
        {request.artifacts.map(artifact => <div className="workflow-subsection" key={artifact.id}><div className="workflow-card-heading"><h3>{labels[artifact.kind]}</h3><span className="workflow-badge" data-state={artifact.status}>{({ queued: '준비 중', ready: '초안 준비됨', failed: '준비 실패', applied: '저장됨', discarded: '폐기됨' })[artifact.status]}</span></div>
          {artifact.status === 'failed' && <p role="status">준비가 중단됐어요. 다시 시도하거나 범위를 줄여 새로 준비해 주세요.</p>}
          {request.source_changed && <p>원문이 바뀌어 이 초안은 저장할 수 없어요. 현재 자료로 다시 준비해 주세요.</p>}
          {artifact.status === 'ready' && <details className="workflow-details"><summary>초안 확인</summary>{artifact.preview.content && <ReactMarkdown remarkPlugins={[remarkGfm]}>{artifact.preview.content}</ReactMarkdown>}
            {artifact.preview.questions?.map((q, i) => {
              const answer = q.answer_index ?? q.answer;
              return <div key={i}><p>{q.question}</p><ol>{q.options.map((o, j) => <li key={j}>{o}</li>)}</ol>
                {answer !== undefined && <p>정답: {typeof answer === 'number' ? q.options[answer] : answer}</p>}<p>{q.explanation}</p></div>;
            })}
            {artifact.preview.concepts?.map((title, i) => <p key={i}>{title}</p>)}</details>}
          <div className="workflow-actions">
            {artifact.status === 'ready' && <button type="button" className="workflow-primary" disabled={busy || request.source_changed} onClick={() => { void action(artifact.id, 'apply'); }}>확인한 초안 저장</button>}
            {artifact.status === 'failed' && artifact.generation < 3 && <button type="button" disabled={busy || request.source_changed} onClick={() => { void action(artifact.id, 'retry'); }}>실패한 작업 다시 시도</button>}
            {!['applied', 'discarded'].includes(artifact.status) && <button type="button" disabled={busy} onClick={() => { void action(artifact.id, 'discard'); }}>취소·폐기</button>}
            {artifact.status === 'applied' && artifact.kind === 'pack' && <Link to={`/learn?${new URLSearchParams({ course, material: materialId, pages: request.pages, ...(request.prepared_pack_key ? { pack: request.prepared_pack_key } : {}) })}`}>설명 학습 시작 →</Link>}
            {artifact.status === 'applied' && artifact.kind !== 'pack' && artifact.applied_id && <button type="button" onClick={() => onApplied?.(artifact.kind, artifact.applied_id!)}>저장한 {labels[artifact.kind]} 보기 →</button>}
          </div>
        </div>)}
      </section>)}
    </>}
  </Card>;
}
