import { workflowRequest, WorkflowError } from './workflow';
import { requireSupabaseUser } from './supabase';
import type { ConversionSnapshot } from './pdfToMarkdown';

export type SourceDraft = { id: string; course_id: string; external_id: string; title: string; markdown: string;
  status: 'ready' | 'applied' | 'discarded'; material_id: string | null; source_modified: string; notices: string[] };
export type SourceImport = { status: 'analyzing'; import_id: string; course_id: string; title: string; job: ConversionSnapshot };

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}

/** HTTP requests are short; analysis itself has no whole-document timeout. */
export async function sourceImportRequest<T>(owner: string, path: string, method: string, body: unknown, signal: AbortSignal): Promise<T> {
  const check = async () => {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if ((await requireSupabaseUser()).id !== owner) throw new Error('로그인 계정이 바뀌었어요. 자료를 다시 선택해 주세요.');
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  };
  await check();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  const timer = setTimeout(abort, method === 'POST' && path.endsWith('/imports') ? 90_000 : 25_000);
  try {
    const result = await workflowRequest<T>(path, method, body, controller.signal);
    await check();
    return result;
  } catch (error) {
    if (controller.signal.aborted && !signal.aborted) {
      throw new DOMException('진행 상태를 확인하는 시간이 초과됐어요. 같은 자료를 선택하면 이어서 확인할 수 있어요.', 'TimeoutError');
    }
    throw error;
  } finally { clearTimeout(timer); signal.removeEventListener('abort', abort); }
}

export async function finishSourceImport(owner: string, base: string, initial: SourceImport, signal: AbortSignal,
  onProgress: (value: SourceImport) => void): Promise<SourceDraft | null> {
  let current = initial;
  let failures = 0;
  while (!signal.aborted) {
    const job = current.job;
    if (!job || !['queued', 'running', 'completed', 'partial', 'failed'].includes(job.status) || !job.progress
      || ![job.progress.completed, job.progress.total, job.progress.detail, job.progress.verified].every(Number.isFinite)) {
      throw new Error('분석 상태를 확인하지 못했어요. 자료를 다시 선택해 주세요.');
    }
    onProgress(current);
    if (job.status === 'partial' || job.status === 'failed') return null;
    if (job.status === 'completed') {
      if (!job.result?.analysis?.complete || job.result.analysis.failed_pages.length) {
        throw new Error('아직 완료되지 않은 분석이에요. 자료를 다시 선택해 주세요.');
      }
      return sourceImportRequest<SourceDraft>(owner, `${base}/imports/${encodeURIComponent(current.import_id)}/complete`, 'POST', undefined, signal);
    }
    const seconds = job.poll_after_seconds;
    await pause(typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(250, seconds * 1000) : 2000, signal);
    try {
      current = await sourceImportRequest<SourceImport>(owner, `${base}/imports/${encodeURIComponent(current.import_id)}`, 'GET', undefined, signal);
      failures = 0;
    } catch (error) {
      const transient = error instanceof TypeError || error instanceof DOMException && ['AbortError', 'TimeoutError'].includes(error.name)
        || error instanceof WorkflowError && [408, 429, 500, 502, 503, 504, 522, 524].includes(error.status);
      if (!signal.aborted && transient && ++failures < 5) continue;
      throw error;
    }
  }
  throw new DOMException('Aborted', 'AbortError');
}
