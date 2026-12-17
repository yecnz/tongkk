// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => vi.fn());
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: 'user' } }) }));
vi.mock('../../services/courses', () => ({ fetchCourses: async () => [{ id: 'course-id', name: '테스트' }] }));
vi.mock('../../services/materials', () => ({ loadCourseMaterialsFromServer: async () => [
  { id: 'material-id', name: '강의 자료' }, { id: 'second-material', name: '다른 자료' },
] }));
vi.mock('../../services/learningSessions', async importOriginal => ({
  ...await importOriginal<typeof import('../../services/learningSessions')>(), learningRequest: request,
}));
vi.mock('./LearningResume', () => ({ default: () => null }));
vi.mock('./ReviewOverview', () => ({ default: () => null }));
vi.mock('./LearningHistory', () => ({ default: () => null }));
import LearningSession from '../../pages/LearningSession';
import { LearningApiError } from '../../services/learningSessions';
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  request.mockReset();
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?')
    ? { source_hash: 'source-hash', total_chars: 100, max_chars: 12000,
      units: [{ id: 'p1', label: '1페이지', page: 1, chars: 100 }] }
    : { id: 'created' });
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
async function render(extra = '') {
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/learn?course=테스트&material=material-id' + extra] },
    h(Routes, null, h(Route, { path: '/learn', element: h(LearningSession) }),
      h(Route, { path: '/learn/created', element: h('p', null, '학습 시작됨') })))));
}
async function choose(name: string, value: string) {
  await act(async () => (container.querySelector(`input[name="${name}"][value="${value}"]`) as HTMLInputElement).click());
}
async function start() {
  await act(async () => {
    const button = [...container.querySelectorAll('button')].find(b => /학습 시작|이전 요청 결과 확인/.test(b.textContent || ''))!;
    button.click();
  });
}
function rangeInput() { return container.querySelector<HTMLInputElement>('#learning-scope-range')!; }
async function enterRange(value: string) {
  await act(async () => {
    const input = rangeInput();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function selectMaterial(label: string) {
  await act(async () => (container.querySelector('[role="combobox"][aria-label="자료"]') as HTMLButtonElement).click());
  await act(async () => {
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(node => node.textContent === label)!;
    option.click();
  });
}
function scopesResponse(units: { id: string; label: string; page: number | null; chars: number }[], source_hash = 'source-hash') {
  return { material_name: '강의 자료', source_hash, total_chars: units.reduce((sum, unit) => sum + unit.chars, 0), max_chars: 12000, units };
}

it('submits the chosen mode, time and concept count with the selected material scope', async () => {
  await render();
  await choose('learning-mode', 'new'); await choose('learning-minutes', '20'); await choose('learning-count', '3');
  expect(container.textContent).toContain('목표 20분');
  expect(container.querySelector('[aria-label="학습 순서"]')?.textContent).toContain('짧은 설명');
  await start();
  const create = request.mock.calls.find(call => call[1] === 'POST')!;
  expect(create[2]).toMatchObject({ course_id: 'course-id', material_id: 'material-id', source_hash: 'source-hash',
    familiarity: 'new', target_minutes: 20, concept_count: 3, scope: { type: 'all' } });
  expect(container.textContent).toContain('학습 시작됨');
});

it('locks settings after an ambiguous failure and replays the identical start request', async () => {
  await render();
  request.mockImplementationOnce(async () => { throw new LearningApiError('일시적인 서버 오류', 503, 'UNAVAILABLE'); });
  await start();
  const first = request.mock.calls.find(call => call[1] === 'POST')![2];
  expect((container.querySelector('input[name="learning-mode"]') as HTMLInputElement).matches(':disabled')).toBe(true);
  expect(rangeInput().disabled).toBe(true);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('일시적인 서버 오류');
  expect(container.textContent).toContain('이전 요청 결과 확인');
  await start();
  const creates = request.mock.calls.filter(call => call[1] === 'POST');
  expect(creates[1][2]).toEqual(first);
  expect(container.textContent).toContain('학습 시작됨');
});

it('shows seven unique pages without checkboxes and submits page 1 with both source parts counted', async () => {
  const scopes = scopesResponse([
    ...Array.from({ length: 7 }, (_, index) => ({ id: `native-${index + 1}`, label: `${index + 1}페이지`, page: index + 1, chars: 100 })),
    ...Array.from({ length: 7 }, (_, index) => ({ id: `visual-${index + 1}`, label: `${index + 1}페이지`, page: index + 1, chars: 200 })),
  ]);
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?') ? scopes : { id: 'created' });
  await render();
  expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  expect(container.querySelector('#learning-scope-hint')?.textContent).toContain('7페이지 · 입력 가능: 1-7');
  await enterRange('1');
  expect(container.querySelector('#learning-scope-count')?.textContent).toContain('302 / 12,000자');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    source_hash: 'source-hash', scope: { type: 'pages', pages: [1] },
  });
});

it('rejects malformed, missing and enormous page ranges before creating a session', async () => {
  await render();
  for (const value of ['1,,2', '2', '1-1000000000']) {
    await enterRange(value);
    expect(rangeInput().getAttribute('aria-invalid')).toBe('true');
    await start();
  }
  expect(request.mock.calls.some(call => call[1] === 'POST')).toBe(false);
  await enterRange(' 전체 ');
  expect(rangeInput().getAttribute('aria-invalid')).toBe('false');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({ scope: { type: 'all' } });
});

it('does not bypass the source limit when one page contains multiple source units', async () => {
  const scopes = scopesResponse([
    { id: 'native-1', label: '1페이지', page: 1, chars: 8000 },
    { id: 'visual-1', label: '1페이지', page: 1, chars: 4000 },
  ]);
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?') ? scopes : { id: 'created' });
  await render();
  await enterRange('1');
  expect(container.querySelector('#learning-scope-count')?.textContent).toContain('12,002 / 12,000자');
  expect(container.querySelector('#learning-scope-error')?.textContent).toContain('범위를 줄여');
  await start();
  expect(request.mock.calls.some(call => call[1] === 'POST')).toBe(false);
});

it('uses original unit numbers for text files without inventing page numbers', async () => {
  const scopes = scopesResponse([
    { id: 'u0', label: '첫 단원', page: null, chars: 100 },
    { id: 'u102', label: '둘째 단원', page: null, chars: 200 },
    { id: 'u304', label: '셋째 단원', page: null, chars: 300 },
  ]);
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?') ? scopes : { id: 'created' });
  await render();
  expect(container.querySelector('label[for="learning-scope-range"]')?.textContent).toBe('원문 구간 범위');
  expect(container.textContent).toContain('페이지 정보가 없는 자료');
  expect(container.querySelectorAll('.learning-unit-reference li')).toHaveLength(3);
  await enterRange('2-3');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    scope: { type: 'units', unit_ids: ['u102', 'u304'] },
  });
});

it('locks the range during creation and after an ambiguous response, preserving scope and idempotency', async () => {
  await render();
  await enterRange('1');
  let rejectCreate!: (error: Error) => void;
  request.mockImplementationOnce(() => new Promise((_, reject) => { rejectCreate = reject; }));
  await start();
  expect(rangeInput().disabled).toBe(true);
  expect(container.textContent).toContain('학습을 여는 중');
  await act(async () => rejectCreate(new LearningApiError('결과 확인 필요', 503, 'UNAVAILABLE')));
  expect(rangeInput().disabled).toBe(true);
  const first = request.mock.calls.find(call => call[1] === 'POST')![2];
  expect(first).toMatchObject({ scope: { type: 'pages', pages: [1] }, source_hash: 'source-hash' });
  await start();
  expect(request.mock.calls.filter(call => call[1] === 'POST')[1][2]).toEqual(first);
});

it('resets the range and uses the new source hash after changing material', async () => {
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?')
    ? path.includes('second-material')
      ? scopesResponse([{ id: 'second-8', label: '8페이지', page: 8, chars: 200 }], 'second-hash')
      : scopesResponse([{ id: 'first-1', label: '1페이지', page: 1, chars: 100 }])
    : { id: 'created' });
  await render();
  await enterRange('1');
  await selectMaterial('다른 자료');
  expect(rangeInput().value).toBe('');
  expect(container.querySelector('#learning-scope-hint')?.textContent).toContain('입력 가능: 8');
  await enterRange('8');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    material_id: 'second-material', source_hash: 'second-hash', scope: { type: 'pages', pages: [8] },
  });
});

it('ignores a stale scope response from the previous material', async () => {
  let resolvePrevious!: (value: ReturnType<typeof scopesResponse>) => void;
  request.mockImplementation((path: string) => {
    if (path.startsWith('/scopes?')) return path.includes('second-material')
      ? Promise.resolve(scopesResponse([{ id: 'second-8', label: '8페이지', page: 8, chars: 200 }], 'second-hash'))
      : new Promise(resolve => { resolvePrevious = resolve; });
    return Promise.resolve({ id: 'created' });
  });
  await render();
  await selectMaterial('다른 자료');
  await act(async () => resolvePrevious(scopesResponse([{ id: 'stale-1', label: '1페이지', page: 1, chars: 100 }], 'old-hash')));
  expect(container.querySelector('#learning-scope-hint')?.textContent).toContain('입력 가능: 8');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({ source_hash: 'second-hash' });
});

it('keeps the prepared page range and version when starting from a saved draft', async () => {
  await render('&pages=1&pack=' + 'a'.repeat(64));
  expect(rangeInput().value).toBe('1');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    prepared_pack_key: 'a'.repeat(64), scope: { type: 'pages', pages: [1] }, concept_count: 2,
  });
});

it('does not reuse a prepared pack after changing its concept count', async () => {
  await render('&pages=1&pack=' + 'a'.repeat(64));
  await choose('learning-count', '3');
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).not.toHaveProperty('prepared_pack_key');
});

it('splits long documents without starting work, marks exact progress and submits only the selected range', async () => {
  const scopes = scopesResponse([1, 2, 3].map(page => ({ page, label: '', id: 'p' + page, chars: 5000 })));
  const progress = [{ session_id: 'open', unit_ids: ['p1', 'p2'], status: 'paused' }, { session_id: 'old', unit_ids: ['p3'], status: 'completed' }];
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?') ? { ...scopes, progress } : { id: 'created' });
  await render();
  const buttons = container.querySelectorAll<HTMLButtonElement>('.suggested-range-options button');
  expect(buttons).toHaveLength(2);
  expect(buttons[0].textContent).toContain('학습 중');
  expect(buttons[1].textContent).toContain('학습 완료');
  expect(rangeInput().value).toBe('');
  await act(async () => buttons[0].click());
  expect(container.querySelector('a[href="/learn/open"]')).toBeTruthy();
  await act(async () => buttons[1].click());
  expect(rangeInput().value).toBe('3');
  expect(container.querySelector('a[href="/learn/open"]')).toBeNull();
  expect(request.mock.calls.some(call => call[1] === 'POST')).toBe(false);
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2].scope).toEqual({ type: 'pages', pages: [3] });
});

it('opens a prepared portion of an oversize page without selecting other parts', async () => {
  const scopes = scopesResponse([1, 2].map(i => ({ page: 1, label: '', id: 'u' + i, chars: 8000 })));
  request.mockImplementation(async (path: string) => path.startsWith('/scopes?') ? scopes : { id: 'created' });
  await render('&pages=' + encodeURIComponent('구간 2') + '&pack=' + 'a'.repeat(64));
  await start();
  expect(request.mock.calls.find(call => call[1] === 'POST')![2]).toMatchObject({
    prepared_pack_key: 'a'.repeat(64), scope: { type: 'units', unit_ids: ['u2'] },
  });
});
