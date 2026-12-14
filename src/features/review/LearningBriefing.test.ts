// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ sessions: vi.fn(), auth: { user: { id: 'u' } as { id: string } | null } }));
vi.mock('../../AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('../../services/learningSessions', () => ({ listLearningSessions: mocks.sessions }));
import LearningBriefing from './LearningBriefing';
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  localStorage.clear();
  mocks.auth.user = { id: 'u' }; mocks.sessions.mockReset();
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });
it('keeps the last material available when sessions fail, then retries', async () => {
  mocks.sessions.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ sessions: [{ id: 'session', material_name: '운영체제', status: 'active' }] });
  await act(async () => root.render(h(MemoryRouter, null, h(LearningBriefing, { resumePoint: { route: '/summary', course: '운영체제', title: '프로세스 요약', activity: '자료 요약', state: { materialId: 'material' }, at: 1 } }))));
  expect(container.querySelector('a[href="/summary"]')).toBeTruthy();
  expect(container.querySelector('[role="alert"]')).toBeTruthy();
  await act(async () => container.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
  expect(container.querySelector('a[href="/learn/session"]')).toBeTruthy();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});
it('shows only one unfinished explanation session', async () => {
  mocks.sessions.mockResolvedValue({ sessions: [
    { id: 'completed', material_name: '완료한 학습', status: 'completed' },
    { id: 'active', material_name: '진행 중 학습', status: 'active' },
    { id: 'paused', material_name: '멈춘 학습', status: 'paused' },
  ] });
  await act(async () => root.render(h(MemoryRouter, null, h(LearningBriefing))));
  expect(container.querySelectorAll('li')).toHaveLength(1);
  expect(container.querySelector('a[href="/learn/active"]')).toBeTruthy();
  expect(container.textContent).not.toContain('완료한 학습');
});
it('does not request private data for guests', async () => {
  mocks.auth.user = null;
  await act(async () => root.render(h(MemoryRouter, null, h(LearningBriefing))));
  expect(mocks.sessions).not.toHaveBeenCalled();
});

it('removes only the resume entry and keeps it dismissed after remount without navigating', async () => {
  mocks.sessions.mockResolvedValue({ sessions: [] });
  const point = { route: '/summary' as const, course: '운영체제', title: '프로세스 요약', activity: '자료 요약', state: {}, at: 1 };
  const render = () => root.render(h(MemoryRouter, null, h(LearningBriefing, { resumePoint: point })));
  await act(async () => render());
  const remove = container.querySelector<HTMLButtonElement>('button[aria-label="프로세스 요약 이어서 학습하기에서 삭제"]')!;
  expect(remove.closest('a')).toBeNull();
  await act(async () => remove.click());
  expect(container.querySelector('a[href="/summary"]')).toBeNull();
  expect(container.textContent).toContain('이어갈 학습이 없습니다');
  await act(async () => root.unmount());
  root = createRoot(container);
  await act(async () => render());
  expect(container.querySelector('a[href="/summary"]')).toBeNull();
  mocks.auth.user = { id: 'another-user' };
  await act(async () => render());
  expect(container.querySelector('a[href="/summary"]')).toBeTruthy();
});

it('keeps the item visible and reports a storage failure', async () => {
  mocks.sessions.mockResolvedValue({ sessions: [{ id: 'active', material_name: '진행 중 학습', status: 'active' }] });
  await act(async () => root.render(h(MemoryRouter, null, h(LearningBriefing))));
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  try {
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label]')!.click());
    expect(container.querySelector('a[href="/learn/active"]')).toBeTruthy();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('삭제하지 못했어요');
  } finally { storage.mockRestore(); }
});
