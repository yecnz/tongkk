import { afterEach, expect, it, vi } from 'vitest';
import type { SourceImport } from './sourceImports';
const mocks = vi.hoisted(() => ({ request: vi.fn(), user: vi.fn() }));
vi.mock('./workflow', () => ({ workflowRequest: mocks.request, WorkflowError: class extends Error { status = 503; } }));
vi.mock('./supabase', () => ({ requireSupabaseUser: mocks.user }));
import { finishSourceImport, sourceImportRequest } from './sourceImports';

const base = '/source-integrations/google-drive';
const pending: SourceImport = { status: 'analyzing', import_id: 'import', title: '전체 강의', course_id: 'course',
  job: { id: 'job', status: 'running', poll_after_seconds: 301,
    progress: { stage: 'basic', total: 400, completed: 40, detail: 0, verified: 0 } } };
const done: SourceImport = { ...pending, job: { ...pending.job, status: 'completed', result: {
  markdown: '전체 결과', analysis: { total_pages: 400, completed_pages: 400, detail_pages: 80, verified_pages: 3,
    failed_pages: [], warnings: [], complete: true } } } };

afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); });

it('keeps a long import alive and creates a draft only after every page finishes', async () => {
  vi.useFakeTimers(); mocks.user.mockResolvedValue({ id: 'owner' });
  mocks.request.mockResolvedValueOnce(pending).mockResolvedValueOnce(done).mockResolvedValueOnce({ id: 'draft', status: 'ready' });
  const progress = vi.fn();
  const result = finishSourceImport('owner', base, pending, new AbortController().signal, progress);
  await vi.advanceTimersByTimeAsync(301_000);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(301_000);
  expect(await result).toEqual({ id: 'draft', status: 'ready' });
  expect(mocks.request.mock.calls.at(-1)?.slice(0, 2)).toEqual([base+'/imports/import/complete', 'POST']);
  expect(progress.mock.calls.at(-1)?.[0].job.status).toBe('completed');
});

it('does not send an import continuation under a different signed-in owner', async () => {
  mocks.user.mockResolvedValue({ id: 'other' });
  await expect(finishSourceImport('owner', base, done, new AbortController().signal, vi.fn())).rejects.toThrow('계정이 바뀌었어요');
  expect(mocks.request).not.toHaveBeenCalled();
});

it('does not create a draft from a completed envelope that still has failed pages', async () => {
  mocks.user.mockResolvedValue({ id: 'owner' });
  const inconsistent = { ...done, job: { ...done.job, result: { ...done.job.result!, analysis: { ...done.job.result!.analysis!, failed_pages: [7] } } } };
  await expect(finishSourceImport('owner', base, inconsistent, new AbortController().signal, vi.fn())).rejects.toThrow('완료되지 않은');
  expect(mocks.request).not.toHaveBeenCalled();
});

it('cancels polling when leaving the screen without cancelling the persisted analysis', async () => {
  vi.useFakeTimers(); mocks.user.mockResolvedValue({ id: 'owner' });
  const controller = new AbortController();
  const result = finishSourceImport('owner', base, pending, controller.signal, vi.fn());
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await rejected;
  expect(mocks.request).not.toHaveBeenCalled();
});

it('blocks a request cancelled during the asynchronous owner lookup', async () => {
  const controller = new AbortController();
  mocks.user.mockImplementation(async () => { controller.abort(); return { id: 'owner' }; });
  await expect(sourceImportRequest('owner', base+'/imports', 'POST', {}, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mocks.request).not.toHaveBeenCalled();
});
