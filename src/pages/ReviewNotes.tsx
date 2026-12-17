import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { pageRoutes, Card } from "../common";
import { useToast } from "../ToastContext";
import { useAuth } from "../AuthContext";
import { loadAllQuizAttemptsFromServer, type SavedQuizAttemptWithCourse } from "../services/quizAttempts";
import { loadQuizSetsFromServer, saveQuizSetToServer } from "../services/quizSets";
import { loadAllWrongAnswerAnalysesFromServer, saveWrongAnswerAnalysisToServer } from "../services/wrongAnswerAnalyses";
import { analyzeWrongAnswers, generateQuiz, type QuizQuestion, type WrongAnswerAnalysis, type WrongAnalysisItem } from "../services/gpt";
import { buildWrongEntries, dueWrongEntries, practiceSource, retryQuestion, wrongSourceLinks, type WrongEntry } from '../features/review/wrongEntries';
import QuizText from './quiz/QuizText';

import QuizIssueLink from '../features/review/QuizIssueLink';
import SaveWrongCard from '../features/flashcards/SaveWrongCard';
import './ReviewNotes.css';

const ALL = "";
const statuses = [['open', '미해결'], ['resolved', '해결 완료'], ['due', '다시 확인']] as const;
const RETRY_LIMIT = 30; // quiz_attempts.count

export default function ReviewNotes() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [attempts, setAttempts] = useState<SavedQuizAttemptWithCourse[]>([]);
  const [analyses, setAnalyses] = useState<Map<string, WrongAnswerAnalysis>>(new Map());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [loadRetry, setLoadRetry] = useState(0);
  const [params, setParams] = useSearchParams();
  const filter = params.get('course') || ALL;
  const status = statuses.find(([id]) => id === params.get('status'))?.[0] ?? 'open';
  const setStatus = (id: string) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (id === 'open') next.delete('status');
    else next.set('status', id);
    return next;
  });
  const setFilter = (course: string) => setParams(previous => {
    const next = new URLSearchParams(previous);
    if (course === ALL) next.delete('course');
    else next.set('course', course);
    return next;
  });
  const [retryingCourse, setRetryingCourse] = useState<string | null>(null);
  const [retryPages, setRetryPages] = useState<Record<string, number>>({});
  const [generatingCourse, setGeneratingCourse] = useState<string | null>(null);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, [user?.id]);
  const [analyzingCourse, setAnalyzingCourse] = useState<string | null>(null);
  const [expandedAnalyses, setExpandedAnalyses] = useState<Set<string>>(new Set());

  useEffect(() => {
    let ignore = false;
    // 게스트는 조회 없이 빈 상태로 — 로그인하면(user 갱신) 자동 재로딩.
    if (!user?.id) {
      setAttempts([]);
      setAnalyses(new Map());
      setLoading(false);
      return () => { ignore = true; };
    }
    setLoading(true);
    setLoadError("");
    Promise.all([
      loadAllQuizAttemptsFromServer({ includeAnswers: true }),
      // 분석 테이블이 아직 없거나 실패해도 오답 노트 본문은 보이도록 빈 Map으로 흘려보낸다.
      loadAllWrongAnswerAnalysesFromServer().catch(() => new Map<string, WrongAnswerAnalysis>()),
    ])
      .then(([rows, analysisMap]) => {
        if (ignore) return;
        setAttempts(rows);
        setAnalyses(analysisMap);
      })
      .catch(err => { if (!ignore) setLoadError(err instanceof Error ? err.message : "오답 문항을 불러오지 못했습니다."); })
      .finally(() => { if (!ignore) setLoading(false); });
    return () => { ignore = true; };
  }, [user?.id, loadRetry]);

  const wrongEntries = useMemo(() => buildWrongEntries(attempts), [attempts]);
  const courseNames = [...new Set(wrongEntries.map(entry => entry.courseName))];
  const byStatus = {
    open: wrongEntries.filter(entry => !entry.resolved),
    resolved: wrongEntries.filter(entry => entry.resolved),
    due: dueWrongEntries(wrongEntries),
  };
  const entriesByCourse = new Map<string, WrongEntry[]>();
  for (const entry of byStatus[status]) {
    const entries = entriesByCourse.get(entry.courseName) ?? [];
    entries.push(entry);
    entriesByCourse.set(entry.courseName, entries);
  }
  const visibleCourses = [...entriesByCourse.keys()].filter(name => !filter || name === filter);
  const busy = retryingCourse !== null || generatingCourse !== null || analyzingCourse !== null;

  const handleRetry = async (courseName: string, entries: WrongEntry[]) => {
    if (!entries.length || busy) return;
    const { signal } = lifetime.current;
    setRetryingCourse(courseName);
    try {
      const needsSet = entries.some(entry => !retryQuestion(entry, []));
      const sets = needsSet ? await loadQuizSetsFromServer(courseName, { includeQuestions: true }) : [];
      if (signal.aborted) return;
      const reviewQuestions = entries.map(entry => retryQuestion(entry, sets)).filter((q): q is QuizQuestion => q !== null);
      if (!reviewQuestions.length) {
        showToast("원래 문항을 복원할 수 없어요. 해설을 확인해 주세요.", "info");
        return;
      }
      if (reviewQuestions.length < entries.length) showToast(`복원 가능한 ${reviewQuestions.length}문항으로 시작해요.`, "info");
      const materialIds = [...new Set(reviewQuestions.flatMap(q => q.reviewSource?.materialIds || []))];
      navigate(pageRoutes["퀴즈 생성"], {
        state: { selectedCourse: courseName, reviewQuestions, materialIds, reviewOwnerId: user?.id, reviewTitle: `${courseName} 오답 다시 풀기` },
      });
    } catch (err) {
      if (!signal.aborted) showToast(err instanceof Error ? err.message : "오답 다시 풀기 준비에 실패했습니다.", "error");
    } finally {
      if (!signal.aborted) setRetryingCourse(null);
    }
  };

  const handlePractice = async (courseName: string) => {
    const source = practiceSource(entriesByCourse.get(courseName) ?? []);
    if (busy || !user || !source) return;
    const { signal } = lifetime.current;
    setGeneratingCourse(courseName);
    try {
      const generated = await generateQuiz(courseName, 5, "보통", source.markdown, signal, "객관식", source.exclude, false, "",
        "주어진 오답의 핵심 개념만 출제하세요. 기존 질문을 반복하지 말고 다른 예시와 상황으로 이해를 확인하세요.");
      if (signal.aborted) return;
      const normalize = (text: string) => text.toLowerCase().replace(/[\s.,:;?!]/g, '');
      const seen = new Set((entriesByCourse.get(courseName) ?? []).map(entry => normalize(entry.question)));
      const questions = generated.filter(q => {
        const key = normalize(q.question);
        if (!key || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0, 5);
      if (!questions.length) throw new Error("기존 문항과 겹쳐요. 새 문제를 다시 만들어 주세요.");
      const saved = await saveQuizSetToServer(courseName, {
        title: `${courseName} 취약 개념 연습`, difficulty: '보통', questionType: '객관식',
        materialIds: source.materialIds, questions, count: questions.length,
      }, user.id);
      if (!signal.aborted) navigate(pageRoutes["퀴즈 생성"], { state: { course: courseName, retryQuizSetId: saved.id } });
    } catch (err) {
      if (!signal.aborted) showToast(err instanceof Error ? err.message : "새 문제를 만들지 못했어요.", "error");
    } finally {
      if (!signal.aborted) setGeneratingCourse(null);
    }
  };
  const handleAnalyze = async (courseName: string) => {
    const entries = entriesByCourse.get(courseName) || [];
    if (!entries.length || busy || !user) return;
    const { signal } = lifetime.current;
    setAnalyzingCourse(courseName);
    try {
      const items: WrongAnalysisItem[] = entries.map(entry => ({
        question: entry.question,
        type: entry.type,
        studentAnswer: entry.studentAnswer != null ? String(entry.studentAnswer) : "미응답",
        correctAnswer: entry.correctAnswer != null ? String(entry.correctAnswer) : "정답 정보 없음",
        explanation: entry.feedback || entry.explanation,
        isCorrect: false,
      }));
      const analysis = await analyzeWrongAnswers(courseName, items);
      if (signal.aborted) return;
      await saveWrongAnswerAnalysisToServer(courseName, analysis, user.id);
      if (signal.aborted) return;
      setAnalyses(prev => new Map(prev).set(courseName, analysis));
      setExpandedAnalyses(prev => new Set(prev).add(courseName));
      showToast("오답 분석을 완료했습니다.", "success");
    } catch (err) {
      if (!signal.aborted) showToast(err instanceof Error ? err.message : "오답 분석에 실패했습니다.", "error");
    } finally {
      setAnalyzingCourse(null);
    }
  };

  return (
    <section className="review-notes workflow-stack" aria-labelledby="wrong-notes-heading">
      <Card className="workflow-surface workflow-panel workflow-stack">
        <header className="workflow-card-heading">
          <h2 id="wrong-notes-heading">오답 문항</h2>
          {!loading && !loadError && wrongEntries.length > 0 && <span className="workflow-meta">{courseNames.length}과목 · 오답 {wrongEntries.length}문항</span>}
        </header>

        {!loading && !loadError && courseNames.length > 0 && (
          <>
          <div className="review-course-filters" role="group" aria-label="오답 상태">
            {statuses.map(([id, label]) => <button type="button" key={id} disabled={busy} aria-pressed={id === status} onClick={() => setStatus(id)}>
              {label}<span className="review-filter-count">{byStatus[id].filter(entry => !filter || entry.courseName === filter).length}</span>
            </button>)}
          </div>
          {(courseNames.length > 1 || filter) && <div className="review-course-filters" role="group" aria-label="오답 과목 필터">
            {[ALL, ...courseNames].map(name => {
              const active = filter === name;
              return (
                <button type="button" key={name} aria-pressed={active} disabled={busy} onClick={() => setFilter(name)}>
                  {name || '전체'}<span className="review-filter-count">{name === ALL ? byStatus[status].length : entriesByCourse.get(name)?.length ?? 0}</span>
                </button>
              );
            })}
          </div>}
          </>
        )}

        {loading ? (
          <p className="workflow-muted" role="status">오답 문항을 불러오는 중…</p>
        ) : loadError ? (
          <div className="workflow-empty">
            <p role="alert">{loadError}</p>
            <button type="button" className="workflow-button" onClick={() => setLoadRetry(value => value + 1)}>다시 불러오기</button>
          </div>
        ) : wrongEntries.length === 0 ? (
          <div className="workflow-empty">
            <h3>{attempts.length ? '틀린 문항이 없어요' : '아직 풀어 본 퀴즈가 없어요'}</h3>
            <p className="workflow-muted">퀴즈를 채점하면 틀린 문항이 여기에 모여요.</p>
            <Link className="workflow-button workflow-primary" to="/">강의에서 퀴즈 선택하기</Link>
          </div>
        ) : visibleCourses.length === 0 ? (
          <div className="workflow-empty">
            <p className="workflow-muted">{status === 'open' ? '미해결 문항이 없어요.' : status === 'resolved' ? '해결한 문항이 없어요.' : '오늘 다시 확인할 문항이 없어요.'}</p>
            {filter && <button type="button" className="workflow-button" onClick={() => setFilter(ALL)}>전체 과목 보기</button>}
          </div>
        ) : null}
      </Card>
      {!loading && !loadError && visibleCourses.map(courseName => {
            const entries = entriesByCourse.get(courseName) || [];
            const pageKey = JSON.stringify([courseName, status]);
            const page = Math.min(retryPages[pageKey] || 0, Math.ceil(entries.length / RETRY_LIMIT) - 1);
            const offset = page * RETRY_LIMIT;
            const batch = entries.slice(offset, offset + RETRY_LIMIT);
            const setPage = (index: number) => setRetryPages(prev => ({ ...prev, [pageKey]: index }));
            const analysis = analyses.get(courseName);
            return (
              <section key={courseName} className="review-course" aria-label={`${courseName} 오답`}>
                <header className="review-course-heading">
                  <div className="review-course-title">
                    <h3>{courseName}</h3>
                    <span>{entries.length}문항</span>
                  </div>
                  <div className="review-course-actions">
                    <button
                      type="button"
                      className={visibleCourses.length === 1 ? "workflow-button workflow-primary" : "workflow-button"}
                      onClick={() => handleRetry(courseName, batch)}
                      disabled={busy}
                      aria-busy={retryingCourse === courseName}
                      aria-label={`${courseName} 오답 다시 풀기`}
                    >
                      {retryingCourse === courseName ? "준비 중…" : <>오답 다시 풀기 <span aria-hidden="true">→</span></>}
                    </button>
                    {status === 'open' && <>
                    <button type="button" className="workflow-button" disabled={busy || !practiceSource(entries)}
                      aria-busy={generatingCourse === courseName} onClick={() => handlePractice(courseName)}>
                      {generatingCourse === courseName ? '생성 중…' : '취약 개념 새 문제 만들기'}
                    </button>
                    <button
                      type="button"
                      className="workflow-button"
                      onClick={() => handleAnalyze(courseName)}
                      disabled={busy}
                      aria-busy={analyzingCourse === courseName}
                      aria-label={`${courseName} ${analysis ? "오답 다시 분석" : "오답 분석"}`}
                    >
                      {analyzingCourse === courseName ? "분석 중…" : analysis ? "다시 분석" : "오답 분석"}
                    </button>
                    </>}
                  </div>
                </header>

                {status !== 'due' && analysis && (
                  <details className="review-analysis" open={expandedAnalyses.has(courseName)} onToggle={event => {
                    const open = event.currentTarget.open;
                    setExpandedAnalyses(prev => {
                      if (prev.has(courseName) === open) return prev;
                      const next = new Set(prev);
                      if (open) next.add(courseName);
                      else next.delete(courseName);
                      return next;
                    });
                  }}>
                    <summary>과목 오답 분석</summary>
                    {analysis.summary && (
                      <p>{analysis.summary}</p>
                    )}
                    <dl className="review-analysis-points">
                      {analysis.weaknesses.length > 0 && (
                        <div><dt>취약점</dt><dd>{analysis.weaknesses.join(" / ")}</dd></div>
                      )}
                      {analysis.studyPoints.length > 0 && (
                        <div><dt>더 공부할 내용</dt><dd>{analysis.studyPoints.join(" / ")}</dd></div>
                      )}
                      {analysis.memorize.length > 0 && (
                        <div><dt>암기 포인트</dt><dd>{analysis.memorize.join(" / ")}</dd></div>
                      )}
                      {analysis.studyMethod && (
                        <div><dt>공부 방법</dt><dd>{analysis.studyMethod}</dd></div>
                      )}
                    </dl>
                  </details>
                )}

                {entries.length > RETRY_LIMIT && <nav aria-label={`${courseName} 다시 풀 범위`} className="workflow-surface workflow-actions review-range">
                  <button type="button" disabled={busy || !page} onClick={() => setPage(page - 1)}>이전</button>
                  <span className="workflow-muted" aria-live="polite">다시 풀 범위 {offset + 1}–{offset + batch.length} / {entries.length}</span>
                  <button type="button" disabled={busy || offset + batch.length >= entries.length} onClick={() => setPage(page + 1)}>다음</button>
                </nav>}
                <div className="review-question-list">
                  {batch.map((entry, index) => (
                    <Card key={entry.entryKey} className="review-question">
                      <div className="review-question-meta">
                        <span className="review-question-number">문항 {offset + index + 1}</span>
                        <span>{entry.type}</span>
                        <span>오답 {entry.mistakeCount}회</span>
                        {entry.resolved && <span className="workflow-badge">해결 완료</span>}
                        {entry.checkAt && <span>다시 확인 {new Date(entry.checkAt).toLocaleDateString('ko-KR')}</span>}
                      </div>
                      <h4><QuizText>{entry.question}</QuizText></h4>
                      {status !== 'due' && <>
                      <dl className="review-answer-comparison">
                        <div className="review-answer-student"><dt>{entry.resolved ? "이전 오답" : "내 답"}</dt><dd>{entry.studentAnswer ?? "미응답"}</dd></div>
                        <div className="review-answer-correct"><dt>정답</dt><dd>{entry.correctAnswer ?? "정답 정보 없음"}</dd></div>
                      </dl>
                      <div className="review-question-explanation">
                        <h5>해설</h5>
                        {entry.feedback && <p>{entry.feedback}</p>}
                        {entry.explanation && <div><QuizText>{entry.explanation}</QuizText></div>}
                        {!entry.feedback && !entry.explanation && <p>등록된 해설이 없습니다.</p>}
                        <div className="review-original-links">{wrongSourceLinks(entry).map(link =>
                          <Link key={link.url} className="workflow-link" to={link.url} target="_blank" rel="noopener noreferrer">{link.title} ↗</Link>
                        )}</div>
                      </div>
                      <div className="review-question-footer">
                        <SaveWrongCard {...entry} />
                        <QuizIssueLink attemptId={entry.attemptId} questionIndex={entry.questionIndex} />
                      </div>
                      </>}
                    </Card>
                  ))}
                </div>
              </section>
            );
      })}
    </section>
  );
}
