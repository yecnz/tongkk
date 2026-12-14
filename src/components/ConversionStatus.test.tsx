// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConversionStatus from './ConversionStatus';
import type { ConversionResult, ConversionSnapshot } from '../services/pdfToMarkdown';

let root: Root;
let container: HTMLDivElement;
const partial: ConversionResult = { markdown: '<script>safe text</script>\n완료된 페이지 내용', analysis: {
  total_pages: 400, completed_pages: 398, detail_pages: 45, verified_pages: 2, failed_pages: [117, 203], warnings: ['작은 글씨를 재확인해야 해요.'], complete: false,
} };
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); });

describe('document conversion progress and incomplete results', () => {
  it.each([['basic', '전체 페이지 분석'], ['detail', '그림·표 자세히 분석'], ['verify', '내용 재확인']])('shows the %s stage and total-page coverage', async (stage, label) => {
    const progress: ConversionSnapshot = { id: 'job', status: 'running', progress: { stage, completed: 398, total: 400, detail: 45, verified: 2 } };
    await act(async () => root.render(h(ConversionStatus, { fileName: '강의자료.pdf', progress })));
    expect(container.querySelector('[role=status]')?.textContent).toContain(label);
    expect(container.textContent).toContain('398/400페이지');
    expect(container.querySelector('progress')?.getAttribute('max')).toBe('400');
    expect(container.querySelector('progress')?.getAttribute('value')).toBe('398');
  });

  it('preserves readable partial content, lists every missing page and offers retry without claiming completion', async () => {
    const retry = vi.fn();
    await act(async () => root.render(h(ConversionStatus, { fileName: '강의자료.pdf', partial, onRetry: retry })));
    expect(container.textContent).toContain('일부 분석 완료');
    expect(container.textContent).toContain('117, 203페이지');
    expect(container.textContent).toContain('작은 글씨를 재확인해야 해요.');
    expect(container.querySelector('pre')?.textContent).toBe(partial.markdown);
    expect(container.querySelector('script')).toBeNull();
    await act(async () => container.querySelector('button')!.click());
    expect(retry).toHaveBeenCalledTimes(1);
    await act(async () => root.render(h(ConversionStatus, { partial, onRetry: retry, busy: true })));
    expect(container.querySelector('button')?.disabled).toBe(true);
  });

  it('exposes a failed request and its retry action', async () => {
    const retry = vi.fn();
    await act(async () => root.render(h(ConversionStatus, { error: '연결을 다시 확인해 주세요.', onRetry: retry })));
    expect(container.querySelector('[role=alert]')?.textContent).toBe('연결을 다시 확인해 주세요.');
    expect(container.querySelector('button')?.textContent).toBe('다시 시도');
  });

  it('distinguishes completed uncertain pages from failures and does not demand a retry', async () => {
    const result: ConversionResult = { markdown: '값: [확인필요]', analysis: { ...partial.analysis!, completed_pages: 400, complete: true, failed_pages: [], uncertain_pages: [117, 203] } };
    await act(async () => root.render(h(ConversionStatus, { result, onRetry: vi.fn() })));
    expect(container.textContent).toContain('분석 완료 · 2개 페이지 확인 필요');
    expect(container.textContent).toContain('[확인필요]');
    expect(container.textContent).toContain('117, 203페이지');
    expect(container.querySelector('button')).toBeNull();
  });
});
