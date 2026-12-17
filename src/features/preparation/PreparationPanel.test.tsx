// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ owner: 'alice', courses: vi.fn(), scopes: vi.fn(), request: vi.fn(), applied: vi.fn() }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: mocks.owner } }) }));
vi.mock('../../common', () => ({ Card: ({ children }: { children: ReactNode }) => h('div', null, children) }));
vi.mock('../../services/courses', () => ({ fetchCourses: mocks.courses }));
vi.mock('../../services/learningSessions', () => ({ learningRequest: mocks.scopes }));
vi.mock('../../services/workflow', async original => ({ ...await original<typeof import('../../services/workflow')>(), workflowRequest: mocks.request }));
vi.mock('../../services/supabase', () => ({ requireSupabaseUser: async () => ({ id: mocks.owner }) }));
vi.mock('../../services/summaries', () => ({ invalidateSummariesCache: vi.fn() }));
vi.mock('../../services/quizSets', () => ({ invalidateQuizSetsCache: vi.fn() }));
import PreparationPanel from './PreparationPanel';
import { WorkflowError } from '../../services/workflow';
import type { Preparation } from '../../services/preparation';
let container: HTMLDivElement;
let root: Root;
let rows: Preparation[];
const scopes = () => ({ material_name: '자료', source_hash: 'hash', total_chars: 200, max_chars: 12000,
  units: [{ id: 'p1', label: '1페이지', page: 1, chars: 100 }, { id: 'p2', label: '2페이지', page: 2, chars: 100 }] });
const prepared = (extra: Partial<Preparation> = {}): Preparation => ({ id: 'request', course_id: 'course-id', material_id: 'material', pages: '', source_changed: false, artifacts: [], ...extra });
const artifact = (status: 'ready' | 'applied' = 'ready'): Preparation['artifacts'][number] => ({ id: 'artifact', kind: 'pack', status, generation: 1, error_code: null, applied_id: status === 'applied' ? 'pack-id' : null, preview: { concepts: ['준비한 개념'] } });
function button(text: string) {
  const found = [...container.querySelectorAll('button')].find(item => item.textContent === text);
  expect(found, text).toBeTruthy(); return found!;
}
async function click(text: string) { await act(async () => button(text).click()); }
function pageRangeInput() {
  const label = [...container.querySelectorAll('label')].find(item => item.textContent === '페이지 범위');
  expect(label?.control).toBeInstanceOf(HTMLInputElement);
  return label!.control as HTMLInputElement;
}
async function range(value: string) {
  await act(async () => {
    const input = pageRangeInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function render(materialId = 'material') {
  await act(async () => root.render(h(MemoryRouter, null, h(PreparationPanel, { course: '강의', materialId, onApplied: mocks.applied }))));
}
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.resetAllMocks(); localStorage.clear(); sessionStorage.clear(); mocks.owner = 'alice'; rows = [];
  mocks.courses.mockResolvedValue([{ id: 'course-id', name: '강의' }]); mocks.scopes.mockResolvedValue(scopes());
  mocks.request.mockImplementation(async (path: string, method: string, body?: { id: string }) => {
    if (method === 'POST') return prepared({ id: body?.id || 'request' });
    if (path.startsWith('/preparation-requests?')) return { requests: rows };
    throw new WorkflowError('찾을 수 없음', 404);
  });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

it('restores an ambiguous request after reload and retries its exact ID, body and course', async () => {
  let first = true;
  mocks.request.mockImplementation(async (path: string, method: string, body?: { id: string }) => {
    if (method === 'POST') { if (first) { first = false; throw new TypeError('연결 끊김'); } return prepared({ id: body!.id }); }
    if (path.startsWith('/preparation-requests?')) return { requests: [] };
    throw new WorkflowError('찾을 수 없음', 404);
  });
  await render(); await range('1'); await click('선택한 학습 자료 준비');
  const firstBody = mocks.request.mock.calls.find(call => call[1] === 'POST')![2];
  expect(pageRangeInput().disabled).toBe(true);
  expect(localStorage.length).toBe(1);
  await act(async () => root.unmount()); root = createRoot(container);
  mocks.courses.mockResolvedValue([{ id: 'changed-course-id', name: '강의' }]);
  await render(); expect(pageRangeInput().value).toBe('1');
  await click('이전 준비 요청 결과 확인');
  const posts = mocks.request.mock.calls.filter(call => call[1] === 'POST');
  expect(posts).toHaveLength(2); expect(posts[1][2]).toEqual(firstBody); expect(localStorage.length).toBe(0);
});

it('retrieves an accepted pending request without creating it again', async () => {
  const key = `tongkk:preparation:${JSON.stringify(['alice', '강의', 'material'])}`;
  localStorage.setItem(key, JSON.stringify({ id: 'existing', courseId: 'course-id', kinds: ['pack'], pages: '전체', regenerate: true }));
  mocks.request.mockImplementation(async (path: string) => path === '/preparation-requests/existing'
    ? prepared({ id: 'existing' }) : { requests: [] });
  await render(); await click('이전 준비 요청 결과 확인');
  expect(mocks.request.mock.calls.filter(call => call[1] === 'POST')).toHaveLength(0);
  expect(localStorage.getItem(key)).toBeNull();
});

it('does not discard an ambiguous request when its recovery lookup is rejected', async () => {
  const key = `tongkk:preparation:${JSON.stringify(['alice', '강의', 'material'])}`;
  const pending = JSON.stringify({ id: 'existing', courseId: 'course-id', kinds: ['pack'], pages: '', regenerate: true });
  localStorage.setItem(key, pending);
  mocks.request.mockImplementation(async (path: string) => {
    if (path === '/preparation-requests/existing') throw new WorkflowError('다시 로그인해 주세요', 401);
    return { requests: [] };
  });
  await render(); await click('이전 준비 요청 결과 확인');
  expect(localStorage.getItem(key)).toBe(pending);
  expect(button('이전 준비 요청 결과 확인')).toBeTruthy();
  expect(mocks.request.mock.calls.filter(call => call[1] === 'POST')).toHaveLength(0);
});

it.each([[408, true], [422, false]])('keeps only ambiguous HTTP %s requests locked for a safe retry', async (status, retained) => {
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((...args) => args[1] === 'POST'
    ? Promise.reject(new WorkflowError('요청 실패', Number(status))) : original(...args));
  await render(); await click('선택한 학습 자료 준비');
  expect(pageRangeInput().disabled).toBe(retained);
  expect(localStorage.length).toBe(retained ? 1 : 0);
  expect(button(retained ? '이전 준비 요청 결과 확인' : '선택한 학습 자료 준비')).toBeTruthy();
});

it('explains long source limits and accepts a smaller page range or literal 전체 for a short source', async () => {
  mocks.scopes.mockResolvedValue({ ...scopes(), units: scopes().units.map(unit => ({ ...unit, chars: 7000 })) });
  await render(); expect(button('선택한 학습 자료 준비').disabled).toBe(true);
  expect(container.textContent).toContain('추천 범위 2개'); await range('1');
  expect(button('선택한 학습 자료 준비').disabled).toBe(false);
  mocks.scopes.mockResolvedValue(scopes()); await render('short-material'); await range('전체');
  expect(button('선택한 학습 자료 준비').disabled).toBe(false); await click('선택한 학습 자료 준비');
  expect(mocks.request.mock.calls.find(call => call[1] === 'POST')![2].pages).toBe('전체');
});

it('suggests page groups, shows the latest current result, and queues only the chosen group on demand', async () => {
  mocks.scopes.mockResolvedValue({ ...scopes(), units: [1, 2, 3].map(page => ({ page, label: '', id: 'p' + page, chars: 5000 })) });
  rows = [
    prepared({ id: 'old', pages: '3', source_changed: true, artifacts: [artifact()] }),
    prepared({ pages: '1,2', artifacts: [artifact('applied')] }),
  ];
  await render();
  const options = container.querySelectorAll<HTMLButtonElement>('.suggested-range-options button');
  expect(options).toHaveLength(2);
  expect(options[0].textContent).toContain('저장됨');
  expect(options[1].textContent).not.toContain('초안 있음');
  await act(async () => options[0].click());
  expect(pageRangeInput().value).toBe('1-2');
  expect(options[0].getAttribute('aria-pressed')).toBe('true');
  expect(mocks.request.mock.calls.some(call => call[1] === 'POST')).toBe(false);
  await click('선택한 학습 자료 준비');
  const posts = mocks.request.mock.calls.filter(call => call[1] === 'POST');
  expect(posts).toHaveLength(1);
  expect(posts[0][2]).toMatchObject({ pages: '1-2', source_hash: 'hash' });
});

it('restores upload choices and carries an exact text selection into preparation and study', async () => {
  const key = 'tongkk:preparation-kinds:' + JSON.stringify(['alice', '강의', 'material']);
  sessionStorage.setItem(key, JSON.stringify(['quiz', 'pack']));
  mocks.scopes.mockResolvedValue({ ...scopes(), units: [1, 2, 3].map(i => ({ page: null, label: '', id: 'u' + i, chars: 5000 })) });
  rows = [prepared({ unit_numbers: [1, 2], prepared_pack_key: 'key', artifacts: [artifact('applied')] })];
  await render();
  const link = new URL(container.querySelector('a')!.href);
  expect(link.searchParams.get('pages')).toBe('구간 1-2');
  expect(link.searchParams.get('pack')).toBe('key');
  await act(async () => container.querySelectorAll<HTMLButtonElement>('.suggested-range-options button')[1].click());
  await click('선택한 학습 자료 준비');
  expect(mocks.request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    pages: '', kinds: ['quiz', 'pack'], unit_ids: ['u3'], source_hash: 'hash',
  });
  expect(sessionStorage.getItem(key)).toBeNull();
});

it('explains how to split a long text that has no page markers', async () => {
  mocks.scopes.mockResolvedValue({ ...scopes(), units: [{ id: 'u0', label: '본문', page: null, chars: 13000 }] });
  await render(); expect(button('선택한 학습 자료 준비').disabled).toBe(true);
  expect(container.textContent).toContain('필요한 부분을 별도 자료로');
  expect(pageRangeInput().disabled).toBe(true);
});

it('offers a real retry after scope loading fails', async () => {
  mocks.scopes.mockRejectedValueOnce(new Error('범위 조회 실패'));
  await render(); expect(button('선택한 학습 자료 준비').disabled).toBe(true);
  await click('자료 범위 다시 불러오기');
  expect(button('선택한 학습 자료 준비').disabled).toBe(false); expect(container.textContent).not.toContain('범위 조회 실패');
});

it('keeps the latest ten requests accessible when opening an older draft or a history lookup fails', async () => {
  rows = Array.from({ length: 10 }, (_, i) => prepared({ id: 'recent-' + i, pages: String(i + 2) }));
  const older = prepared({ id: 'older', pages: '1', artifacts: [artifact()] });
  const original = mocks.request.getMockImplementation()!;
  let failed = true;
  mocks.request.mockImplementation(async (...args) => {
    if (args[0].startsWith('/preparation-requests/history?')) {
      if (failed) throw new Error('offline');
      return { requests: [{ ...older, created_at: '2026-12-15' }], has_more: false };
    }
    if (args[0] === '/preparation-requests/older') return older;
    return original(...args);
  });
  await render(); await click('이전 준비 기록 보기');
  expect(container.textContent).toContain('이전 기록을 불러오지 못했어요');
  expect(container.textContent).toContain('11쪽');
  failed = false;
  await click('이전 준비 기록 접기'); await click('이전 준비 기록 보기');
  const historyButton = [...container.querySelectorAll('button')].find(b => b.textContent.startsWith('1쪽 · 설명 학습'))!;
  await act(async () => historyButton.click());
  expect(container.textContent).toContain('11쪽');
  expect(container.textContent).toContain('확인한 초안 저장');
  expect(mocks.request.mock.calls.some(call => call[1] === 'POST')).toBe(false);
});

it('retains an older matching request returned by create after the latest list refreshes', async () => {
  rows = Array.from({ length: 10 }, (_, i) => prepared({ id: 'recent-' + i }));
  const older = prepared({ id: 'older', pages: '1', artifacts: [artifact()] });
  const original = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (...args) => args[1] === 'POST' || args[0] === '/preparation-requests/older' ? older : original(...args));
  await render(); await range('1'); await click('선택한 학습 자료 준비');
  expect(container.textContent).toContain('확인한 초안 저장');
  expect(mocks.request.mock.calls.filter(call => call[1] === 'POST')).toHaveLength(1);
});

it('preserves pages and the prepared pack identity in the applied learning link', async () => {
  rows = [prepared({ pages: '1,2', prepared_pack_key: 'exact-pack-key', artifacts: [artifact('applied')] })];
  await render(); const link = container.querySelector('a')!;
  const params = new URL(link.href).searchParams;
  expect(Object.fromEntries(params)).toEqual({ course: '강의', material: 'material', pages: '1,2', pack: 'exact-pack-key' });
});

it('ignores a late apply response after switching materials', async () => {
  rows = [prepared({ artifacts: [artifact()] })];
  const original = mocks.request.getMockImplementation()!;
  let resolve!: (value: { applied_id: string }) => void;
  mocks.request.mockImplementation((...args) => args[0].includes('/actions')
    ? new Promise(done => { resolve = done; }) : original(...args));
  await render(); await click('확인한 초안 저장'); rows = []; await render('other-material');
  await act(async () => resolve({ applied_id: 'old-pack' }));
  expect(mocks.applied).not.toHaveBeenCalled(); expect(container.textContent).not.toContain('초안 준비됨');
});

it('keeps the old owner pending request intact when its response arrives after an account switch', async () => {
  const original = mocks.request.getMockImplementation()!;
  let resolve!: (value: Preparation) => void;
  mocks.request.mockImplementation((...args) => args[1] === 'POST'
    ? new Promise(done => { resolve = done; }) : original(...args));
  await render(); await click('선택한 학습 자료 준비');
  const key = `tongkk:preparation:${JSON.stringify(['alice', '강의', 'material'])}`;
  const pending = localStorage.getItem(key); expect(pending).toBeTruthy();
  mocks.owner = 'bob'; await render(); await act(async () => resolve(prepared()));
  expect(localStorage.getItem(key)).toBe(pending);
  expect(button('선택한 학습 자료 준비').disabled).toBe(false);
});
