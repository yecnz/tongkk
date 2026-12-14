import { BACKEND_URL, getAuthRequestHeaders, parseApiError } from './backend';
import { requireSupabaseUser } from './supabase';

export type ConversionAnalysis = {
  total_pages: number;
  completed_pages: number;
  detail_pages: number;
  verified_pages: number;
  failed_pages: number[];
  uncertain_pages?: number[];
  warnings: string[];
  complete: boolean;
};
export type ConversionResult = { markdown: string; analysis?: ConversionAnalysis };
export type ConversionSnapshot = {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed';
  progress: { stage: string; completed: number; total: number; detail: number; verified: number };
  result?: ConversionResult;
  error?: string;
  poll_after_seconds?: number;
};
export type ConversionOptions = { onProgress?: (snapshot: ConversionSnapshot) => void; retry?: boolean };

const PENDING_PREFIX = 'tongkk:conversion:v1:';
const RETENTION_MS = 24 * 60 * 60 * 1000;
const active = new Map<string, { promise: Promise<ConversionResult>; listeners: Set<NonNullable<ConversionOptions['onProgress']>> }>();

export function conversionProgressLabel(snapshot: ConversionSnapshot): string {
  const { stage, completed, total, detail, verified } = snapshot.progress;
  if (snapshot.status === 'queued') return '분석 대기 중';
  const labels: Record<string, string> = {
    preparing: '파일 준비 중', basic: '전체 페이지 분석', detail: '그림·표 자세히 분석', verify: '내용 재확인', complete: '분석 완료',
  };
  return `${labels[stage] || '파일 분석 중'}${total > 0 ? ` · ${completed}/${total}페이지` : ''}`
    + (detail > 0 ? ` · 상세 ${detail}페이지` : '') + (verified > 0 ? ` · 재확인 ${verified}페이지` : '');
}

export function conversionPartialMessage(result: ConversionResult): string {
  const analysis = result.analysis;
  if (!analysis) return '일부 내용을 분석하지 못했어요. 다시 분석해 주세요.';
  const failed = analysis.failed_pages;
  const pages = failed.length ? ` 미완료: ${failed.join(', ')}페이지.` : '';
  return `${analysis.completed_pages}/${analysis.total_pages}페이지 분석 결과를 보관했어요.${pages} 완성된 자료로 저장하기 전에 다시 분석해 주세요.`;
}

export class PartialConversionError extends Error {
  constructor(public result: ConversionResult) {
    super(conversionPartialMessage(result));
    this.name = 'PartialConversionError';
  }
}

async function fingerprint(file: File): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function readJob(key: string): string | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || 'null') as { id?: unknown; savedAt?: number } | null;
    return typeof saved?.id === 'string' && saved.id && Date.now() - (saved.savedAt || 0) < RETENTION_MS ? saved.id : null;
  } catch { return null; }
}

function rememberJob(key: string, id: string | null): void {
  try {
    if (id) sessionStorage.setItem(key, JSON.stringify({ id, savedAt: Date.now() }));
    else sessionStorage.removeItem(key);
  } catch { /* 재개 메타데이터를 저장하지 못해도 현재 변환은 계속한다. */ }
}

async function checkOwner(owner: string): Promise<void> {
  if ((await requireSupabaseUser()).id !== owner) throw new Error('로그인 계정이 바뀌었어요. 현재 계정에서 파일을 다시 선택해 주세요.');
}

async function request(owner: string, path: string, method = 'GET', body?: FormData): Promise<Response> {
  await checkOwner(owner);
  const headers = await getAuthRequestHeaders();
  const controller = new AbortController();
  // 업로드/상태 조회 한 번의 제한이다. 수백 페이지 작업 전체에는 시간 제한을 걸지 않는다.
  const timeout = setTimeout(() => controller.abort(), body ? 90_000 : 20_000);
  try {
    const response = await fetch(`${BACKEND_URL}/convert/jobs${path}`, { method, headers, body, signal: controller.signal });
    await checkOwner(owner);
    return response;
  } finally { clearTimeout(timeout); }
}

function retryDelay(response: Response, snapshot?: ConversionSnapshot): number {
  const header = response.headers.get('Retry-After');
  if (header) {
    const seconds = Number(header);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(delay) && delay >= 0) return Math.max(250, delay);
  }
  const seconds = snapshot?.poll_after_seconds;
  return typeof seconds === 'number' && Number.isFinite(seconds) && seconds >= 0 ? Math.max(250, seconds * 1000) : 2000;
}

async function readSnapshot(response: Response): Promise<ConversionSnapshot> {
  if (!response.ok) throw new Error(await parseApiError(response));
  const data = await response.json() as ConversionSnapshot;
  if (!data || typeof data.id !== 'string' || !data.id || !['queued', 'running', 'completed', 'partial', 'failed'].includes(data.status)
    || !data.progress || typeof data.progress.stage !== 'string'
    || ![data.progress.completed, data.progress.total, data.progress.detail, data.progress.verified].every(value => Number.isFinite(value) && value >= 0)) {
    throw new Error('파일 분석 상태를 확인하지 못했어요. 같은 파일을 다시 선택해 주세요.');
  }
  return data;
}

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function runConversion(file: File, owner: string, key: string, options: ConversionOptions): Promise<ConversionResult> {
  let id = readJob(key);
  let response: Response;
  if (id) {
    response = await request(owner, `/${encodeURIComponent(id)}`);
    if (response.status === 404 || response.status === 410) { rememberJob(key, null); id = null; }
  }
  if (!id) {
    const body = new FormData();
    body.append('file', file);
    response = await request(owner, '', 'POST', body);
  }
  let snapshot = await readSnapshot(response!);
  rememberJob(key, snapshot.id);
  if (options.retry && (snapshot.status === 'partial' || snapshot.status === 'failed')) {
    response = await request(owner, `/${encodeURIComponent(snapshot.id)}/retry`, 'POST');
    snapshot = await readSnapshot(response);
    rememberJob(key, snapshot.id);
  }
  let connectionFailures = 0;
  while (true) {
    await checkOwner(owner);
    options.onProgress?.(snapshot);
    if (snapshot.status === 'completed' || snapshot.status === 'partial') {
      const analysis = snapshot.result?.analysis;
      if (!snapshot.result || typeof snapshot.result.markdown !== 'string' || !analysis
        || ![analysis.total_pages, analysis.completed_pages, analysis.detail_pages, analysis.verified_pages].every(value => Number.isFinite(value) && value >= 0)
        || typeof analysis.complete !== 'boolean' || !Array.isArray(analysis.failed_pages) || !analysis.failed_pages.every(page => Number.isInteger(page) && page > 0)
        || analysis.uncertain_pages !== undefined && (!Array.isArray(analysis.uncertain_pages) || !analysis.uncertain_pages.every(page => Number.isInteger(page) && page > 0))
        || !Array.isArray(analysis.warnings) || !analysis.warnings.every(warning => typeof warning === 'string')) {
        throw new Error('파일 분석 결과를 확인하지 못했어요. 같은 파일을 다시 선택해 주세요.');
      }
      // 서버가 partial을 표시한 경우 analysis.complete가 잘못 true여도 완성으로 취급하지 않는다.
      return { ...snapshot.result, analysis: { ...analysis, complete: snapshot.status === 'completed' && analysis.complete && analysis.failed_pages.length === 0 } };
    }
    if (snapshot.status === 'failed') throw new Error(snapshot.error || '파일 분석에 실패했어요. 같은 파일로 다시 시도해 주세요.');
    await pause(retryDelay(response!, snapshot));
    try {
      response = await request(owner, `/${encodeURIComponent(snapshot.id)}`);
      if ([408, 429, 500, 502, 503, 504, 522, 524].includes(response.status)) {
        if (++connectionFailures >= 5) throw new Error('분석 진행 상태를 확인하지 못했어요. 잠시 후 같은 파일을 선택하면 이어서 확인할 수 있어요.');
        continue;
      }
      snapshot = await readSnapshot(response);
      rememberJob(key, snapshot.id);
      connectionFailures = 0;
    } catch (err) {
      if (err instanceof TypeError || err instanceof DOMException && err.name === 'AbortError') {
        if (++connectionFailures < 5) continue;
        throw new Error('서버 연결이 끊겼어요. 같은 파일을 다시 선택하면 진행 중인 분석을 이어서 확인할 수 있어요.');
      }
      throw err;
    }
  }
}

/** 완료/부분 완료를 구분하고, 동일 계정·파일의 작업을 재개한다. 본문과 인증 토큰은 브라우저 저장소에 쓰지 않는다. */
export async function convertDocument(file: File, options: ConversionOptions = {}): Promise<ConversionResult> {
  if (/\.(txt|md)$/i.test(file.name)) return { markdown: await file.text() };
  const owner = (await requireSupabaseUser()).id;
  // 서버도 확장자를 포함해 캐시를 구분한다. 동일 바이트라도 PDF/PPT 등 파서가 다르면 다른 작업이다.
  const suffix = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')).toLowerCase() : '';
  const key = `${PENDING_PREFIX}${encodeURIComponent(owner)}:${encodeURIComponent(suffix)}:${await fingerprint(file)}`;
  const ongoing = active.get(key);
  if (ongoing) {
    if (options.onProgress) ongoing.listeners.add(options.onProgress);
    try { return await ongoing.promise; } finally { if (options.onProgress) ongoing.listeners.delete(options.onProgress); }
  }
  const listeners = new Set<NonNullable<ConversionOptions['onProgress']>>();
  if (options.onProgress) listeners.add(options.onProgress);
  const promise = runConversion(file, owner, key, { ...options, onProgress: snapshot => listeners.forEach(listener => listener(snapshot)) });
  active.set(key, { promise, listeners });
  try { return await promise; }
  catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw new Error('파일 업로드 또는 상태 조회가 지연되고 있어요. 같은 파일을 다시 선택해 진행 상태를 확인해 주세요.');
    if (err instanceof TypeError) throw new Error('서버에 연결하지 못했어요. 연결을 확인하고 같은 파일을 다시 선택해 주세요.');
    throw err;
  } finally { active.delete(key); }
}

/** 기존 문자열 호출부도 부분 결과를 완성된 본문으로 저장하지 않도록 실패를 알린다. */
export async function extractMarkdownFromPDF(file: File): Promise<string> {
  const result = await convertDocument(file);
  if (result.analysis && !result.analysis.complete) throw new PartialConversionError(result);
  return result.markdown;
}
