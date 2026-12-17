import ReviewOverview from "./ReviewOverview";
import LearningHistory from './LearningHistory';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Card } from '../../common';
import { fetchCourses, type CourseRecord } from '../../services/courses';
import { loadCourseMaterialsFromServer, type CourseMaterial } from '../../services/materials';
import { learningRequest, type LearningSession as Session, type Scopes } from '../../services/learningSessions';
import SelectField from '../../components/SelectField';
import { PageRangeField } from '../../components/PageRangeField';
import SuggestedRanges from '../../components/SuggestedRanges';
import { useStudyChoice } from '../../components/studyChoices';
import LearningResume from './LearningResume';
import LearningLink from './LearningLink';
import { useLearningNavigation } from './navigation';
import { formatLearningNumbers, learningPageNumbers, MAX_LEARNING_SCOPE_INPUT, rangeKey, resolveLearningScope, suggestLearningRanges } from '../../utils/learningScope';
import './LearningSetup.css';

export default function LearningSetup() {
  const navigate = useNavigate();
  const [query] = useSearchParams();
  const [courses, setCourses] = useState<CourseRecord[]>([]);
  const [course, setCourse] = useStudyChoice('course', query.get('course') || '');
  const [materials, setMaterials] = useState<CourseMaterial[]>([]);
  const [material, setMaterial] = useStudyChoice('material', query.get('material') || '');
  const [scopes, setScopes] = useState<Scopes | null>(null);
  const [range, setRange] = useStudyChoice('range', query.get('pages') || '');
  const [familiarity, setFamiliarity] = useStudyChoice('familiarity', 'attended');
  const [minutes, setMinutes] = useStudyChoice('minutes', 15);
  const [count, setCount] = useStudyChoice('count', 2);
  const [busy, setBusy] = useState(false);
  const [coursesLoading, setCoursesLoading] = useState(true);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [scopeLoading, setScopeLoading] = useState(false);
  const { beforeLeaveRef } = useLearningNavigation();
  const [error, setError] = useState('');
  const pending = useRef<Record<string, unknown> | null>(null);

  useEffect(() => {
    let active = true;
    fetchCourses().then(rows => { if (active) setCourses(rows); })
      .catch(() => { if (active) setError('과목을 불러오지 못했어요. 잠시 후 다시 열어 주세요.'); })
      .finally(() => { if (active) setCoursesLoading(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    let active = true;
    setMaterials([]);
    setScopes(null);
    if (!course) { setMaterialsLoading(false); return; }
    setMaterialsLoading(true);
    loadCourseMaterialsFromServer(course).then(rows => { if (active) setMaterials(rows); })
      .catch(() => { if (active) setError('자료를 불러오지 못했어요. 과목을 다시 선택해 주세요.'); })
      .finally(() => { if (active) setMaterialsLoading(false); });
    return () => { active = false; };
  }, [course]);
  const courseId = courses.find(c => c.name === course)?.id;
  useEffect(() => {
    setScopes(null);
    if (!courseId || !material) { setScopeLoading(false); return; }
    const controller = new AbortController();
    setScopeLoading(true);
    setError('');
    learningRequest<Scopes>(`/scopes?${new URLSearchParams({ course_id: courseId, material_id: material })}`,
      'GET', undefined, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      setScopes(value);
    }).catch(e => { if (!controller.signal.aborted) setError(e instanceof Error ? e.message : '범위를 불러오지 못했습니다.'); })
      .finally(() => { if (!controller.signal.aborted) setScopeLoading(false); });
    return () => controller.abort();
  }, [courseId, material]);

  const selection = scopes ? resolveLearningScope(range, scopes) : null;
  const pageNumbers = scopes ? learningPageNumbers(scopes) : [];
  const ranges = useMemo(() => scopes ? suggestLearningRanges(scopes) : [], [scopes]);
  const selectedRange = ranges.find(r => r.key === rangeKey(selection?.scope));
  const needsRange = ranges.length > 0 && !range.trim();
  const scopeSummary = !selection ? '자료 선택 전' : needsRange ? '범위 선택 전' : selection.all ? '전체 자료' : selection.count
    ? `${selection.count}${selection.mode === 'pages' ? '페이지' : '개 구간'} 선택` : '범위 입력 중';
  const loading = coursesLoading || materialsLoading || scopeLoading;
  const settingsDisabled = busy || Boolean(pending.current);
  const preparedPackKey = course === query.get('course') && material === query.get('material')
    && range === (query.get('pages') || '') && count === 2 ? query.get('pack') : null;
  useEffect(() => {
    beforeLeaveRef.current = async () => {
      if (busy || pending.current) throw new Error('학습 시작 결과를 확인한 뒤 이동해 주세요.');
    };
    return () => { beforeLeaveRef.current = null; };
  }, [beforeLeaveRef, busy]);
  async function start() {
    if (!courseId || !scopes || loading || (!pending.current && !selection?.scope)) return;
    setBusy(true); setError('');
    const body = pending.current || {
      course_id: courseId, material_id: material, source_hash: scopes.source_hash,
      scope: selection?.scope, familiarity, target_minutes: minutes,
      concept_count: count, idempotency_key: crypto.randomUUID(),
      ...(preparedPackKey ? { prepared_pack_key: preparedPackKey } : {}),
    };
    pending.current = body;
    try {
      const value = await learningRequest<Session>('', 'POST', body);
      pending.current = null;
      navigate(`/learn/${value.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : '학습을 시작하지 못했습니다.');
      // A definite client rejection did not reserve work; inputs can be corrected.
      if (e && typeof e === 'object' && 'status' in e && Number(e.status) < 500) pending.current = null;
    } finally { setBusy(false); }
  }

  return <>
    <div className="workflow-page-heading"><h1>설명 학습</h1></div>
    <div className="learning-grid learning-setup" aria-label="학습 설정">
      <Card className="learning-card" role="region" aria-labelledby="learning-material-title">
        <div className="learning-section-heading"><h2 id="learning-material-title">학습 자료</h2></div>
        <div className="learning-fields">
          <SelectField label="과목" value={course} placeholder="과목 선택" options={courses.map(c => ({ value: c.name, label: c.name }))}
            disabled={settingsDisabled || coursesLoading || !courses.length} onChange={value => { setCourse(value); setMaterial(''); setRange(''); setError(''); }} />
          <SelectField key={course} label="자료" value={material} placeholder="자료 선택" options={materials.map(m => ({ value: m.id, label: m.name }))}
            disabled={settingsDisabled || materialsLoading || !course || !materials.length} onChange={value => { setMaterial(value); setRange(''); }} />
        </div>
        {loading && <p className="learning-caption" role="status">{coursesLoading ? '과목을 불러오는 중…' : materialsLoading ? '자료를 불러오는 중…' : '학습 범위를 불러오는 중…'}</p>}
        {!loading && !error && !courses.length && <div className="workflow-empty"><strong>등록된 과목이 없습니다.</strong>
          <p className="workflow-muted">과목과 자료를 추가해 학습을 시작해 주세요.</p><LearningLink to="/" className="workflow-button workflow-primary">과목 추가하러 가기 →</LearningLink></div>}
        {!loading && !error && course && !materials.length && <div className="workflow-empty"><strong>등록된 자료가 없습니다.</strong>
          <p className="workflow-muted">자료를 올리고 학습 범위를 선택해 주세요.</p>
          <LearningLink to={`/summary?${new URLSearchParams({ course, view: 'upload' })}`} className="workflow-button workflow-primary">자료 올리기 →</LearningLink></div>}
        {scopes && <>
          <div className="learning-range-field">
            <SuggestedRanges ranges={ranges} selected={selection?.scope} disabled={settingsDisabled}
              onSelect={value => { setRange(value); setError(''); }} />
            {selectedRange?.progress && selectedRange.progress.status !== 'completed' && !settingsDisabled &&
              <LearningLink className="workflow-link" to={`/learn/${selectedRange.progress.session_id}`}>이 범위 이어서 학습 →</LearningLink>}
            <PageRangeField idPrefix="learning-scope" label={selection?.mode === 'pages' ? '페이지 범위' : '원문 구간 범위'}
              value={range} onChange={value => { setRange(value); setError(''); }}
              maxLength={MAX_LEARNING_SCOPE_INPUT} disabled={settingsDisabled} error={needsRange ? '' : selection?.error}
              describedBy="learning-scope-count" hint={pageNumbers.length
                ? `${pageNumbers.length}페이지 · 입력 가능: ${formatLearningNumbers(pageNumbers)}`
                : `페이지 정보가 없는 자료 · 원문 구간 1-${scopes.units.length}`} />
            <div id="learning-scope-count" className="learning-scope-heading"><span>선택한 원문 {(needsRange ? 0 : selection?.chars || 0).toLocaleString()} / {scopes.max_chars.toLocaleString()}자</span>
              <button type="button" className="learning-text-button" disabled={settingsDisabled || !range} onClick={() => { setRange(''); setError(''); }}>{ranges.length ? '선택 해제' : '전체 선택'}</button></div>
          </div>
          {!pageNumbers.length && scopes.units.length > 0 && <details className="learning-unit-reference"><summary>원문 구간 번호 보기</summary>
            <ol>{scopes.units.map(unit => <li key={unit.id}>{unit.label}<small>{unit.chars.toLocaleString()}자</small></li>)}</ol>
          </details>}
        </>}
      </Card>
      <Card className="learning-card learning-settings" role="region" aria-labelledby="learning-settings-title">
        <h2 id="learning-settings-title">이번 학습 설정</h2>
        {preparedPackKey && <p className="learning-caption">저장한 설명 학습과 페이지 범위를 불러왔어요. 범위나 개념 수를 바꾸면 새 설정으로 준비합니다.</p>}
        <fieldset className="learning-setting-group" disabled={settingsDisabled}>
          <legend>시작 방식</legend>
          <div className="learning-mode-options">
            {[{ value: 'attended', label: '수업 후 회상', description: '자료 없이 먼저 설명' },
              { value: 'new', label: '처음 배우기', description: '설명을 읽고 직접 설명' }].map(mode =>
              <label key={mode.value} className="learning-choice learning-mode-choice">
                <input type="radio" name="learning-mode" value={mode.value} aria-label={mode.label}
                  checked={familiarity === mode.value} onChange={() => setFamiliarity(mode.value)} />
                <span><strong>{mode.label}</strong><small>{mode.description}</small></span>
              </label>)}
          </div>
        </fieldset>
        <fieldset className="learning-setting-group" disabled={settingsDisabled}>
          <legend>목표 시간</legend>
          <div className="learning-choice-options">{[10, 15, 20, 30].map(n => <label key={n} className="learning-choice">
            <input type="radio" name="learning-minutes" value={n} checked={minutes === n} onChange={() => setMinutes(n)} />{n}분</label>)}</div>
        </fieldset>
        <fieldset className="learning-setting-group" disabled={settingsDisabled}>
          <legend>개념 수</legend>
          <div className="learning-choice-options">{[1, 2, 3].map(n => <label key={n} className="learning-choice">
            <input type="radio" name="learning-count" value={n} checked={count === n} onChange={() => setCount(n)} />{n}개</label>)}</div>
        </fieldset>
        <details className="learning-note"><summary>학습 분량·시간 안내</summary>
          <p>학습 분량은 선택한 개념 수로 정합니다. 목표 시간이 지나도 학습을 계속할 수 있습니다.</p>
        </details>
        <div className="learning-flow" aria-label="학습 순서">{familiarity === 'new' ? '짧은 설명 → 직접 설명 → 보완 → 기초 확인' : '기억에서 설명 → 보완 → 기초 확인'}</div>
        <div className="learning-setup-summary"><span>{scopeSummary}</span><strong>목표 {minutes}분 · 최대 {count}개 개념</strong></div>
        {error && <div className="learning-notice learning-error" role="alert">{error}</div>}
        <button type="button" className="primary learning-full-button" disabled={busy || loading || !scopes || (!pending.current && !selection?.scope)} onClick={() => { void start(); }}>
          {busy ? '학습을 여는 중…' : pending.current ? '이전 요청 결과 확인' : '학습 시작하기'}</button>
      </Card>
    </div>
    <LearningResume variant="page" /><LearningHistory /><ReviewOverview variant="all" />
  </>;
}
