import { DeleteConfirmDialog } from '../../components/DeleteConfirmDialog';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useStudyChoice } from '../../components/studyChoices';
import { useAuth } from '../../AuthContext';
import { Card } from '../../common';
import CustomSelect from '../../components/CustomSelect';
import { fetchCourses, type CourseRecord } from '../../services/courses';
import { loadCourseMaterialsFromServer, type CourseMaterial } from '../../services/materials';
import { deleteFlashcard, dueFlashcards, generateFlashcards, loadFlashcards, rateFlashcard, saveFlashcard, type Flashcard, type FlashcardRating } from '../../services/flashcards';
import LearningLayout from '../learningSession/LearningLayout';
import LearningLink from '../learningSession/LearningLink';
import { useLearningDraft, useLearningDraftGuard } from '../learningSession/useLearningDraft';
import Markdown from '../learningSession/LearningMarkdown';
import { SourceLink } from '../sources/SourceLink';
import './Flashcards.css';

const ratings: [FlashcardRating, string][] = [['again', '다시'], ['hard', '어려움'], ['good', '알겠음'], ['easy', '쉬움']];
type Draft = { key: string; front: string; back: string; source_page: number | null; saved: boolean; submitted?: boolean };
type WorkspaceDraft = { courseId: string; materialId: string; drafts: Draft[] };
function isWorkspaceDraft(value: unknown): value is WorkspaceDraft {
  const draft = value as WorkspaceDraft | null;
  return !!draft && typeof draft.courseId === 'string' && typeof draft.materialId === 'string' && Array.isArray(draft.drafts)
    && draft.drafts.length <= 100 && draft.drafts.every(item => typeof item.key === 'string' && typeof item.front === 'string'
      && item.front.length <= 2000 && typeof item.back === 'string' && item.back.length <= 8000 && typeof item.saved === 'boolean'
      && (item.source_page === null || Number.isInteger(item.source_page)));
}
function Workspace({ userId }: { userId: string }) {
  const [query] = useSearchParams();
  const requestedCard = query.get('card');
  const fromToday = query.get('from') === 'today';
  const recovery = useLearningDraft(userId, 'flashcards', isWorkspaceDraft);
  const persistDraft = recovery.persist;
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [cards, setCards] = useState<Flashcard[]>([]);
  const [courseId, setCourseId] = useState(recovery.initial?.courseId || '');
  const [materials, setMaterials] = useState<CourseMaterial[]>([]);
  const [materialId, setMaterialId] = useState(recovery.initial?.materialId || '');
  const [drafts, setDrafts] = useState<Draft[]>(recovery.initial?.drafts || []);
  const [mode, setMode] = useStudyChoice<'review' | 'create' | 'library'>('flashcard-tab', !requestedCard && recovery.initial?.drafts.length ? 'create' : 'review');
  const materialCourse = useRef(courseId);
  const [revealed, setRevealed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [materialError, setMaterialError] = useState('');
  const [notice, setNotice] = useState(recovery.initial?.drafts.length ? '이 브라우저에 보관한 카드 초안을 불러왔어요. 내용을 확인하고 저장해 주세요.' : '');
  const [retry, setRetry] = useState(0);
  const [materialLoading, setMaterialLoading] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const answerRef = useRef<HTMLDivElement>(null);
  const pending = useRef<{ card: Flashcard; rating: FlashcardRating; key: string } | null>(null);
  const [pendingRating, setPendingRating] = useState<FlashcardRating | null>(null);
  const course = courses.find(item => item.id === courseId);
  const queue = dueFlashcards(cards);
  const current = queue.find(card => card.id === requestedCard) || queue[0];
  const material = materials.find(item => item.id === materialId);
  const dirty = drafts.some(draft => !draft.saved && Boolean(draft.front.trim() || draft.back.trim()));
  const courseName = (id: string) => courses.find(item => item.id === id)?.name || '과목';
  const discardDrafts = () => !dirty || window.confirm('저장하지 않은 카드 초안이 있어요. 초안을 버리고 계속할까요?');

  useEffect(() => {
    if (revealed && mode === 'review') answerRef.current?.focus({ preventScroll: true });
  }, [revealed, mode, current?.id]);

  useLearningDraftGuard(busy, dirty, () => {
      if (busy) throw new Error('카드 처리가 끝난 뒤 이동해주세요.');
      if (dirty && !window.confirm('저장하지 않은 카드 초안이 있어요. 저장하지 않고 이동할까요?')) throw new Error('카드 초안을 확인하고 저장해주세요.');
  });
  useEffect(() => {
    const unsaved = drafts.filter(draft => !draft.saved);
    persistDraft(unsaved.length ? { courseId, materialId, drafts: unsaved } : null);
  }, [courseId, materialId, drafts, persistDraft]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true); setError(''); setLoadError('');
    Promise.all([fetchCourses(), loadFlashcards()]).then(([available, saved]) => {
      if (!cancelled) { setCourses(available); setCards(saved); setCourseId(previous => available.some(item => item.id === previous) ? previous : available[0]?.id || '');
        setDrafts(previous => previous.map(draft => saved.some(card => card.origin_key === draft.key) ? { ...draft, saved: true } : draft)); }
    }).catch(e => { if (!cancelled) setLoadError(e.message); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [retry]);
  useEffect(() => {
    let cancelled = false;
    setMaterials([]); setMaterialError('');
    if (materialCourse.current !== courseId) { setMaterialId(''); setDrafts([]); materialCourse.current = courseId; }
    if (!course) { setMaterialLoading(false); return; }
    setMaterialLoading(true);
    loadCourseMaterialsFromServer(course.name, { includeMarkdown: true }).then(rows => {
      if (!cancelled) setMaterials(rows);
    }).catch(e => { if (!cancelled) setMaterialError(e.message); }).finally(() => { if (!cancelled) setMaterialLoading(false); });
    return () => { cancelled = true; };
  }, [course, courseId]);

  async function action(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : '처리하지 못했어요. 다시 시도해주세요.'); }
    finally { setBusy(false); }
  }
  function rate(rating: FlashcardRating) {
    if (!current || busy) return;
    const request = pending.current || { card: current, rating, key: crypto.randomUUID() };
    pending.current = request; setPendingRating(request.rating);
    void action(async () => {
      const updated = await rateFlashcard(request.card, request.rating, request.key);
      setCards(previous => previous.map(item => item.id === updated.id ? updated : item));
      pending.current = null; setPendingRating(null); setRevealed(false);
      setNotice(`저장했어요. 다음 복습: ${new Date(updated.due_at).toLocaleString('ko-KR')}`);
    });
  }
  function save(draft: Draft) {
    setDrafts(previous => previous.map(item => item.key === draft.key ? { ...item, submitted: true } : item));
    void action(async () => {
      const card = await saveFlashcard({ course_id: courseId, material_id: materialId || null, front: draft.front,
        back: draft.back, source_page: draft.source_page, origin_key: draft.key });
      setCards(previous => previous.some(item => item.id === card.id) ? previous : [...previous, card]);
      setDrafts(previous => previous.map(item => item.key === draft.key ? { ...item, front: card.front, back: card.back, saved: true } : item));
      setNotice('카드를 저장했어요. 오늘 복습에서 바로 시작하세요.');
    });
  }
  function source(card: Flashcard) {
    return card.material_id && card.source_page ? <footer className="flashcard-source" aria-label="카드 출처"><span>출처</span><SourceLink courseName={courseName(card.course_id)} materialId={card.material_id} page={card.source_page}>원문 p.{card.source_page} →</SourceLink></footer> : null;
  }
  const emptyCards = <Card className="workflow-panel">
    <div className="workflow-empty">
      <h2>{cards.length ? '지금 복습할 카드를 모두 확인했어요' : mode === 'library' ? '아직 저장한 카드가 없어요' : '첫 암기 카드를 만들어 보세요'}</h2>
      <p className="workflow-muted">{cards.length ? '내 카드에서 다음 복습 날짜를 확인할 수 있어요.' : '강의자료로 카드를 만들거나 오답 문항을 가져올 수 있어요.'}</p>
      <div className="workflow-actions">
        {cards.length > 0 && <LearningLink className="workflow-button workflow-primary" to="/review?tab=today">오늘 복습으로 돌아가기</LearningLink>}
        <button type="button" className={cards.length ? "workflow-button" : "workflow-button workflow-primary"} onClick={() => setMode('create')}>카드 만들기</button>
        <LearningLink className="workflow-link" to="/review?tab=wrong">오답 문항에서 가져오기</LearningLink>
      </div>
    </div>
  </Card>;
  const showCounts = !loading && !loadError;
  return <div className="workflow-surface flashcards-workspace">
    <div className="workflow-page-heading"><h1>암기 카드</h1></div>
    <nav className="workflow-tabs" aria-label="암기 카드 보기">{([['review', showCounts ? `오늘 복습 ${queue.length}` : '오늘 복습'], ['create', '카드 만들기'], ['library', showCounts ? `내 카드 ${cards.length}` : '내 카드']] as const).map(([value, label]) =>
      <button type="button" key={value} disabled={busy || !!pendingRating} aria-pressed={mode === value} onClick={() => { setMode(value); setError(''); setNotice(''); }}>{label}</button>)}</nav>
    <div className="workflow-stack">
    {fromToday && (mode !== 'review' || current || !cards.length) && <LearningLink className="workflow-link" to="/review?tab=today">오늘 복습으로 돌아가기</LearningLink>}
    {(loadError || (materialError && mode === 'create')) && <div className="learning-notice learning-error" role="alert">{loadError || materialError} <button type="button" disabled={busy} onClick={() => { if (discardDrafts()) setRetry(value => value + 1); }}>다시 불러오기</button></div>}
    {!removeId && error && <div className="learning-notice learning-error" role="alert">{error}</div>}
    {recovery.error && <p className="learning-notice learning-error" role="alert">{recovery.error}</p>}
    {notice && <p role="status" className="learning-notice">{notice}</p>}
    {loading ? <Card className="workflow-panel workflow-muted" role="status">카드를 불러오는 중…</Card> : loadError ? null : mode === 'review' ? <>
      {!current ? emptyCards
        : <section className="flashcard-review workflow-stack" aria-label="복습 카드">
          <header className="flashcard-review-meta"><span>{courseName(current.course_id)}</span><span>남은 카드 {queue.length}개</span></header>
          <article className="flashcard-study-card" data-side={revealed ? 'answer' : 'question'} aria-label={revealed ? '답 카드' : '질문 카드'}>
            <div className="flashcard-face"><p className="flashcard-label">질문</p><Markdown text={current.front} /></div>
            {revealed ? <div className="flashcard-answer" ref={answerRef} tabIndex={-1} role="region" aria-label="답"><p className="flashcard-label">답</p><Markdown text={current.back} /></div>
              : <div className="flashcard-reveal"><button type="button" className="workflow-primary" onClick={() => setRevealed(true)}>답 확인하기</button></div>}
          </article>
          <p className="flashcard-announcement" role="status">{revealed ? '답을 공개했어요.' : ''}</p>
          {revealed && <>
            <section className="flashcard-assessment" aria-labelledby="flashcard-rating-heading"><h2 id="flashcard-rating-heading">답을 보기 전에 얼마나 떠올렸나요?</h2>
              <div className="flashcard-ratings">{ratings.map(([value, label]) => <button type="button" key={value} disabled={busy || (!!pendingRating && pendingRating !== value)} onClick={() => rate(value)}>{pendingRating === value ? `${label} · 다시 저장` : label}</button>)}</div>
              {pendingRating && !busy && <button type="button" onClick={() => { if (discardDrafts()) { pending.current = null; setPendingRating(null); setRevealed(false); setRetry(value => value + 1); } }}>최신 복습 상태 확인</button>}
            </section>
            {source(current)}
          </>}
        </section>}
    </> : mode === 'create' ? <>
      {!courses.length ? <Card className="workflow-panel workflow-empty"><h2>먼저 강의를 추가해 주세요</h2><LearningLink className="workflow-button workflow-primary" to="/">대시보드로 이동</LearningLink></Card> : <>
        <Card className="workflow-panel workflow-stack"><label className="workflow-field">과목<CustomSelect value={courseId} disabled={busy} onChange={value => { if (discardDrafts()) setCourseId(value); }} options={courses.map(item => ({ value: item.id, label: item.name }))} aria-label="과목" /></label>
          <label className="workflow-field">학습자료<CustomSelect value={materialId} disabled={busy || materialLoading} onChange={value => { if (discardDrafts()) { setMaterialId(value); setDrafts([]); } }} options={[{ value: '', label: '직접 입력' }, ...materials.map(item => ({ value: item.id, label: item.name }))]} aria-label="학습자료" /></label>
          {materialLoading && <p role="status">자료를 불러오는 중…</p>}
          {material && <><button type="button" className={drafts.length ? 'workflow-button' : 'workflow-button workflow-primary'} disabled={busy || material.markdown.trim().length < 20} onClick={() => { if (discardDrafts()) void action(async () => { const result = await generateFlashcards(material.markdown); setDrafts(result.cards.map(item => ({ ...item, key: crypto.randomUUID(), saved: false }))); }); }}>{busy ? '처리 중…' : '자료에서 카드 초안 만들기'}</button>
            {material.markdown.length > 60000 && <p className="workflow-muted">긴 자료는 앞부분 60,000자에서 카드를 만듭니다.</p>}</>}
          <button type="button" className={material || drafts.length ? 'workflow-button' : 'workflow-button workflow-primary'} disabled={busy} onClick={() => setDrafts(previous => [...previous, { key: crypto.randomUUID(), front: '', back: '', source_page: null, saved: false }])}>직접 카드 추가</button></Card>
        {drafts.length > 0 && <p>질문과 답을 확인하고 내 말로 수정한 뒤 저장하세요. 저장 전 초안은 이 브라우저에 보관됩니다.</p>}
        {drafts.map((draft, index) => <section key={draft.key} className="workflow-panel workflow-stack flashcard-draft" aria-label={`카드 초안 ${index + 1}`}>
          <header className="flashcard-draft-heading"><h2>카드 {index + 1}</h2><span className="workflow-meta">{draft.saved ? '저장됨' : '초안'}</span></header>
          <label className="workflow-field flashcard-draft-question"><span className="flashcard-label">질문</span><textarea maxLength={2000} rows={3} value={draft.front} disabled={busy || draft.saved || draft.submitted} onChange={e => setDrafts(previous => previous.map(item => item.key === draft.key ? { ...item, front: e.target.value } : item))} /></label>
          <label className="workflow-field flashcard-draft-answer"><span className="flashcard-label">답</span><textarea maxLength={8000} rows={4} value={draft.back} disabled={busy || draft.saved || draft.submitted} onChange={e => setDrafts(previous => previous.map(item => item.key === draft.key ? { ...item, back: e.target.value } : item))} /></label>
          {draft.submitted && !draft.saved && !busy && <p className="workflow-muted">저장 여부를 확인하지 못했어요. 같은 내용으로 다시 확인하면 중복 없이 저장 결과를 확인할 수 있어요.</p>}
          <div className="workflow-actions"><button type="button" className="workflow-primary" disabled={busy || draft.saved || !draft.front.trim() || !draft.back.trim()} onClick={() => save(draft)}>{draft.saved ? '저장됨' : draft.submitted ? '저장 다시 확인' : '카드 저장'}</button>
            {!draft.saved && <button type="button" disabled={busy} onClick={() => setDrafts(previous => previous.filter(item => item.key !== draft.key))}>초안 제외</button>}</div></section>)}
      </>}
    </> : <>{!cards.length && emptyCards}
      {cards.map(card => <article key={card.id} className="workflow-panel workflow-stack flashcard-library-card"><p className="workflow-meta">{courseName(card.course_id)} · 다음 복습 {new Date(card.due_at).toLocaleDateString('ko-KR')} · {card.reviews}회 복습</p>
        <div className="flashcard-library-question"><p className="flashcard-label">질문</p><Markdown text={card.front} /></div>
        <div className="flashcard-library-answer"><p className="flashcard-label">답</p><Markdown text={card.back} /></div>
        <button type="button" disabled={busy} className="flashcard-delete" onClick={() => { setError(''); setRemoveId(card.id); }}>카드 삭제</button>
        {removeId === card.id && <DeleteConfirmDialog title="암기 카드를 삭제할까요?" busy={busy} error={error}
          onCancel={() => { setError(''); setRemoveId(null); }}
          onConfirm={() => { void action(async () => {
            await deleteFlashcard(card.id);
            setCards(previous => previous.filter(item => item.id !== card.id));
            setRemoveId(null);
          }); }}>
          ‘{card.front}’ 카드와 복습 기록이 함께 삭제됩니다. 삭제 후에는 되돌릴 수 없습니다.
        </DeleteConfirmDialog>}
        {source(card)}</article>)}
      {cards.length === 1000 && <p>복습이 빠른 순서로 최대 1,000개를 표시합니다.</p>}</>}
    </div>
  </div>;
}
export default function Flashcards() {
  const { user } = useAuth();
  return <LearningLayout active="암기 카드">{user ? <Workspace key={user.id} userId={user.id} /> : <p>암기 카드를 저장하고 복습하려면 <Link to="/auth">로그인</Link>해주세요.</p>}</LearningLayout>;
}
