// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Dday, Plan } from '../services/studyPlanner';

const mocks = vi.hoisted(() => ({
  auth: { user: null as { id: string } | null },
  courses: { courses: [] as string[], courseRecords: [] as { id: string; name: string }[], hasLoadedCourses: true, addCourse: vi.fn(), renameCourse: vi.fn(), deleteCourse: vi.fn() },
  ddays: [] as Dday[], save: vi.fn(), attempts: vi.fn(), progress: vi.fn(),
  requireAuth: vi.fn(), ready: vi.fn(), toast: vi.fn(),
  summaries: vi.fn(), materialCount: vi.fn(), summaryCount: vi.fn(), quizCount: vi.fn(),
  plans: [] as Plan[], countDue: vi.fn(),
}));
vi.mock('../AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('../CourseContext', () => ({ useCourses: () => mocks.courses }));
vi.mock('../AuthGateContext', () => ({ useAuthGate: () => ({ requireAuth: mocks.requireAuth }) }));
vi.mock('../TutorialContext', () => ({ useTutorial: () => ({ ready: mocks.ready, open: vi.fn() }), useTutorialHelp: () => vi.fn() }));
vi.mock('../SampleDemoContext', () => ({ useSampleDemo: () => ({ openSampleDemo: vi.fn() }) }));
vi.mock('../ToastContext', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../services/dashboardState', () => ({
  loadDashboardState: async (key: string, fallback: unknown) => key === 'plans' ? mocks.plans : key === 'ddays' ? mocks.ddays : fallback,
  saveDashboardState: mocks.save,
}));
vi.mock('../services/flashcards', () => ({ countDueFlashcards: mocks.countDue }));
vi.mock('../services/materials', async importOriginal => ({
  ...await importOriginal<typeof import('../services/materials')>(), countCourseMaterialsFromServer: mocks.materialCount,
  loadCourseMaterialsFromServer: async () => [],
}));
vi.mock('../services/summaries', async importOriginal => ({
  ...await importOriginal<typeof import('../services/summaries')>(), loadSummariesFromServer: mocks.summaries, countSummariesFromServer: mocks.summaryCount,
}));
vi.mock('../services/quizSets', async importOriginal => ({
  ...await importOriginal<typeof import('../services/quizSets')>(), countQuizSetsFromServer: mocks.quizCount,
  loadQuizSetsFromServer: async () => [],
}));
vi.mock('../services/quizAttempts', () => ({ loadQuizAttemptsFromServer: mocks.attempts }));
vi.mock('../services/materialProgress', () => ({ loadMaterialProgress: mocks.progress }));
vi.mock('../features/review/LearningBriefing', () => ({ default: () => null }));
vi.mock('../features/review/LearningRecommendations', () => ({ default: () => null }));
import Dashboard from './Dashboard';

let root: Root, container: HTMLDivElement;
function Destination() {
  const location = useLocation();
  return h('output', null, JSON.stringify({ path: location.pathname + location.search, state: location.state }));
}
async function render() {
  await act(async () => root.render(h(MemoryRouter, null, h(Routes, null,
    h(Route, { path: '/', element: h(Dashboard) }),
    h(Route, { path: '/summary', element: h(Destination) }),
    h(Route, { path: '/review', element: h(Destination) }),
  ))));
}
function reviewButton() {
  return Array.from(container.querySelectorAll('button')).find(button => button.textContent === '자료 복습하기')!;
}
function destination() {
  return JSON.parse(container.querySelector('output')!.textContent!);
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.clearAllMocks();
  mocks.auth.user = null;
  mocks.courses.courses = [];
  mocks.courses.courseRecords = [];
  mocks.ddays = [];
  mocks.save.mockResolvedValue(undefined);
  mocks.progress.mockResolvedValue({ materials: [], limited: false });
  mocks.attempts.mockReset().mockResolvedValue([]);
  mocks.courses.hasLoadedCourses = true;
  mocks.plans = [];
  mocks.countDue.mockReset().mockResolvedValue(0);
  mocks.requireAuth.mockImplementation(() => Boolean(mocks.auth.user));
  mocks.summaries.mockReset().mockResolvedValue([]);
  mocks.materialCount.mockReset().mockResolvedValue(0);
  mocks.summaryCount.mockReset().mockResolvedValue(0);
  mocks.quizCount.mockReset().mockResolvedValue(0);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('links an exam to the selected course ID and opens the matching unresolved questions', async () => {
  mocks.auth.user = { id: 'u' };
  mocks.courses.courses = ['운영체제', '자료구조'];
  mocks.courses.courseRecords = [{ id: 'os', name: '운영체제' }, { id: 'ds', name: '자료구조' }];
  mocks.ddays = [{ id: 'd', type: 'exam', date: '2099-07-01', subj: '기말고사', courseId: 'os' }];
  mocks.attempts.mockImplementation(async (name: string) => name === '자료구조' ? [
    { id: 'q', createdAt: 1, materialIds: [], count: 1, correctCount: 0, answers: [{ question: '트리의 높이는?', isCorrect: false }] },
  ] : []);
  await render();
  expect(mocks.progress).not.toHaveBeenCalled();
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-controls="exam-content"]')!.click());
  const select = container.querySelector<HTMLButtonElement>('[aria-label="시험 대비 강의"]')!;
  expect(select.textContent).toContain('운영체제');
  await act(async () => select.click());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(el => el.textContent?.includes('자료구조'));
  await act(async () => option!.click());
  expect(mocks.save).toHaveBeenCalledWith('ddays', [{ ...mocks.ddays[0], courseId: 'ds' }]);
  expect(container.querySelector('#exam-content')!.textContent).toContain('트리의 높이는?');
  await act(async () => container.querySelector<HTMLAnchorElement>('#exam-content a.workflow-primary')!.click());
  expect(destination().path).toBe('/review?' + new URLSearchParams({ tab: 'wrong', course: '자료구조' }));
});

it('keeps both review entries available on first launch and guides guests to login', async () => {
  await render();
  expect(container.querySelector('a[href="/review?tab=wrong"]')?.textContent).toBe('오답 문항 보기');
  expect(mocks.countDue).not.toHaveBeenCalled();
  expect(reviewButton().disabled).toBe(false);
  await act(async () => reviewButton().click());
  expect(mocks.requireAuth).toHaveBeenCalledWith('자료를 복습하려면 로그인이 필요해요');
  expect(mocks.summaries).not.toHaveBeenCalled();
});

it('opens the wrong questions for the course named in a study plan', async () => {
  mocks.auth.user = { id: 'u' };
  mocks.courses.courses = ['운영체제', '자료 구조'];
  mocks.plans = [{ text: '큐 복습', done: false, course: '자료 구조', action: 'review_wrong' }];
  await render();
  await act(async () => container.querySelector<HTMLButtonElement>('button[title="오답 문항 보기"]')!.click());
  const target = new URL(destination().path, 'https://example.org');
  expect(target.pathname).toBe('/review');
  expect(target.searchParams.get('tab')).toBe('wrong');
  expect(target.searchParams.get('course')).toBe('자료 구조');
});

it('offers all study tools and shows the signed-in user’s pending card count', async () => {
  mocks.auth.user = { id: 'u' };
  mocks.countDue.mockResolvedValue(3);
  await render();
  const tools = container.querySelector('nav[aria-labelledby="study-tools-heading"]')!;
  expect(tools.querySelector('a[href="/learn"]')?.textContent).toContain('설명 학습');
  expect(tools.querySelector('a[href="/flashcards"]')?.textContent).toContain('지금 복습할 카드 3개');
  expect(tools.querySelector('a[href="/study-paths"]')?.textContent).toContain('학습 코스');
});

it('opens course creation when a signed-in user has no courses', async () => {
  mocks.auth.user = { id: 'u' };
  await render();
  await act(async () => reviewButton().click());
  expect(container.querySelector('input[aria-label="과목명"]')).toBeTruthy();
  expect(mocks.summaries).not.toHaveBeenCalled();
});

it.each(['loading', 'empty', 'error'])('opens an existing course while material counts are %s', async status => {
  mocks.auth.user = { id: 'u' };
  mocks.courses.courses = ['운영체제'];
  if (status === 'loading') mocks.materialCount.mockImplementation(() => new Promise(() => {}));
  if (status === 'error') mocks.materialCount.mockRejectedValue(new Error('offline'));
  await render();
  expect(reviewButton().disabled).toBe(false);
  await act(async () => reviewButton().click());
  expect(destination()).toEqual({ path: '/summary', state: { selectedCourse: '운영체제', fromDashboard: true } });
});

it('keeps the latest summary shortcut when review materials exist', async () => {
  mocks.auth.user = { id: 'u' };
  mocks.courses.courses = ['운영체제', '자료구조'];
  mocks.summaryCount.mockImplementation(async (course: string) => course === '자료구조' ? 2 : 0);
  mocks.summaries.mockResolvedValue([
    { createdAt: 100, materialIds: ['old-material'] },
    { createdAt: 200, materialIds: ['latest-material'] },
  ]);
  await render();
  await act(async () => reviewButton().click());
  expect(mocks.summaries).toHaveBeenCalledWith('자료구조');
  expect(destination().state).toMatchObject({ selectedCourse: '자료구조', materialId: 'latest-material', viewMaterial: true, materialDetailTab: 'summary' });
});

it('blocks repeated clicks only while a summary lookup is pending', async () => {
  mocks.auth.user = { id: 'u' };
  mocks.courses.courses = ['운영체제'];
  let finish!: (value: never[]) => void;
  mocks.summaries.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  await render();
  await act(async () => reviewButton().click());
  expect(container.querySelector<HTMLButtonElement>('button[aria-busy="true"]')?.disabled).toBe(true);
  expect(mocks.summaries).toHaveBeenCalledTimes(1);
  await act(async () => finish([]));
  expect(destination().path).toBe('/summary');
});
