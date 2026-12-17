import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Card } from '../../common';
import { PageRangeField } from '../../components/PageRangeField';
import SuggestedRanges from '../../components/SuggestedRanges';
import { fetchCourses } from '../../services/courses';
import { PreparationRequestRejectedError, queuePreparation, rangePreferenceKey, readRangePreference, type Preparation, type PreparationKind } from '../../services/preparation';
import { workflowRequest } from '../../services/workflow';
import { invalidateSummariesCache } from '../../services/summaries';
import { invalidateQuizSetsCache } from '../../services/quizSets';
import { useAuth } from '../../AuthContext';
import { learningRequest, type Scopes } from '../../services/learningSessions';
import { formatLearningNumbers, learningPageNumbers, resolveLearningScope, suggestLearningRanges } from '../../utils/learningScope';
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
      <p>긴 자료는 자료 상세에서 추천 범위를 선택해 준비할 수 있어요.</p>
    </div>}
    <PreparationOptions {...props} />
  </section>;
}
export default function PreparationPanel({ course, materialId, onApplied }: { course: string; materialId: string; onApplied?: (kind: PreparationKind, id: string) => void }) {
  const { user } = useAuth();
  return user ? <PreparationContent key={`${user.id}:${course}:${materialId}`} owner={user.id} course={course} materialId={materialId} onApplied={onApplied} /> : null;
}
type PendingPreparation = { id: string; courseId?: string; kinds: PreparationKind[]; pages: string; regenerate: boolean; unitIds?: string[]; sourceHash?: string };

type RequestRange = Pick<Preparation, 'pages' | 'unit_numbers'>;
type OlderRecord = RequestRange & {
  id: string;
  created_at: string;
  artifacts: Pick<Preparation['artifacts'][number], 'kind'>[];
};

function requestRange(request: RequestRange) {
  if (request.unit_numbers?.length) return '구간 ' + formatLearningNumbers(request.unit_numbers, Infinity);
  return request.pages;
}

function rangeLabel(request: RequestRange) {
  if (request.unit_numbers?.length) return requestRange(request);
  if (!request.pages) return '전체 범위';
  const numbers = request.pages.split(',').map(Number);
  return (numbers.every(Number.isSafeInteger) ? formatLearningNumbers(numbers, Infinity) : request.pages) + '쪽';
}

function OlderPreparations({ courseId, materialId, onPick }: {
  courseId: string; materialId: string; onPick: (id: string) => void;
}) {
  const [offset, setOffset] = useState<number | null>(null);
  const [page, setPage] = useState<{ requests: OlderRecord[]; has_more: boolean } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    if (offset === null) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ course_id: courseId, material_id: materialId, offset: String(offset) });
    void workflowRequest<{ requests: OlderRecord[]; has_more: boolean }>(`/preparation-requests/history?${query}`, 'GET', undefined, controller.signal)
      .then(result => { if (!controller.signal.aborted) setPage(result); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [courseId, materialId, offset]);
  const move = (value: number | null) => { setError(false); setPage(null); setOffset(value); };
  return <div className="workflow-stack">
    <button type="button" aria-expanded={offset !== null} onClick={() => move(offset === null ? 10 : null)}>
      {offset === null ? '이전 준비 기록 보기' : '이전 준비 기록 접기'}
    </button>
    {offset !== null && (error ? <p role="alert">이전 기록을 불러오지 못했어요. 접었다가 다시 열어 주세요.</p>
      : !page ? <p role="status">이전 기록을 불러오는 중…</p> : <>
        {!page.requests.length && <p className="workflow-muted">이전 기록이 없습니다.</p>}
        {page.requests.map(row => <button type="button" key={row.id} onClick={() => { move(null); onPick(row.id); }}>
          {rangeLabel(row)} · {row.artifacts.map(a => labels[a.kind]).join(' · ')} · {new Date(row.created_at).toLocaleDateString('ko-KR')}
        </button>)}
        {(offset > 10 || page.has_more) && <div className="workflow-actions">
          {offset > 10 && <button type="button" onClick={() => move(offset - 10)}>최근 기록</button>}
          {page.has_more && <button type="button" onClick={() => move(offset + 10)}>더 이전 기록</button>}
        </div>}
      </>)}
  </div>;
}

function preparationStatuses(items: Preparation[], scopes: Scopes | null) {
  const statuses = new Map<string, string>();
  for (const item of items) {
    if (item.source_changed || !scopes) continue;
    const key = item.unit_numbers?.length
      ? 'u:' + item.unit_numbers.map(n => scopes.units[n - 1]?.id).join(',')
      : 'p:' + item.pages;
    if (statuses.has(key)) continue;
    const states = new Set(item.artifacts.map(artifact => artifact.status));
    const label = states.has('queued') ? '준비 중' : states.has('failed') ? '준비 실패'
      : states.has('ready') ? '초안 있음' : states.has('applied') ? '저장됨' : '';
    if (label) statuses.set(key, label);
  }
  return statuses;
}

function readPending(key: string): PendingPreparation | null {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value && typeof value.id === 'string' && typeof value.pages === 'string'
      && typeof value.regenerate === 'boolean' && Array.isArray(value.kinds) && value.kinds.length
      && (value.courseId === undefined || typeof value.courseId === 'string')
      && (value.sourceHash === undefined || typeof value.sourceHash === 'string')
      && (value.unitIds === undefined || (Array.isArray(value.unitIds) && value.unitIds.length > 0
        && value.unitIds.every((id: unknown) => typeof id === 'string')))
      && value.kinds.every((k: string) => Object.hasOwn(labels, k)) ? value : null;
  } catch { return null; }
}
function clearPending(key: string, id: string) {
  try { if (readPending(key)?.id === id) localStorage.removeItem(key); } catch { /* Optional browser storage. */ }
}
function PreparationContent({ owner, course, materialId, onApplied }: { owner: string; course: string; materialId: string; onApplied?: (kind: PreparationKind, id: string) => void }) {
  const storageKey = `tongkk:preparation:${JSON.stringify([owner, course, materialId])}`;
  const preferenceKey = rangePreferenceKey(owner, course, materialId);
  const [initial] = useState(() => readPending(storageKey));
  const [open, setOpen] = useState(true); const [items, setItems] = useState<Preparation[]>([]);
  const [pinnedId, setPinnedId] = useState('');
  const [kinds, setKinds] = useState<PreparationKind[]>(() => initial?.kinds || readRangePreference(preferenceKey) || ['summary']); const [pages, setPages] = useState(initial?.pages || '');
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
  const ranges = useMemo(() => scopes ? suggestLearningRanges(scopes) : [], [scopes]);
  const needsRange = ranges.length > 0 && !pages.trim();
  const hasUnits = Boolean(scopes && !pageNumbers.length && scopes.units.length > 1);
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
        if (controller.signal.aborted) return;
        const recent = value.requests;
        // preparation_list only returns the latest ten. An idempotent create
        // may reopen an older draft, which must stay actionable while polling.
        if (pinnedId && !recent.some(r => r.id === pinnedId)) {
          try {
            const draft = await workflowRequest<Preparation>(`/preparation-requests/${encodeURIComponent(pinnedId)}`, 'GET', undefined, controller.signal);
            if (controller.signal.aborted) return;
            if (draft.course_id !== id || draft.material_id !== materialId) throw new Error('다른 자료의 준비 기록입니다.');
            setItems([draft, ...recent]);
          } catch (e) {
            if (controller.signal.aborted) return;
            setItems(recent);
            throw e;
          }
        } else {
          setItems(recent);
        }
        setListError('');
      } finally { loading = false; }
    }
    void load().catch(e => { if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : '준비 상태를 불러오지 못했어요.'); });
    const timer = polling ? setInterval(() => { void load().catch(e => { if (!controller.signal.aborted) setListError(e instanceof Error ? e.message : '준비 상태를 불러오지 못했어요.'); }); }, 2500) : undefined;
    return () => { controller.abort(); clearInterval(timer); };
  }, [open, course, materialId, retry, polling, pinnedId]);
  async function create() {
    if (busy) return;
    const recover = Boolean(entry.current);
    if (!entry.current && (!courseId || !selection?.scope)) return;
    entry.current ||= { id: crypto.randomUUID(), courseId, kinds: [...kinds], pages, regenerate,
      unitIds: selection?.scope?.unit_ids, sourceHash: scopes?.source_hash };
    // Upgrade a pending record written before course IDs were retained.
    if (!entry.current.courseId && courseId) entry.current.courseId = courseId;
    const pending = entry.current; const controller = lifetime.current;
    try { localStorage.setItem(storageKey, JSON.stringify(pending)); setStorageError(''); }
    catch { setStorageError('이 브라우저에 요청을 임시 저장할 수 없어요. 화면을 닫기 전에 요청 결과를 확인해 주세요.'); }
    setBusy(true); setError('');
    try {
      const result = await queuePreparation(course, materialId, pending.kinds, pending.pages, pending.regenerate, pending.id, controller.signal,
        { ownerId: owner, courseId: pending.courseId, recover, unitIds: pending.unitIds, sourceHash: pending.sourceHash });
      if (controller.signal.aborted) return;
      clearPending(storageKey, pending.id);
      try { sessionStorage.removeItem(preferenceKey); } catch { /* Optional. */ }
      entry.current = null;
      setStorageError('');
      setPinnedId(result.id);
      setItems(previous => [result, ...previous.filter(item => item.id !== result.id)]);
      setRetry(n => n + 1);
    } catch (e) {
      if (controller.signal.aborted) return;
      if (e instanceof PreparationRequestRejectedError) {
        entry.current = null; clearPending(storageKey, pending.id);
        if (e.code === 'SOURCE_CHANGED') { setPages(''); setScopes(null); setRetry(n => n + 1); }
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
    {open && <><p className="workflow-muted">요약 1개 · 퀴즈 5문항 · 설명 학습 최대 2개 개념</p>
      <PreparationOptions value={kinds} disabled={locked} onChange={setKinds} />
      <SuggestedRanges ranges={ranges} selected={selection?.scope} disabled={locked}
        preparationStatuses={preparationStatuses(items, scopes)} onSelect={value => { setPages(value); setError(''); }} />
      <PageRangeField value={pages} onChange={setPages} maxLength={1000} disabled={locked || !scopes || (!pageNumbers.length && !hasUnits)}
        label={hasUnits || (pageNumbers.length && selection?.mode === 'units') ? '원문 구간 범위' : '페이지 범위'}
        hint={pageNumbers.length ? `자료에 있는 페이지: ${formatLearningNumbers(pageNumbers)}` : hasUnits ? `원문 구간 1-${scopes?.units.length}` : scopes ? '페이지 정보가 없는 자료는 전체로 준비해요.' : scopeError ? '자료 범위를 먼저 확인해 주세요.' : '자료 범위를 확인하고 있어요.'}
        error={needsRange ? '' : selection?.error && selection.error + (!pageNumbers.length && !hasUnits ? ' 긴 텍스트는 필요한 부분을 별도 자료로 추가해 주세요.' : '')} />
      {scopes && <p className="workflow-muted">선택한 원문 {(needsRange ? 0 : selection?.chars || 0).toLocaleString()} / {scopes.max_chars.toLocaleString()}자</p>}
      <label className="workflow-check"><input type="checkbox" checked={regenerate} disabled={locked} onChange={e => setRegenerate(e.target.checked)} />같은 범위도 새로 생성</label>
      <button type="button" className="workflow-button workflow-primary" disabled={busy || !kinds.length || (!entry.current && (!scopes || !courseId || Boolean(scopeError) || Boolean(selection?.error)))} onClick={() => { void create(); }}>{entry.current ? '이전 준비 요청 결과 확인' : '선택한 학습 자료 준비'}</button>
      {entry.current && !busy && <p className="workflow-muted">연결이 끊겨도 같은 요청으로 확인하므로 중복 생성하지 않아요.</p>}
      {error && <p role="alert">{error} <button type="button" onClick={() => setRetry(n => n + 1)}>상태 확인</button></p>}
      {listError && <p role="alert">{listError} <button type="button" onClick={() => setRetry(n => n + 1)}>준비 상태 다시 불러오기</button></p>}
      {scopeError && <p role="alert">{scopeError} <button type="button" onClick={() => setRetry(n => n + 1)}>자료 범위 다시 불러오기</button></p>}
      {storageError && <p role="alert">{storageError}</p>}
      {courseId && items.length >= 10 && <OlderPreparations courseId={courseId} materialId={materialId} onPick={id => { setPinnedId(id); setRetry(n => n + 1); }} />}
      {items.map(request => <section className="workflow-stack" key={request.id}><p className="workflow-meta">{rangeLabel(request)}{request.source_changed ? ' · 원문 변경' : ''}</p>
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
            {artifact.status === 'applied' && artifact.kind === 'pack' && <Link to={`/learn?${new URLSearchParams({ course, material: materialId, pages: requestRange(request), ...(request.prepared_pack_key ? { pack: request.prepared_pack_key } : {}) })}`}>설명 학습 시작 →</Link>}
            {artifact.status === 'applied' && artifact.kind !== 'pack' && artifact.applied_id && <button type="button" onClick={() => onApplied?.(artifact.kind, artifact.applied_id!)}>저장한 {labels[artifact.kind]} 보기 →</button>}
          </div>
        </div>)}
      </section>)}
    </>}
  </Card>;
}
