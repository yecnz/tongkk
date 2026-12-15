// @vitest-environment jsdom
import { act, createElement as h, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ load: vi.fn(), rate: vi.fn(), generate: vi.fn(), save: vi.fn() }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' } }) }));
vi.mock('../learningSession/LearningLayout', () => ({ default: ({ children }: PropsWithChildren) => children }));
vi.mock('../learningSession/navigation', () => ({ useLearningNavigation: () => ({ beforeLeaveRef: { current: null }, go: vi.fn() }) }));
vi.mock('../../services/courses', () => ({ fetchCourses: async () => [{ id: 'course', name: '운영체제' }] }));
vi.mock('../../services/materials', () => ({ loadCourseMaterialsFromServer: async () => [] }));
vi.mock('../../services/flashcards', async importOriginal => ({ ...await importOriginal<object>(), loadFlashcards: mocks.load, rateFlashcard: mocks.rate, generateFlashcards: mocks.generate, saveFlashcard: mocks.save }));
import Flashcards from './Flashcards';
let root: Root, container: HTMLDivElement;
const card = { id: 'card', course_id: 'course', front: '인출 질문', back: '숨겨진 정답', due_at: '2026-01-01T00:00:00Z', revision: 0, reviews: 0 };
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.clearAllMocks();
  mocks.load.mockResolvedValue([card]);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
async function render(path = '/flashcards') { await act(async () => root.render(h(MemoryRouter, { initialEntries: [path] }, h(Flashcards)))); }
async function click(label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(item => item.textContent === label);
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}
it('offers creation on first use without sending the learner back to an unrelated page', async () => {
  mocks.load.mockResolvedValue([]);
  await render();
  expect(container.querySelector('a[href="/review?tab=today"]')).toBeNull();
  const start = container.querySelector<HTMLButtonElement>('button.workflow-primary')!;
  expect(start.textContent).toBe('카드 만들기');
  await act(async () => start.click());
  expect(container.querySelector('button[aria-pressed="true"]')?.textContent).toBe('카드 만들기');
  expect(container.textContent).toContain('직접 카드 추가');
});
it('keeps the review return link available when the selected card is no longer due', async () => {
  mocks.load.mockResolvedValue([{ ...card, due_at: '2099-01-01T00:00:00Z' }]);
  await render('/flashcards?card=card&from=today');
  expect(container.textContent).toContain('지금 복습할 카드를 모두 확인했어요');
  expect(container.querySelector('a[href="/review?tab=today"]')).not.toBeNull();
  expect(container.textContent).not.toContain('첫 암기 카드를 만들어 보세요');
});
it('requires recall before showing the answer and records the selected rating', async () => {
  mocks.rate.mockResolvedValue({ ...card, revision: 1, due_at: '2099-01-01T00:00:00Z' });
  await render(); expect(container.textContent).not.toContain('숨겨진 정답');
  const studyCard = container.querySelector('article[aria-label="질문 카드"]');
  expect(studyCard).not.toBeNull();
  expect(container.querySelector('.flashcard-assessment')).toBeNull();
  await click('답 확인하기'); expect(container.textContent).toContain('숨겨진 정답');
  expect(container.querySelector('article[aria-label="답 카드"]')).toBe(studyCard);
  expect(studyCard?.getAttribute('data-side')).toBe('answer');
  const question = studyCard?.querySelector('.flashcard-face'), answer = studyCard?.querySelector('[role="region"][aria-label="답"]');
  expect(question?.textContent).toContain('인출 질문');
  expect(question?.nextElementSibling).toBe(answer);
  expect(document.activeElement).toBe(answer);
  expect(studyCard?.contains(container.querySelector('.flashcard-ratings'))).toBe(false);
  expect(container.querySelector('[role="status"]')?.textContent).toBe('답을 공개했어요.');
  await click('알겠음');
  expect(mocks.rate).toHaveBeenCalledWith(card, 'good', expect.any(String));
  expect(container.textContent).toContain('지금 복습할 카드를 모두 확인했어요');
});

it('starts the card selected from the unified review list and keeps the answer hidden', async () => {
  mocks.load.mockResolvedValue([card, { ...card, id: 'selected', front: '선택한 암기 질문', back: '선택한 카드 정답' }]);
  await render('/flashcards?card=selected&from=today');
  const study = container.querySelector('[aria-label="질문 카드"]')!;
  expect(study.textContent).toContain('선택한 암기 질문');
  expect(study.textContent).not.toContain('인출 질문');
  expect(container.textContent).not.toContain('선택한 카드 정답');
  expect(container.querySelector('a[href="/review?tab=today"]')).not.toBeNull();
});
it('retries a lost response with the same request key and rating', async () => {
  mocks.rate.mockRejectedValueOnce(new Error('연결 끊김')).mockResolvedValueOnce({ ...card, due_at: '2099-01-01T00:00:00Z' });
  await render(); await click('답 확인하기'); await click('어려움');
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('연결 끊김');
  expect(Array.from(container.querySelectorAll('button')).find(item => item.textContent === '쉬움')?.disabled).toBe(true);
  await click('어려움 · 다시 저장');
  expect(mocks.rate.mock.calls[0]).toEqual(mocks.rate.mock.calls[1]);
});
it('makes a new question hidden after rating the previous card', async () => {
  mocks.load.mockResolvedValue([card, { ...card, id: 'second', front: '다음 질문', back: '두번째 답' }]);
  mocks.rate.mockResolvedValue({ ...card, due_at: '2099-01-01T00:00:00Z' });
  await render(); await click('답 확인하기'); await click('쉬움');
  expect(container.textContent).toContain('다음 질문');
  expect(container.textContent).not.toContain('두번째 답');
  expect(container.querySelector('article[aria-label="질문 카드"]')?.getAttribute('data-side')).toBe('question');
  expect(container.querySelector('[role="region"][aria-label="답"]')).toBeNull();
});
