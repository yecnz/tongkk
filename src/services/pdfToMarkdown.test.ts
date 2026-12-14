// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ owner: 'owner-a', auth: vi.fn(), fetch: vi.fn() }));
vi.mock('./supabase', () => ({ requireSupabaseUser: async () => ({ id: mocks.owner }) }));
vi.mock('./backend', () => ({ BACKEND_URL: '/api', getAuthRequestHeaders: mocks.auth, parseApiError: async (response: Response) => `API 오류 (${response.status})` }));
import { convertDocument, extractMarkdownFromPDF, PartialConversionError, type ConversionSnapshot } from './pdfToMarkdown';

const completeResult = { markdown: '전체 400페이지 본문', analysis: {
  total_pages: 400, completed_pages: 400, detail_pages: 42, verified_pages: 3, failed_pages: [] as number[], warnings: [] as string[], complete: true,
} };
const partialResult = { markdown: '완료된 페이지 본문', analysis: {
  ...completeResult.analysis, completed_pages: 399, failed_pages: [117], warnings: ['117페이지 그림 분석 실패'], complete: false,
} };
function snapshot(status: ConversionSnapshot['status'], extra: Partial<ConversionSnapshot> = {}): ConversionSnapshot {
  return { id: 'job-1', status, progress: { stage: status === 'completed' ? 'complete' : 'basic', completed: 399, total: 400, detail: 42, verified: 3 },
    result: status === 'completed' ? completeResult : status === 'partial' ? partialResult : undefined, ...extra };
}
function response(value: ConversionSnapshot, headers?: Record<string, string>) {
  return new Response(JSON.stringify(value), { status: value.status === 'queued' ? 202 : 200, headers });
}
function file(name = 'slides.pdf', contents = 'document') {
  const result = new File([contents], name);
  Object.defineProperty(result, 'arrayBuffer', { value: async () => new TextEncoder().encode(contents).buffer });
  Object.defineProperty(result, 'text', { value: async () => contents });
  return result;
}
async function advance(ms = 2000) {
  await vi.advanceTimersByTimeAsync(ms);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T00:00:00Z'));
  vi.resetAllMocks();
  sessionStorage.clear();
  mocks.owner = 'owner-a';
  mocks.auth.mockImplementation(async () => ({ Authorization: `Bearer token-${mocks.auth.mock.calls.length}` }));
  vi.stubGlobal('fetch', mocks.fetch);
  vi.stubGlobal('crypto', { subtle: { digest: async (_algorithm: string, data: ArrayBuffer) => data } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('asynchronous document conversion', () => {
  it('uploads once, refreshes auth for each poll and honors Retry-After before the JSON interval', async () => {
    const progress = vi.fn();
    mocks.fetch.mockResolvedValueOnce(response(snapshot('queued'), { 'Retry-After': '5' }))
      .mockResolvedValueOnce(response(snapshot('running', { poll_after_seconds: 3 })))
      .mockResolvedValueOnce(response(snapshot('completed')));
    const pending = convertDocument(file(), { onProgress: progress });
    await advance(0);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0][0]).toBe('/api/convert/jobs');
    expect(mocks.fetch.mock.calls[0][1].method).toBe('POST');
    await advance(4999);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    await advance(3000);
    expect(await pending).toEqual(completeResult);
    expect(mocks.auth).toHaveBeenCalledTimes(3);
    expect(mocks.fetch.mock.calls.map(call => call[1].headers.Authorization)).toEqual(['Bearer token-1', 'Bearer token-2', 'Bearer token-3']);
    expect(progress.mock.calls.map(call => call[0].status)).toEqual(['queued', 'running', 'completed']);
  });

  it('keeps polling a 400-page job for longer than ten minutes without aborting the job', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('queued', { poll_after_seconds: 301 })))
      .mockResolvedValueOnce(response(snapshot('running', { poll_after_seconds: 301 })))
      .mockResolvedValueOnce(response(snapshot('completed')));
    const pending = convertDocument(file());
    await advance(602_000);
    expect(await pending).toEqual(completeResult);
    expect(mocks.fetch.mock.calls.every(call => !call[1].signal.aborted)).toBe(true);
  });

  it('preserves partial results and retries the same job without uploading again', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')));
    expect(await convertDocument(file())).toEqual(partialResult);
    const stored = Object.values(sessionStorage).join('');
    expect(stored).toContain('job-1');
    expect(stored).not.toContain(partialResult.markdown);
    expect(stored).not.toContain('Bearer');
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')))
      .mockResolvedValueOnce(response(snapshot('running')))
      .mockResolvedValueOnce(response(snapshot('completed')));
    const retry = convertDocument(file(), { retry: true });
    await advance(2000);
    expect(await retry).toEqual(completeResult);
    expect(mocks.fetch.mock.calls.map(call => [call[0], call[1].method])).toEqual([
      ['/api/convert/jobs', 'POST'], ['/api/convert/jobs/job-1', 'GET'], ['/api/convert/jobs/job-1/retry', 'POST'], ['/api/convert/jobs/job-1', 'GET'],
    ]);
  });

  it('prevents the legacy string API from treating partial content as complete', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')));
    await expect(extractMarkdownFromPDF(file())).rejects.toBeInstanceOf(PartialConversionError);
  });

  it('accepts completed analysis with explicit uncertainty instead of forcing endless retries', async () => {
    const result = { markdown: '값: [확인필요]', analysis: { ...completeResult.analysis, uncertain_pages: [117], warnings: ['117페이지 숫자 확인 필요'] } };
    mocks.fetch.mockResolvedValueOnce(response(snapshot('completed', { result })));
    expect(await convertDocument(file())).toEqual(result);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it('resumes an existing job but uploads different file contents even with the same name', async () => {
    mocks.fetch.mockImplementation(async () => response(snapshot('completed')));
    await convertDocument(file());
    await convertDocument(file());
    await convertDocument(file('slides.pdf', 'changed contents'));
    expect(mocks.fetch.mock.calls.map(call => call[1].method)).toEqual(['POST', 'GET', 'POST']);
  });

  it('separates identical bytes with different extensions and normalizes extension case', async () => {
    mocks.fetch.mockImplementation(async () => response(snapshot('completed')));
    await convertDocument(file('slides.pdf', 'same bytes'));
    await convertDocument(file('slides.pptx', 'same bytes'));
    await convertDocument(file('renamed.PDF', 'same bytes'));
    expect(mocks.fetch.mock.calls.map(call => call[1].method)).toEqual(['POST', 'POST', 'GET']);
  });

  it('remembers a replacement retry job immediately, including an already completed replacement', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')));
    await convertDocument(file());
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')))
      .mockResolvedValueOnce(response(snapshot('completed', { id: 'job-replacement' })));
    await convertDocument(file(), { retry: true });
    expect(Object.values(sessionStorage).join('')).toContain('job-replacement');
    mocks.fetch.mockResolvedValueOnce(response(snapshot('completed', { id: 'job-replacement' })));
    await convertDocument(file());
    expect(mocks.fetch.mock.lastCall?.[0]).toBe('/api/convert/jobs/job-replacement');
  });

  it('isolates persisted jobs by account and stops polling if the signed-in account changes', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('completed')));
    await convertDocument(file());
    mocks.owner = 'owner-b';
    mocks.fetch.mockResolvedValueOnce(response(snapshot('queued')));
    const pending = convertDocument(file());
    const rejected = expect(pending).rejects.toThrow('계정이 바뀌었어요');
    await advance(0);
    expect(mocks.fetch.mock.calls[1][1].method).toBe('POST');
    mocks.owner = 'owner-c';
    await advance(2000);
    await rejected;
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it('restarts an expired stored job and never restarts a forbidden job', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('partial')));
    await convertDocument(file());
    mocks.fetch.mockResolvedValueOnce(new Response('{}', { status: 410 }))
      .mockResolvedValueOnce(response(snapshot('completed', { id: 'job-2' })));
    await convertDocument(file());
    expect(mocks.fetch.mock.calls[2][1].method).toBe('POST');
    mocks.fetch.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await expect(convertDocument(file())).rejects.toThrow('403');
    expect(mocks.fetch).toHaveBeenCalledTimes(4);
  });

  it('backs off on temporary polling failures without reuploading', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('queued')))
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'Retry-After': '4' } }))
      .mockResolvedValueOnce(response(snapshot('completed')));
    const pending = convertDocument(file());
    await advance(2000);
    await advance(3999);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(await pending).toEqual(completeResult);
    expect(mocks.fetch.mock.calls.filter(call => call[1].method === 'POST')).toHaveLength(1);
  });

  it('deduplicates concurrent requests for the same account and file', async () => {
    mocks.fetch.mockResolvedValueOnce(response(snapshot('queued'))).mockResolvedValueOnce(response(snapshot('completed')));
    const first = convertDocument(file());
    const second = convertDocument(file());
    await advance(2000);
    expect(await first).toEqual(await second);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it('reads plain text directly without auth or backend calls', async () => {
    expect(await convertDocument(file('notes.md', '# Notes'))).toEqual({ markdown: '# Notes' });
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
