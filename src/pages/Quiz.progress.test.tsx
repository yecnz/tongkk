// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { QuizQuestion, SubjectiveGradeResult } from '../services/gpt';
import type { SavedQuizAttempt } from '../services/quizAttempts';
import { readQuizDraft, writeQuizDraft, type QuizDraft } from '../services/quizProgress';
import { syncPrivateSessionUser } from '../services/privateSession';

const mocks = vi.hoisted(() => ({ grade: vi.fn(), save: vi.fn(), tutorial: vi.fn(), sets: vi.fn(), attempts: vi.fn() }));
vi.mock('../AuthContext', () => ({ useAuth: () => ({ user: { id: 'alice' } }) }));
vi.mock('../TutorialContext', () => ({ useTutorial: () => ({ maybeShow: mocks.tutorial, activeKey: null }) }));
vi.mock('../components/TutorialHelpButton', () => ({ TutorialHelpButton: () => null }));
vi.mock('../components/BrandLogo', () => ({ default: () => null }));
vi.mock('./quiz/QuizText', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('../common', () => ({
  PINK: 'pink', CYAN: 'cyan', CARD_BACKGROUND: 'white', PAGE_BACKGROUND: 'white', BORDER_COLOR: 'gray', MUTED_SURFACE: 'gray',
  pageRoutes: { '대시보드': '/', '자료 요약': '/summary', '오답 노트': '/review' },
  SidebarIcon: () => null, Sidebar: () => null, useSidebarOpen: () => [false, () => undefined],
  Card: ({ children }: { children: ReactNode }) => h('div', null, children),
}));
vi.mock('../services/gpt', () => ({ gradeSubjectiveAnswer: mocks.grade, generateQuiz: vi.fn(), analyzeWrongAnswers: vi.fn() }));
vi.mock('../services/quizAttempts', () => ({ saveQuizAttemptToServer: mocks.save, loadQuizAttemptsFromServer: mocks.attempts }));
vi.mock('../services/quizSets', () => ({ loadQuizSetsFromServer: mocks.sets, saveQuizSetToServer: vi.fn() }));
vi.mock('../services/summaries', () => ({ loadSummariesFromServer: async () => [] }));
vi.mock('../services/materials', () => ({ loadCourseMaterialsFromServer: async () => [], getFileMaterialId: vi.fn(), appendCourseMaterials: vi.fn(), uploadCourseMaterialFile: vi.fn() }));
vi.mock('../services/pdfToMarkdown', () => ({ convertDocument: vi.fn() }));
vi.mock('../services/pdfPageCount', () => ({ getPdfPageCount: vi.fn() }));
vi.mock('../services/wrongAnswerAnalyses', () => ({ saveWrongAnswerAnalysisToServer: vi.fn() }));
vi.mock('../services/dashboardState', () => ({ saveResumePoint: vi.fn() }));
vi.mock('../components/ConversionStatus', () => ({ default: () => null }));
vi.mock('../components/useUploadScope', () => ({ useUploadScope: () => vi.fn(), UploadScopeChangedError: class extends Error {} }));
import Quiz from './Quiz';

const short: QuizQuestion = { id: 'short', type: '단답형', question: '기억한 용어는?', answerText: '인출', explanation: '기억에서 꺼냅니다.' };
const subjective: QuizQuestion = { id: 'subjective', type: '주관식', question: '원리를 설명하세요.', answerText: '시간 간격', explanation: '시간 간격을 둡니다.' };
const grade: SubjectiveGradeResult = { score: 100, isCorrect: true, feedback: '정확해요.', referenceAnswer: '시간 간격' };
let container: HTMLDivElement;
let root: Root;

function button(text: string) {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent?.trim() === text);
  expect(found, text).toBeTruthy(); return found!;
}
async function click(text: string) { await act(async () => button(text).click()); }
async function type(value: string) {
  await act(async () => {
    const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"])')!;
    const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function render(questions: QuizQuestion[] = [subjective]) {
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [{ pathname: '/quiz', state: { course: '과목', reviewOwnerId: 'alice', reviewQuestions: questions } }] }, h(Quiz))));
}
async function reload() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
}
function draft(extra: Partial<QuizDraft> = {}): QuizDraft {
  return { userId: 'alice', course: '과목', attemptId: 'attempt-1', phase: 'quiz', quizzes: [subjective], current: 0,
    answers: {}, answerDrafts: {}, subjectiveGrades: {}, questionType: '주관식', difficulty: '보통', examMode: false,
    remainingSeconds: null, quizStartedAt: Date.now(), finishedAt: null, timedOut: false,
    openedQuizTitle: '복원할 퀴즈', activeQuizSetId: null, selectedMaterialIds: [], savedAt: Date.now(), ...extra };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear(); syncPrivateSessionUser('alice'); vi.resetAllMocks();
  mocks.grade.mockResolvedValue(grade);
  mocks.sets.mockResolvedValue([]); mocks.attempts.mockResolvedValue([]);
  mocks.save.mockImplementation(async (_course: string, payload: Omit<SavedQuizAttempt, 'id' | 'createdAt'>, identity: { id: string }) => ({ ...payload, id: identity.id, createdAt: Date.now() }));
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('preserves separate unsubmitted answers across question navigation and reload', async () => {
  await render([short, subjective]); await type('첫 문항 초안'); await click('2'); await type('둘째 문항 초안'); await click('1');
  expect((container.querySelector('input:not([type])') as HTMLInputElement).value).toBe('첫 문항 초안');
  expect(readQuizDraft('alice')?.answerDrafts).toEqual({ short: '첫 문항 초안', subjective: '둘째 문항 초안' });
  await reload(); await click('이어서 풀기'); await click('2');
  expect(container.querySelector('textarea')?.value).toBe('둘째 문항 초안');
});

it('starts a fresh attempt for the requested dashboard set after the earlier draft is dismissed', async () => {
  writeQuizDraft(draft());
  mocks.sets.mockResolvedValue([{ id: 'set', title: '이전 퀴즈', questionType: '단답형', difficulty: '보통', count: 1, questions: [short], materialIds: [] }]);
  mocks.attempts.mockResolvedValue([{ quizSetId: 'set', scorePercent: 100, answers: [{ studentAnswer: '인출' }] }]);
  const state = { course: '과목', retryQuizSetId: 'set', fromDashboard: true };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [{ pathname: '/quiz', state }] }, h(Quiz))));
  expect(readQuizDraft('alice')?.attemptId).toBe('attempt-1');
  await click('지우기');
  expect(readQuizDraft('alice')).toMatchObject({ activeQuizSetId: 'set', answers: {}, phase: 'quiz' });
  expect(container.querySelector<HTMLInputElement>('input:not([type])')!.value).toBe('');
});

it('does not open or save a review passed through browser history by another user', async () => {
  const state = { course: '이전 사용자 과목', reviewOwnerId: 'bob', reviewQuestions: [short] };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [{ pathname: '/quiz', state }] }, h(Quiz))));
  expect(container.textContent).not.toContain(short.question);
  expect(readQuizDraft('alice')).toBeNull();
  expect(mocks.sets).not.toHaveBeenCalled();
});

it('saves source metadata and shuffled options with the correct answer index on a mixed review', async () => {
  const reviewSource = { materialIds: ['original'], quizSetId: 'older', questionIndex: 3 };
  await render([{ id: 'choice', version: 2, type: '객관식', question: '문제', explanation: '풀이', options: ['옳음', '틀림'], answer: 0, reviewSource }]);
  await click('결과 보기'); await click('미응답 포함 제출');
  const [saved] = mocks.save.mock.calls[0][1].answers;
  expect(saved).toMatchObject({ questionId: 'choice', questionVersion: 2, reviewSource });
  expect(saved.options[saved.answerIndex]).toBe('옳음');
});

it('records a submitted answer immediately and waits for its pending grade before saving once', async () => {
  let resolve!: (result: SubjectiveGradeResult) => void;
  mocks.grade.mockReturnValue(new Promise<SubjectiveGradeResult>(done => { resolve = done; }));
  await render(); await type('시간 간격을 둡니다'); await click('제출');
  const id = readQuizDraft('alice')!.attemptId;
  expect(readQuizDraft('alice')?.answers[0]).toBe('시간 간격을 둡니다');
  await click('결과 보기'); expect(mocks.save).not.toHaveBeenCalled();
  await act(async () => resolve(grade));
  expect(mocks.grade).toHaveBeenCalledTimes(1); expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0][2]).toEqual({ id, userId: 'alice' });
  expect(mocks.save.mock.calls[0][1].scorePercent).toBe(100); expect(readQuizDraft('alice')).toBeNull();
});

it('waits for the submitted grade when the exam timer expires', async () => {
  vi.useFakeTimers(); writeQuizDraft(draft({ examMode: true, remainingSeconds: 1 }));
  let resolve!: (result: SubjectiveGradeResult) => void;
  mocks.grade.mockReturnValue(new Promise<SubjectiveGradeResult>(done => { resolve = done; }));
  await render(); await click('이어서 풀기'); await type('시간 간격'); await click('제출');
  await act(async () => vi.advanceTimersByTimeAsync(1000));
  expect(container.textContent).toContain('시간이 종료되어'); expect(mocks.save).not.toHaveBeenCalled();
  await act(async () => resolve(grade));
  expect(mocks.save).toHaveBeenCalledTimes(1); expect(mocks.save.mock.calls[0][1]).toMatchObject({ timedOut: true, scorePercent: 100 });
});

it('keeps a failed result through reload and retries the same ID without grading again', async () => {
  mocks.save.mockRejectedValueOnce(new Error('연결 끊김')).mockRejectedValueOnce(new Error('아직 끊김'));
  await render([short]); await type('인출'); await click('결과 보기');
  const savedDraft = readQuizDraft('alice')!;
  expect(savedDraft.phase).toBe('result'); expect(button('저장 다시 시도')).toBeTruthy();
  await reload(); await click('결과 복구하기');
  expect(mocks.save.mock.calls[1][2].id).toBe(savedDraft.attemptId);
  await click('저장 다시 시도');
  expect(mocks.save).toHaveBeenCalledTimes(3);
  expect(mocks.save.mock.calls.map(call => call[2].id)).toEqual([savedDraft.attemptId, savedDraft.attemptId, savedDraft.attemptId]);
  expect(mocks.grade).not.toHaveBeenCalled(); expect(readQuizDraft('alice')).toBeNull();
});

it('can restore and retry a failed save after returning to settings without reloading', async () => {
  writeQuizDraft(draft({ quizzes: [short], questionType: '단답형' }));
  mocks.save.mockRejectedValueOnce(new Error('연결 끊김'));
  await render(); await click('이어서 풀기'); await type('인출'); await click('결과 보기');
  await click('← 돌아가기'); await click('결과 복구하기');
  expect(mocks.save).toHaveBeenCalledTimes(2);
  expect(mocks.save.mock.calls.map(call => call[2].id)).toEqual(['attempt-1', 'attempt-1']);
  expect(readQuizDraft('alice')).toBeNull();
});

it('submits unfinished written text when a restored timer has already reached zero', async () => {
  writeQuizDraft(draft({ quizzes: [short], questionType: '단답형', examMode: true, remainingSeconds: 0,
    answerDrafts: { short: '인출' } }));
  await render(); await click('이어서 풀기');
  expect(mocks.save).toHaveBeenCalledTimes(1);
  expect(mocks.save.mock.calls[0][1]).toMatchObject({ timedOut: true, scorePercent: 100 });
});

it('keeps a failed grading attempt recoverable and never saves it as a wrong answer', async () => {
  mocks.grade.mockRejectedValueOnce(new Error('채점 서버 연결 실패'));
  await render(); await type('시간 간격'); await click('결과 보기');
  expect(readQuizDraft('alice')?.phase).toBe('finishing'); expect(mocks.save).not.toHaveBeenCalled();
  await reload(); await click('결과 복구하기');
  expect(mocks.save).toHaveBeenCalledTimes(1); expect(mocks.save.mock.calls[0][1].scorePercent).toBe(100);
});

it('cancels the unanswered confirmation without submitting and submits only with the explicit action', async () => {
  await render([short]); await click('결과 보기');
  expect(container.querySelector('dialog')?.open).toBe(true);
  await click('계속 풀기'); expect(container.querySelector('dialog')).toBeNull(); expect(mocks.save).not.toHaveBeenCalled();
  await click('결과 보기'); await click('미응답 포함 제출');
  expect(mocks.save).toHaveBeenCalledTimes(1); expect(mocks.save.mock.calls[0][1].answers[0].studentAnswer).toBeNull();
});
