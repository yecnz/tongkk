// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ reviews: vi.fn(), flashcards: vi.fn(), attempts: vi.fn() }));
vi.mock('../../services/quizAttempts', () => ({ loadAllQuizAttemptsFromServer: mocks.attempts }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('../../services/reviews', async original => ({ ...await original<typeof import('../../services/reviews')>(), reviewRequest: mocks.reviews }));
vi.mock('../../services/flashcards', async original => ({ ...await original<typeof import('../../services/flashcards')>(), loadFlashcards: mocks.flashcards }));
vi.mock('../learningSession/LearningLink', () => ({ default: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => <a href={to} className={className}>{children}</a> }));
import ReviewQueue from './ReviewQueue';
import ReviewNextStep from './ReviewNextStep';
let root: Root, container: HTMLDivElement;
const explanation = { id: 'explain', concept_id: 'concept', title: '설명할 개념', due_at: '2020-01-02T00:00:00Z', source_changed: false, interval_days: 1, successful_reviews: 0 };
const card = { id: 'memorize', front: '암기할 질문', back: '공개하면 안 되는 카드 정답', due_at: '2020-01-01T00:00:00Z' };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); mocks.reviews.mockReset(); mocks.flashcards.mockReset();
  mocks.attempts.mockReset().mockResolvedValue([]);
  mocks.reviews.mockResolvedValue({ cards: [explanation] }); mocks.flashcards.mockResolvedValue([card, { ...card, id: 'future', due_at: '2099-01-01T00:00:00Z' }]);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('combines due explanation and memorization tasks in order without revealing card answers', async () => {
  await act(async () => root.render(<MemoryRouter><ReviewQueue includeFlashcards /></MemoryRouter>));
  expect(container.textContent).toContain('설명 복습 1개 · 암기 카드 1개');
  expect(container.textContent).not.toContain(card.back);
  const links = [...container.querySelectorAll<HTMLAnchorElement>('article a.workflow-button')];
  expect(links.map(link => link.getAttribute('href'))).toEqual(['/flashcards?card=memorize&from=today', '/learn/review/explain']);
  expect(container.querySelectorAll('a.workflow-primary')).toHaveLength(1);
  expect(container.querySelector('a.workflow-primary')).toBe(links[0]);
});
it('expands long queues in batches and keeps one primary action', async () => {
  mocks.flashcards.mockResolvedValue(Array.from({ length: 11 }, (_, i) => ({ ...card, id: String(i) })));
  await act(async () => root.render(<MemoryRouter><ReviewQueue includeFlashcards /></MemoryRouter>));
  expect(container.querySelectorAll('article')).toHaveLength(10);
  const more = [...container.querySelectorAll('button')].find(button => button.textContent === '복습 2개 더 보기');
  await act(async () => more!.click());
  expect(container.querySelectorAll('article')).toHaveLength(12);
  expect(container.querySelectorAll('a.workflow-primary')).toHaveLength(1);
  expect(container.textContent).not.toContain('더 보기');
});
it('distinguishes an empty review queue from failed requests', async () => {
  mocks.reviews.mockResolvedValue({ cards: [] });
  mocks.flashcards.mockRejectedValueOnce(new Error('연결 실패')).mockResolvedValue([]);
  await act(async () => root.render(<MemoryRouter><ReviewQueue includeFlashcards /></MemoryRouter>));
  expect(container.querySelector('[role="alert"]')).not.toBeNull();
  expect(container.textContent).not.toContain('지금 복습할 내용이 없어요');
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '다시 불러오기')!.click());
  expect(container.textContent).toContain('지금 복습할 내용이 없어요');
  expect(container.querySelector('a.workflow-primary')?.getAttribute('href')).toBe('/learn');
  expect(container.querySelector('a[href="/flashcards?from=today"]')).not.toBeNull();
});
it('returns a resolved question to the queue after three days without revealing answers', async () => {
  mocks.reviews.mockResolvedValue({ cards: [] });
  mocks.flashcards.mockResolvedValue([]);
  mocks.attempts.mockResolvedValue([false, true].map((isCorrect, i) => ({
    id: String(i), courseName: '과목', materialIds: [], createdAt: i + 1,
    answers: [{ questionId: 'question', isCorrect, correctAnswer: '숨긴 답' }],
  })));
  await act(async () => root.render(<MemoryRouter><ReviewQueue includeFlashcards /></MemoryRouter>));
  expect(container.textContent).not.toContain('숨긴 답');
  expect(container.textContent).not.toContain('지금 복습할 내용이 없어요');
  expect(container.querySelector('a.workflow-primary')?.getAttribute('href')).toBe('/review?tab=wrong&status=due');
});
it('keeps flashcards usable when explanation review loading fails and retries both lists', async () => {
  mocks.reviews.mockRejectedValueOnce(new Error('설명 목록 연결 실패'));
  await act(async () => root.render(<MemoryRouter><ReviewQueue includeFlashcards /></MemoryRouter>));
  expect(container.textContent).toContain('설명 목록 연결 실패');
  expect(container.querySelector('article a.workflow-primary')?.getAttribute('href')).toBe('/flashcards?card=memorize&from=today');
  await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === '다시 불러오기')!.click());
  expect(container.textContent).toContain('설명할 개념');
  expect(container.textContent).not.toContain('설명 목록 연결 실패');
});
it('offers the next eligible task after completion and always links back to today’s reviews', async () => {
  mocks.reviews.mockResolvedValue({ cards: [explanation, { ...explanation, id: 'stale', source_changed: true }] });
  await act(async () => root.render(<ReviewNextStep reviewId="explain" />));
  expect(container.querySelector('a.primary')?.getAttribute('href')).toBe('/flashcards?card=memorize&from=today');
  expect(container.textContent).toContain('다음 암기 카드');
  expect(container.querySelector('a[href="/review?tab=today"]')).not.toBeNull();
});
it('keeps the return action available if both next-task sources fail', async () => {
  mocks.reviews.mockRejectedValue(new Error('연결 실패')); mocks.flashcards.mockRejectedValue(new Error('연결 실패'));
  await act(async () => root.render(<ReviewNextStep reviewId="explain" />));
  expect(container.querySelector('a.primary')?.getAttribute('href')).toBe('/review?tab=today');
});
