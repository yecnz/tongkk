// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ owner: 'alice', courses: vi.fn(), request: vi.fn() }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: { id: mocks.owner } }) }));
vi.mock('../../services/courses', () => ({ fetchCourses: mocks.courses }));
vi.mock('../../services/workflow', () => ({ workflowRequest: mocks.request }));
import { preparationStatusLabel, usePreparationStatuses } from './usePreparationStatuses';
let container: HTMLDivElement;
let root: Root;
const row = (id: string) => ({ material_id: id, queued: 1, ready: 2, failed: 0, applied: 3 });
function Harness({ course, enabled }: { course: string; enabled: boolean }) {
  const { statuses, error } = usePreparationStatuses(course, enabled, '');
  return h('output', null, JSON.stringify({ ids: [...statuses.keys()], error }));
}
async function render(course = 'A', enabled = true) { await act(async () => root.render(h(Harness, { course, enabled }))); }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.resetAllMocks(); mocks.owner = 'alice';
  mocks.courses.mockResolvedValue([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  mocks.request.mockResolvedValue({ materials: [] });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('does not overlap polling requests or regress to an older response', async () => {
  let resolve!: (value: { materials: ReturnType<typeof row>[] }) => void;
  mocks.request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render(); await act(async () => vi.advanceTimersByTimeAsync(30000));
  expect(mocks.request).toHaveBeenCalledTimes(1);
  await act(async () => resolve({ materials: [row('first')] }));
  expect(container.textContent).toContain('first');
  await act(async () => vi.advanceTimersByTimeAsync(10000)); expect(mocks.request).toHaveBeenCalledTimes(2);
});

it('hides the previous owner error immediately and ignores its late response', async () => {
  mocks.request.mockRejectedValueOnce(new Error('alice failure'));
  await render(); expect(container.textContent).toContain('불러오지 못했어요');
  let resolve!: (value: { materials: ReturnType<typeof row>[] }) => void;
  mocks.request.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  mocks.owner = 'bob'; await render(); expect(container.textContent).not.toContain('불러오지 못했어요');
  await act(async () => resolve({ materials: [row('alice-private')] }));
  expect(container.textContent).not.toContain('alice-private');
});

it('does not send a stale course request after course selection changes during lookup', async () => {
  let resolve!: (value: { id: string; name: string }[]) => void;
  mocks.courses.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render('A'); await render('B');
  await act(async () => resolve([{ id: 'a', name: 'A' }]));
  expect(mocks.request).toHaveBeenCalledTimes(1); expect(mocks.request.mock.calls[0][0]).toContain('course_id=b');
  await render('B', false); expect(container.textContent).toBe('{"ids":[],"error":""}');
});

it('describes each nonempty preparation state', () => {
  expect(preparationStatusLabel(row('material'))).toBe('준비 중 1 · 초안 2 · 저장 3');
  expect(preparationStatusLabel()).toBe('');
  expect(preparationStatusLabel({ material_id: 'material', queued: 0, ready: 0, failed: 0, applied: 0, outdated: 2 }))
    .toBe('이전 원문 결과 2');
});
