import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { Card } from '../../common';
import CustomSelect from '../../components/CustomSelect';
import { fetchCourses, type CourseRecord } from '../../services/courses';
import { loadCourseMaterialsFromServer, type CourseMaterial } from '../../services/materials';
import { createStudyPath, listStudyPaths, moveChapter, pathProgress, readStudyPath, saveStudyPath,
  startStudyChapter, type StudyPath } from '../../services/studyPaths';
import LearningLayout from '../learningSession/LearningLayout';
import LearningLink from '../learningSession/LearningLink';
import { useLearningNavigation } from '../learningSession/navigation';
import { useLearningDraft, useLearningDraftGuard } from '../learningSession/useLearningDraft';
import './StudyPaths.css';

const message = (error: unknown) => error instanceof Error ? error.message : '처리하지 못했어요. 다시 시도해주세요.';
type PathDraft = { baseRevision: number; title: string; chapters: { id: string; title: string; included: boolean }[] };
function isPathDraft(value: unknown): value is PathDraft {
  const draft = value as PathDraft | null;
  return !!draft && Number.isInteger(draft.baseRevision) && typeof draft.title === 'string' && draft.title.length <= 100
    && Array.isArray(draft.chapters) && draft.chapters.length <= 100 && draft.chapters.every(chapter => typeof chapter.id === 'string'
      && typeof chapter.title === 'string' && chapter.title.length <= 100 && typeof chapter.included === 'boolean');
}
function applyDraft(path: StudyPath, draft: PathDraft): StudyPath {
  const known = new Map(path.chapters.map(chapter => [chapter.id, chapter]));
  const chapters = draft.chapters.flatMap(edit => {
    const current = known.get(edit.id);
    if (!current) return [];
    known.delete(edit.id); return [{ ...current, title: edit.title, included: edit.included }];
  });
  return { ...path, title: draft.title, chapters: [...chapters, ...known.values()] };
}

function PathEditor({ id, userId }: { id: string; userId: string }) {
  const navigate = useNavigate();
  const recovery = useLearningDraft(userId, `study-path:${id}`, isPathDraft);
  const persistDraft = recovery.persist;
  const restore = useRef(recovery.initial);
  const [draftConflict, setDraftConflict] = useState<PathDraft | null>(null);
  const [path, setPath] = useState<StudyPath | null>(null);
  const [saved, setSaved] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [notice, setNotice] = useState('');
  const dirty = Boolean(path && JSON.stringify(path) !== saved);
  const locked = busy || loading || draftConflict !== null;
  useEffect(() => {
    const controller = new AbortController();
    setError(''); setLoading(true);
    readStudyPath(id, controller.signal).then(value => {
      if (!controller.signal.aborted) {
        const local = restore.current; restore.current = null;
        setSaved(JSON.stringify(value));
        if (local && local.baseRevision === value.revision) {
          setPath(applyDraft(value, local)); setNotice('이 브라우저에 보관한 코스 편집 초안을 불러왔어요. 확인 후 변경 저장을 눌러 주세요.');
        } else {
          setPath(value);
          if (local) setDraftConflict(local);
        }
      }
    }).catch(e => { if (!controller.signal.aborted) setError(message(e)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [id, retry]);
  useLearningDraftGuard(busy, dirty, () => {
      if (busy || dirty) throw new Error('편집한 코스를 저장하거나 되돌린 뒤 이동해주세요.');
  });
  useEffect(() => {
    if (!path || !saved || draftConflict) return;
    persistDraft(dirty ? { baseRevision: (JSON.parse(saved) as StudyPath).revision, title: path.title,
      chapters: path.chapters.map(({ id: chapterId, title, included }) => ({ id: chapterId, title, included })) } : null);
  }, [path, saved, dirty, draftConflict, persistDraft]);
  async function save() {
    if (!path || locked) return;
    setBusy(true); setError(''); setNotice('');
    try {
      const value = await saveStudyPath(path); setPath(value); setSaved(JSON.stringify(value)); setNotice('코스를 저장했어요.');
    } catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  async function start(chapterId: string) {
    if (!path || locked || dirty) return;
    setBusy(true); setError('');
    try { const result = await startStudyChapter(path.id, chapterId); navigate(`/learn/${result.session_id}?studyPath=${path.id}`); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  const progress = path ? pathProgress(path) : null;
  return <div className="workflow-surface workflow-stack study-paths-surface">
    <div className="workflow-actions"><button type="button" className="workflow-button" disabled={busy || dirty} onClick={() => navigate('/study-paths')}>← 코스 목록</button>
      <button type="button" className="workflow-button" disabled={locked || dirty} onClick={() => setRetry(n => n + 1)}>학습 진도 새로고침</button></div>
    {error && <p role="alert">{error} {!path && <button type="button" onClick={() => setRetry(n => n + 1)}>다시 불러오기</button>}</p>}
    {recovery.error && <p role="alert">{recovery.error}</p>}
    {draftConflict && path && <div className="learning-notice" role="alert"><p>코스가 다른 화면에서 변경됐어요. 이 브라우저의 편집 초안을 적용할지 선택해 주세요.</p>
      <div className="workflow-actions"><button type="button" disabled={busy || loading} onClick={() => { setPath(applyDraft(path, draftConflict)); setDraftConflict(null); }}>보관한 초안 적용</button>
        <button type="button" disabled={busy || loading} onClick={() => setDraftConflict(null)}>서버 코스 사용</button></div></div>}
    {!path ? !error && <p role="status">코스를 불러오는 중…</p> : <>
      <Card className="workflow-panel workflow-stack">
        <label className="workflow-field">코스 이름<input maxLength={100} value={path.title} disabled={locked} onChange={e => setPath({ ...path, title: e.target.value })} /></label>
        <p className="workflow-meta">활동 완료 {progress!.completed} / {progress!.total}챕터</p>
        <progress className="study-path-progress" aria-label="학습 코스 진도" value={progress!.completed} max={Math.max(1, progress!.total)} />
        <p className="workflow-muted">각 챕터에서 핵심 개념 2개를 설명하고 확인 문제를 풉니다. 모든 확인 활동을 마친 세션만 진도에 반영하며, 장기 이해를 뜻하지는 않습니다.</p>
        <div className="workflow-actions"><button type="button" className={dirty ? 'workflow-primary' : 'workflow-button'} disabled={locked || !dirty || !path.title.trim() || !path.chapters.some(c => c.included) || path.chapters.some(c => !c.title.trim())} onClick={() => { void save(); }}>{busy ? '처리 중…' : '변경 저장'}</button>
          <button type="button" className="workflow-button" disabled={locked || !dirty} onClick={() => { setPath(JSON.parse(saved)); setError(''); }}>편집 되돌리기</button>
          {progress!.next && <button type="button" className="workflow-primary" disabled={locked || dirty} onClick={() => { void start(progress!.next!.id); }}>다음 챕터 학습 →</button>}
          {!dirty && progress!.total > 0 && progress!.completed === progress!.total && <Link to="/review?tab=today" className="workflow-button workflow-primary">오늘 복습으로 이동</Link>}</div>
        {loading && <p role="status">최신 학습 진도를 확인하는 중…</p>}
        {dirty && <p className="workflow-muted">편집 초안은 이 브라우저에 보관됩니다. 학습 전에 변경 저장을 눌러 주세요.</p>}
        {notice && <p role="status">{notice}</p>}
      </Card>
      <ol className="workflow-stack" aria-label="챕터 순서">{path.chapters.map((chapter, index) => <li key={chapter.id}>
        <Card className="workflow-panel workflow-stack">
          <label className="workflow-field">챕터 {index + 1}<input maxLength={100} value={chapter.title} disabled={locked} onChange={e => setPath({ ...path, chapters: path.chapters.map(c => c.id === chapter.id ? { ...c, title: e.target.value } : c) })} /></label>
          <p>{chapter.objective}</p><p className="workflow-meta">{chapter.material_name} · {chapter.source_labels.join(', ')}</p>
          <label className="workflow-check"><input type="checkbox" checked={chapter.included} disabled={locked} onChange={e => setPath({ ...path, chapters: path.chapters.map(c => c.id === chapter.id ? { ...c, included: e.target.checked } : c) })} /><span>코스에 포함</span></label>
          <div className="workflow-actions">
            <button type="button" className="workflow-button" aria-label={`${chapter.title} 위로 이동`} disabled={locked || index === 0} onClick={() => setPath({ ...path, chapters: moveChapter(path.chapters, index, -1) })}>↑ 위로</button>
            <button type="button" className="workflow-button" aria-label={`${chapter.title} 아래로 이동`} disabled={locked || index === path.chapters.length - 1} onClick={() => setPath({ ...path, chapters: moveChapter(path.chapters, index, 1) })}>↓ 아래로</button>
            <button type="button" className="workflow-button" disabled={locked || dirty || !chapter.included || chapter.source_changed} onClick={() => { void start(chapter.id); }}>
              {chapter.completed ? '완료한 학습 보기' : ['completed', 'abandoned'].includes(chapter.session_status ?? '') ? '부분 학습 다시 시작' : chapter.session_id ? '학습 이어가기' : '학습 시작'}</button>
          </div>
          {chapter.completed && <p className="workflow-badge study-path-completion">설명·확인 활동 완료</p>}
          {chapter.source_changed && <p role="status">원문이 변경되거나 삭제되어 새 코스가 필요해요. {chapter.session_id && <LearningLink to={`/learn/${chapter.session_id}?studyPath=${path.id}`}>이전 학습 기록 보기</LearningLink>}</p>}
        </Card>
      </li>)}</ol>
    </>}
  </div>;
}

function PathList() {
  const navigate = useNavigate();
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [courseId, setCourseId] = useState('');
  const [materials, setMaterials] = useState<CourseMaterial[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [paths, setPaths] = useState<StudyPath[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const pending = useRef<Parameters<typeof createStudyPath>[0] | null>(null);
  const { beforeLeaveRef } = useLearningNavigation();
  useEffect(() => {
    beforeLeaveRef.current = async () => { if (busy) throw new Error('코스 생성 결과를 확인한 뒤 이동해주세요.'); };
    const beforeUnload = (event: BeforeUnloadEvent) => { if (busy) event.preventDefault(); };
    window.addEventListener('beforeunload', beforeUnload);
    return () => { beforeLeaveRef.current = null; window.removeEventListener('beforeunload', beforeUnload); };
  }, [beforeLeaveRef, busy]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    Promise.all([fetchCourses(), listStudyPaths()]).then(([list, result]) => {
      if (active) { setCourses(list); setPaths(result.paths); }
    }).catch(e => { if (active) setError(message(e)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [retry]);
  const courseName = courses.find(c => c.id === courseId)?.name;
  useEffect(() => {
    let active = true;
    setMaterials([]); setSelected([]);
    if (!courseName) { setMaterialLoading(false); return; }
    setMaterialLoading(true);
    loadCourseMaterialsFromServer(courseName, { includeMarkdown: true }).then(rows => { if (active) setMaterials(rows); })
      .catch(e => { if (active) setError(message(e)); }).finally(() => { if (active) setMaterialLoading(false); });
    return () => { active = false; };
  }, [courseName, retry]);
  async function create() {
    if (busy) return;
    setBusy(true); setError('');
    const next = { title: title.trim() || `${courseName} 학습 코스`, course_id: courseId, material_ids: selected };
    const previous = pending.current;
    const request = previous && JSON.stringify({ title: previous.title, course_id: previous.course_id, material_ids: previous.material_ids }) === JSON.stringify(next)
      ? previous : { id: crypto.randomUUID(), ...next };
    pending.current = request;
    try { const result = await createStudyPath(request); pending.current = null; navigate(`/study-paths?path=${result.id}`); }
    catch (e) { setError(message(e)); }
    finally { setBusy(false); }
  }
  const chars = materials.filter(m => selected.includes(m.id)).reduce((sum, m) => sum + m.markdown.length, 0);
  return <div className="workflow-surface workflow-stack study-paths-surface">
    {error && <p role="alert">{error} <button type="button" disabled={busy} onClick={() => setRetry(n => n + 1)}>다시 불러오기</button></p>}
    {loading ? <Card className="workflow-panel workflow-muted" role="status">코스를 불러오는 중…</Card> : <>
      <Card className="workflow-panel workflow-stack"><h2>강의자료로 코스 만들기</h2>
        <p className="workflow-muted">강의자료 최대 6개</p>
        {!courses.length ? !error && <div className="workflow-empty">
          <h3>먼저 강의를 추가해 주세요</h3>
          <Link className="workflow-button workflow-primary" to="/">대시보드로 이동</Link>
        </div> : <>
          <label className="workflow-field">과목<CustomSelect value={courseId} disabled={busy} onChange={setCourseId} options={[{ value: '', label: '과목 선택' }, ...courses.map(c => ({ value: c.id, label: c.name }))]} aria-label="과목" /></label>
          {materialLoading ? <p role="status">자료를 불러오는 중…</p> : !courseName ? null : !materials.length ? !error && <div className="workflow-empty">
            <h3>이 과목에 자료가 없어요</h3>
            <Link className="workflow-button workflow-primary" to={`/summary?${new URLSearchParams({ course: courseName, view: 'upload' })}`}>자료 추가하기</Link>
          </div> : <>
            <label className="workflow-field">코스 이름<input value={title} maxLength={100} placeholder={courseName ? `${courseName} 학습 코스` : '예: 중간고사 1~4주차'} disabled={busy} onChange={e => setTitle(e.target.value)} /></label>
            <fieldset disabled={busy} className="workflow-stack"><legend>코스에 넣을 자료</legend>{materials.map(m => <label key={m.id} className="workflow-check"><input type="checkbox" checked={selected.includes(m.id)} disabled={!m.markdown.trim() || (!selected.includes(m.id) && selected.length >= 6)} onChange={e => setSelected(e.target.checked ? [...selected, m.id] : selected.filter(id => id !== m.id))} /><span>{m.name}{!m.markdown.trim() && ' · 추출된 본문 없음'}</span></label>)}</fieldset>
            <p className="workflow-meta">선택 {selected.length}/6개 · 원문 {chars.toLocaleString()} / 60,000자</p>
            {chars > 60000 && <p role="alert">원문이 60,000자를 넘었어요. 선택한 자료를 줄여 주세요.</p>}
            <button type="button" className="workflow-primary" disabled={busy || materialLoading || !selected.length || chars > 60000} onClick={() => { void create(); }}>{busy ? '원문으로 코스 구성 중…' : 'AI 코스 초안 만들기'}</button>
            {busy && <p role="status">자료를 읽고 챕터를 구성하고 있어요. 이 화면을 열어두세요.</p>}
          </>}
        </>}
      </Card>
      {!paths.length ? !error && <Card className="workflow-panel workflow-empty">
        <h2>내 학습 코스</h2>
        <p className="workflow-muted">저장한 코스가 여기에 표시돼요.</p>
      </Card> : <h2>내 학습 코스</h2>}
      {paths.map(path => { const progress = pathProgress(path); return <Card key={path.id} className="workflow-panel workflow-stack"><h3>{path.title}</h3><p className="workflow-meta">{courses.find(c => c.id === path.course_id)?.name} · 활동 완료 {progress.completed}/{progress.total}챕터</p><Link to={`/study-paths?path=${path.id}`} className="workflow-button">코스 열기 →</Link></Card>; })}
    </>}
  </div>;
}

export default function StudyPaths() {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const id = params.get('path');
  return <LearningLayout active="학습 코스"><div className="workflow-page-heading"><h1>학습 코스</h1></div>
    {!user ? <p><Link to="/auth">로그인</Link>하면 내 자료로 학습 코스를 만들 수 있어요.</p> : id ? <PathEditor key={`${user.id}:${id}`} id={id} userId={user.id} /> : <PathList key={user.id} />}
  </LearningLayout>;
}
