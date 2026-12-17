import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ request: vi.fn(), courses: vi.fn(), user: vi.fn() }));
vi.mock('./workflow', async original => ({ ...await original<typeof import('./workflow')>(), workflowRequest: mocks.request }));
vi.mock('./courses', () => ({ fetchCourses: mocks.courses }));
vi.mock('./supabase', () => ({ requireSupabaseUser: mocks.user }));
import { PreparationScopeChangedError, prepareUploadedMaterials, queuePreparation } from './preparation';
import { WorkflowError } from './workflow';
beforeEach(() => {
  vi.resetAllMocks(); mocks.user.mockResolvedValue({ id: 'alice' });
  mocks.courses.mockResolvedValue([{ id: 'course', name: '강의' }]);
});
it('does not schedule model work unless the user chose preparation', async () => {
  expect(await prepareUploadedMaterials('강의', [{ id: 'm', name: '자료' }], [])).toBe('');
  expect(mocks.request).not.toHaveBeenCalled();
});

it('guides long uploads to on-demand ranges without retries or a failed upload notice', async () => {
  mocks.request.mockRejectedValueOnce(new WorkflowError('길이 제한', 422, 'SOURCE_LIMIT'));
  const message = await prepareUploadedMaterials('강의', [{ id: 'long', name: '강의자료' }], ['quiz', 'pack']);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(message).toContain('추천 범위');
  expect(message).not.toContain('못했어요');
  expect(message).not.toContain('예약했어요');
});
it('preserves successful uploads and continues other preparation requests after a failure', async () => {
  mocks.courses.mockResolvedValue([{ id: 'course', name: '강의' }]);
  mocks.request.mockRejectedValueOnce(new Error('scope')).mockResolvedValueOnce({ id: 'prepared' });
  const message = await prepareUploadedMaterials('강의', [{ id: 'long', name: '긴 자료' }, { id: 'short', name: '짧은 자료' }], ['summary']);
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(message).toContain('긴 자료'); expect(message).not.toContain('짧은 자료');
  expect(mocks.request.mock.calls[1][2]).toMatchObject({ course_id: 'course', material_id: 'short', kinds: ['summary'] });
});

it('rejects an account change while resolving courses before starting any work', async () => {
  let resolve!: (courses: { id: string; name: string }[]) => void;
  mocks.courses.mockReturnValue(new Promise(done => { resolve = done; }));
  const pending = queuePreparation('강의', 'material', ['summary']);
  await vi.waitFor(() => expect(mocks.courses).toHaveBeenCalled());
  mocks.user.mockResolvedValue({ id: 'bob' }); resolve([{ id: 'course', name: '강의' }]);
  await expect(pending).rejects.toBeInstanceOf(PreparationScopeChangedError);
  expect(mocks.request).not.toHaveBeenCalled();
});

it('keeps the exact request ID and resolved course ID on an ambiguous retry', async () => {
  const context = { ownerId: 'alice', courseId: 'original-course' };
  mocks.request.mockRejectedValueOnce(new TypeError('network'));
  await expect(queuePreparation('강의', 'material', ['summary', 'pack'], '1-3', true, 'request-id', undefined, context)).rejects.toThrow('network');
  mocks.courses.mockResolvedValue([{ id: 'different-course', name: '강의' }]);
  mocks.request.mockRejectedValueOnce(new WorkflowError('not found', 404)).mockResolvedValueOnce({ id: 'request-id' });
  await queuePreparation('강의', 'material', ['summary', 'pack'], '1-3', true, 'request-id', undefined, { ...context, recover: true });
  expect(mocks.courses).not.toHaveBeenCalled();
  const posts = mocks.request.mock.calls.filter(call => call[1] === 'POST');
  expect(posts).toHaveLength(2); expect(posts[1][2]).toEqual(posts[0][2]);
  expect(posts[0][2]).toMatchObject({ id: 'request-id', course_id: 'original-course', pages: '1-3', regenerate: true });
});

it('recovers an already accepted request without another POST', async () => {
  mocks.request.mockResolvedValue({ id: 'request-id', source_changed: true });
  await queuePreparation('강의', 'material', ['pack'], '', true, 'request-id', undefined,
    { ownerId: 'alice', courseId: 'course', recover: true });
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(mocks.request.mock.calls[0].slice(0, 3)).toEqual(['/preparation-requests/request-id', 'GET', undefined]);
});

it('does not dispatch an aborted request after course lookup completes', async () => {
  const controller = new AbortController();
  mocks.courses.mockImplementation(async () => { controller.abort(); return [{ id: 'course', name: '강의' }]; });
  await expect(queuePreparation('강의', 'material', ['quiz'], '', false, 'request-id', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mocks.request).not.toHaveBeenCalled();
});

it('stops a multi-material batch if its owner changes between materials', async () => {
  mocks.request.mockImplementationOnce(async () => { mocks.user.mockResolvedValue({ id: 'bob' }); return { id: 'first' }; });
  await expect(prepareUploadedMaterials('강의', [{ id: 'one', name: '하나' }, { id: 'two', name: '둘' }], ['summary']))
    .rejects.toBeInstanceOf(PreparationScopeChangedError);
  expect(mocks.request).toHaveBeenCalledTimes(1);
});
