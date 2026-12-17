// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ generate: vi.fn(), save: vi.fn(), attempts: vi.fn(), sets: vi.fn(), toast: vi.fn() }));
vi.mock('../AuthContext', () => ({ useAuth: () => ({ user: { id: 'alice' } }) }));
vi.mock('../ToastContext', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../common', () => ({
  pageRoutes: { '퀴즈 생성': '/quiz' }, Card: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('./quiz/QuizText', () => ({ default: ({ children }: { children: ReactNode }) => children }));
vi.mock('../features/flashcards/SaveWrongCard', () => ({ default: () => null }));
vi.mock('../features/review/QuizIssueLink', () => ({ default: () => null }));
vi.mock('../services/quizAttempts', () => ({ loadAllQuizAttemptsFromServer: mocks.attempts }));
vi.mock('../services/quizSets', () => ({ loadQuizSetsFromServer: mocks.sets, saveQuizSetToServer: mocks.save }));
vi.mock('../services/wrongAnswerAnalyses', () => ({ loadAllWrongAnswerAnalysesFromServer: async () => new Map() }));
vi.mock('../services/gpt', () => ({ generateQuiz: mocks.generate }));
import ReviewNotes from './ReviewNotes';

const answer = { questionId: 'one', type: '객관식', question: '퀴즈 질문', studentAnswer: '나의 답', correctAnswer: '정답',
  answerIndex: 1, options: ['나의 답', '정답'], explanation: '해설 p.8', isCorrect: false };
const attempt = { id: 'first', courseName: '자료 구조', materialIds: ['file'], quizSetId: 'set', answers: [answer], createdAt: 1 };
let root: Root;
let container: HTMLDivElement;
function Destination() { return <output>{JSON.stringify(useLocation().state)}</output>; }
async function click(prefix: string) {
  const item = [...container.querySelectorAll('button')].find(button => button.textContent?.startsWith(prefix));
  expect(item, prefix).toBeDefined();
  await act(async () => item!.click());
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.attempts.mockResolvedValue([
    attempt, { ...attempt, id: 'second', createdAt: 2, answers: [{ ...answer, questionId: 'two', explanation: '다른 문항의 해설' }] },
    { ...attempt, id: 'third', createdAt: 3, answers: [{ ...answer, questionId: 'two', isCorrect: true }] },
  ]);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(<MemoryRouter initialEntries={['/review?tab=wrong']}>
    <Routes>
      <Route path="/review" element={<ReviewNotes />} />
      <Route path="/quiz" element={<Destination />} />
    </Routes>
  </MemoryRouter>));
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('keeps resolved and open answers separate and sends only the selected questions to retry', async () => {
  expect(container.textContent).toContain('해설 p.8');
  expect(container.textContent).not.toContain('다른 문항의 해설');
  expect(container.querySelector('a[target="_blank"]')?.getAttribute('href')).toContain('page=8');
  await click('해결 완료');
  expect(container.textContent).toContain('다른 문항의 해설');
  await click('오답 다시 풀기');
  const state = JSON.parse(container.querySelector('output')!.textContent!);
  expect(state.reviewQuestions).toHaveLength(1);
  expect(state.reviewOwnerId).toBe('alice');
  expect(state.reviewQuestions[0]).toMatchObject({ id: 'two', answer: 1, options: ['나의 답', '정답'] });
  expect(mocks.generate).not.toHaveBeenCalled();
  expect(mocks.sets).not.toHaveBeenCalled();
});

it('only requests fresh practice after a click and opens the saved set, excluding duplicate prompts', async () => {
  mocks.generate.mockResolvedValue([{ question: answer.question }, { question: '다른 예시로 풀기' }]);
  mocks.save.mockResolvedValue({ id: 'fresh' });
  expect(mocks.generate).not.toHaveBeenCalled();
  await click('취약 개념 새 문제 만들기');
  expect(mocks.generate.mock.calls[0][3]).toContain('해설 p.8');
  expect(mocks.generate.mock.calls[0][3]).not.toContain('다른 문항의 해설');
  expect(mocks.save).toHaveBeenCalledWith('자료 구조', expect.objectContaining({ count: 1, materialIds: ['file'] }), 'alice');
  expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual({ course: '자료 구조', retryQuizSetId: 'fresh' });
});

it('does not reveal past answers before a delayed check', async () => {
  await click('다시 확인');
  expect(container.textContent).toContain('퀴즈 질문');
  expect(container.textContent).not.toContain('다른 문항의 해설');
  expect(container.textContent).not.toContain('나의 답');
});

it('paginates large sets to fit the database limit and retries only the visible batch', async () => {
  mocks.attempts.mockResolvedValue([{ ...attempt, answers: Array.from({ length: 31 }, (_, i) => ({ ...answer, questionId: String(i) })) }]);
  await act(async () => root.render(<MemoryRouter key="many"><Routes>
    <Route path="/" element={<ReviewNotes />} />
    <Route path="/quiz" element={<Destination />} />
  </Routes></MemoryRouter>));
  expect(container.querySelectorAll('h4')).toHaveLength(30);
  await click('다음');
  expect(container.querySelectorAll('h4')).toHaveLength(1);
  await click('오답 다시 풀기');
  const state = JSON.parse(container.querySelector('output')!.textContent!);
  expect(state.reviewQuestions).toHaveLength(1);
  expect(state.reviewQuestions[0].id).toBe('30');
});
