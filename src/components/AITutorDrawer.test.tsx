// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ auth: { user: { id: 'owner' } }, send: vi.fn(), sessions: vi.fn(), messages: vi.fn(), create: vi.fn(), save: vi.fn() }));
vi.mock('../AuthContext', () => ({ useAuth: () => mocks.auth }));
vi.mock('../services/agent', () => ({ sendAgentMessage: mocks.send, AgentThreadExpiredError: class extends Error {} }));
vi.mock('../services/summaryChats', () => ({ loadSummaryChatSessions: mocks.sessions, loadSummaryChatMessages: mocks.messages,
  createSummaryChatSession: mocks.create, saveSummaryChatMessage: mocks.save, createSummaryChatTitle: (text: string) => text }));
import { AITutorDrawer } from './AITutorDrawer';

let root: Root, container: HTMLDivElement;
const deferred = <T,>() => { let resolve!: (value: T) => void; let reject!: (value: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const session = (id: string) => ({ id, title: `대화 ${id}`, createdAt: 1, updatedAt: 1 });
const props = (id: string, question = '') => ({ contextTitle: id, contextMarkdown: `자료 ${id}`, summaryId: id,
  layout: 'embedded' as const, open: true, ...(question ? { pendingQuestion: { text: question, nonce: id.charCodeAt(0) } } : {}) });
async function render(id: string, question = '') { await act(async () => root.render(h(AITutorDrawer, props(id, question)))); }
async function click(text: string) { await act(async () => { [...container.querySelectorAll('button')].find(button => button.textContent?.trim() === text)!.click(); }); }

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  Element.prototype.scrollIntoView = vi.fn();
  mocks.auth.user = { id: 'owner' };
  mocks.sessions.mockResolvedValue([]); mocks.messages.mockResolvedValue([]); mocks.save.mockResolvedValue(undefined);
  mocks.create.mockImplementation(async (target: { summaryId: string }) => session(target.summaryId));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

it('aborts A on context change and ignores its late reply, thread, persistence and loading updates', async () => {
  const a = deferred<{ result: string; threadId: string }>(), b = deferred<{ result: string; threadId: string }>();
  mocks.send.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  await render('A', 'A 질문'); await click('전송');
  const signal = mocks.send.mock.calls[0][6] as AbortSignal;
  await render('B', 'B 질문');
  expect(signal.aborted).toBe(true);
  expect(container.textContent).not.toContain('A 질문');
  await click('전송');
  await act(async () => a.resolve({ result: '늦은 A 답변', threadId: 'A-thread' }));
  expect(container.textContent).not.toContain('늦은 A 답변');
  expect([...container.querySelectorAll('button')].find(button => button.textContent === '응답 중')?.disabled).toBe(true);
  expect(mocks.save.mock.calls.some(([, , message]) => message.content === '늦은 A 답변')).toBe(false);
  await act(async () => b.resolve({ result: '현재 B 답변', threadId: 'B-thread' }));
  expect(container.textContent).toContain('현재 B 답변');
  expect(mocks.send.mock.calls[1][0]).toBe('');
  expect(mocks.send.mock.calls[1][2]).toBe('자료 B');
});

it('does not continue a session creation or show an old failure after switching context', async () => {
  const created = deferred<ReturnType<typeof session>>();
  mocks.create.mockReturnValueOnce(created.promise);
  await render('A', 'A 질문'); await click('전송');
  await render('B');
  await act(async () => created.resolve(session('A-created')));
  expect(mocks.send).not.toHaveBeenCalled();
  expect(mocks.save).not.toHaveBeenCalled();
  expect(container.textContent).not.toContain('A-created');
});

it('ignores late session loading after changing owner even when the summary stays the same', async () => {
  const old = deferred<ReturnType<typeof session>[]>();
  mocks.sessions.mockReturnValueOnce(old.promise).mockResolvedValueOnce([session('new-owner')]);
  mocks.messages.mockResolvedValue([{ role: 'assistant', content: '현재 계정 기록' }]);
  await render('A');
  mocks.auth.user = { id: 'other' };
  await render('A');
  await act(async () => old.resolve([session('old-owner')]));
  expect(mocks.messages).not.toHaveBeenCalledWith('old-owner');
  expect(container.textContent).toContain('현재 계정 기록');
});

it('aborts image reads and ignores late FileReader callbacks after changing context', async () => {
  const readers: { onload: (() => void) | null; onerror: (() => void) | null; readyState: number; abort: ReturnType<typeof vi.fn>; result: string }[] = [];
  class Reader {
    static LOADING = 1;
    onload: (() => void) | null = null; onerror: (() => void) | null = null;
    readyState = 1; result = 'data:image/png;base64,old'; abort = vi.fn();
    constructor() { readers.push(this); }
    readAsDataURL() { /* Complete only when the test tells us to. */ }
  }
  vi.stubGlobal('FileReader', Reader);
  await render('A');
  const input = container.querySelector('input[type=file]')!;
  Object.defineProperty(input, 'files', { value: [new File(['fake'], 'old.png', { type: 'image/png' })] });
  await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
  await render('B');
  expect(readers[0].abort).toHaveBeenCalledTimes(1);
  expect(readers[0].onload).toBeNull();
  expect(container.querySelector('img[src="data:image/png;base64,old"]')).toBeNull();
  expect(container.textContent).not.toContain('Aborted');
});

it('aborts an in-flight answer when the drawer unmounts', async () => {
  const reply = deferred<{ result: string; threadId: string }>(); mocks.send.mockReturnValue(reply.promise);
  await render('A', '질문'); await click('전송');
  const signal = mocks.send.mock.calls[0][6] as AbortSignal;
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await act(async () => reply.resolve({ result: '닫은 대화의 응답', threadId: 'old' }));
  expect(mocks.save.mock.calls.filter(([, , message]) => message.role === 'assistant')).toHaveLength(0);
});

it.each(['open', 'refresh'])('ignores stale %s-session work without clearing the next context loading state', async kind => {
  const old = deferred<unknown>(), next = deferred<unknown>();
  mocks.sessions.mockResolvedValueOnce([session('A1'), session('A2')]);
  if (kind === 'refresh') mocks.sessions.mockReturnValueOnce(old.promise);
  mocks.sessions.mockResolvedValue([session('B1')]);
  mocks.messages.mockImplementation((id: string) => id === 'B1' ? next.promise
    : kind === 'open' && id === 'A2' ? old.promise : Promise.resolve([]));
  await render('A');
  await click('대화 목록');
  if (kind === 'refresh') await click('새 대화 시작');
  else await act(async () => { [...container.querySelectorAll<HTMLButtonElement>('button[role=menuitem]')].find(button => button.textContent?.includes('대화 A2'))!.click(); });
  await render('B');
  await act(async () => old.resolve(kind === 'refresh' ? [session('stale-list')] : [{ role: 'assistant', content: '오래된 대화 본문' }]));
  expect(container.querySelector('textarea')!.disabled).toBe(true);
  await act(async () => next.resolve([{ role: 'assistant', content: 'B의 저장된 대화' }]));
  expect(container.textContent).toContain('B의 저장된 대화');
  expect(container.textContent).not.toContain('오래된 대화 본문');
  await click('대화 목록');
  expect(container.textContent).not.toContain('stale-list');
  expect(container.textContent).toContain('대화 B1');
});
