// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => vi.fn());
vi.mock('../../services/learningSessions', async original => ({ ...await original<typeof import('../../services/learningSessions')>(), learningRequest: request }));
vi.mock('./LearningLink', () => ({ default: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a> }));
import LearningHistory from './LearningHistory';
let root: Root, container: HTMLDivElement;
const row = (index: number) => ({ id: `s${index}`, material_name: `자료 ${index}`, status: 'completed', updated_at: '2026-12-14T00:00:00Z' });
const cursor = { id: 's29', updated_at: '2026-12-14T00:00:00Z' };
beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); request.mockReset(); container = document.createElement('div'); document.body.append(container); root = createRoot(container); });
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
async function click(text: string) { await act(async () => [...container.querySelectorAll('button')].find(button => button.textContent === text)!.click()); }
it('loads records beyond the first 30 and keeps the first page when retrying a failed next page', async () => {
  request.mockResolvedValueOnce({ sessions: Array.from({ length: 30 }, (_, i) => row(i)), next_cursor: cursor });
  await act(async () => root.render(<MemoryRouter><LearningHistory /></MemoryRouter>));
  await click('완료한 학습 보기'); expect(container.querySelectorAll('li')).toHaveLength(30);
  request.mockRejectedValueOnce(new Error('이전 기록 연결 실패'));
  await click('이전 학습 기록 더 보기'); expect(container.querySelectorAll('li')).toHaveLength(30);
  expect(container.textContent).toContain('이전 기록 연결 실패');
  request.mockResolvedValueOnce({ sessions: [row(29), row(30), row(31)], next_cursor: null });
  await click('이전 학습 기록 더 보기');
  expect(request.mock.calls.at(-1)?.[0]).toBe('/history?before_updated_at=2026-12-14T00%3A00%3A00Z&before_id=s29');
  expect(container.querySelectorAll('li')).toHaveLength(32);
  expect(container.textContent).toContain('자료 31');
  expect(container.textContent).not.toContain('이전 학습 기록 더 보기');
});
it('does not issue duplicate page requests on repeated clicks', async () => {
  request.mockResolvedValueOnce({ sessions: [row(0)], next_cursor: cursor });
  await act(async () => root.render(<MemoryRouter><LearningHistory /></MemoryRouter>));
  await click('완료한 학습 보기');
  let resolve!: (value: unknown) => void; request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await act(async () => { const button = [...container.querySelectorAll('button')].find(item => item.textContent === '이전 학습 기록 더 보기')!; button.click(); button.click(); });
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { resolve({ sessions: [row(1)], next_cursor: null }); });
  expect(container.querySelectorAll('li')).toHaveLength(2);
});
