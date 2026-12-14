import { conversionPartialMessage, conversionProgressLabel, type ConversionResult, type ConversionSnapshot } from '../services/pdfToMarkdown';

type Props = {
  fileName?: string;
  progress?: ConversionSnapshot;
  partial?: ConversionResult;
  result?: ConversionResult;
  error?: string;
  busy?: boolean;
  onRetry?: () => void;
};

export default function ConversionStatus({ fileName, progress, partial, result, error, busy = false, onRetry }: Props) {
  const inProgress = progress && (progress.status === 'queued' || progress.status === 'running');
  const uncertain = result?.analysis?.uncertain_pages ?? [];
  return (
    <section aria-label={fileName ? `${fileName} 분석 상태` : '파일 분석 상태'} style={{ fontSize: 12, lineHeight: 1.6, color: 'var(--color-text-secondary)' }}>
      {fileName && <strong style={{ display: 'block', overflowWrap: 'anywhere' }}>{fileName}</strong>}
      {inProgress && <div role="status" aria-live="polite">
        {conversionProgressLabel(progress)}
        {progress.progress.total > 0 && <progress aria-label="전체 페이지 분석 진행" max={progress.progress.total}
          value={Math.min(progress.progress.completed, progress.progress.total)} style={{ display: 'block', width: '100%', marginTop: 6 }} />}
      </div>}
      {result?.analysis?.complete && <div role="status">
        <strong>{uncertain.length ? `분석 완료 · ${uncertain.length}개 페이지 확인 필요` : '분석 완료'}</strong>
        {uncertain.length > 0 && <p style={{ margin: '6px 0' }}>{uncertain.join(', ')}페이지에 확인이 필요한 내용이 있어요. 본문의 [확인필요] 표시를 살펴봐 주세요.</p>}
        {!!result.analysis.warnings.length && <ul style={{ margin: '6px 0', paddingLeft: 20 }}>
          {result.analysis.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>}
      </div>}
      {partial && <>
        <p role="status" style={{ margin: '6px 0', color: 'var(--color-amber-deep)' }}><strong>일부 분석 완료</strong> · {conversionPartialMessage(partial)}</p>
        {!!partial.analysis?.warnings.length && <ul style={{ margin: '6px 0', paddingLeft: 20 }}>
          {partial.analysis.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
        </ul>}
        <p style={{ margin: '6px 0' }}>완료된 페이지는 아래에서 확인할 수 있어요. 다시 시도하면 남은 분석을 이어서 진행해요. 새로고침한 경우 같은 파일을 선택해 주세요.</p>
        <details>
          <summary style={{ cursor: 'pointer' }}>부분 분석 본문 확인</summary>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 240, overflow: 'auto', padding: 12,
            border: '1px solid var(--color-border-soft)', borderRadius: 8, fontFamily: 'inherit', background: 'var(--color-muted-surface)' }}>{partial.markdown || '아직 확인할 수 있는 본문이 없어요.'}</pre>
        </details>
      </>}
      {error && <p role="alert" style={{ margin: '6px 0', color: 'var(--color-danger)' }}>{error}</p>}
      {onRetry && (partial || error) && <button type="button" disabled={busy} onClick={onRetry}
        style={{ marginTop: 8, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--color-border-soft)',
          background: 'var(--color-card)', color: 'var(--color-text)', cursor: busy ? 'default' : 'pointer' }}>
        {busy ? '분석 중...' : partial ? '남은 분석 다시 시도' : '다시 시도'}
      </button>}
    </section>
  );
}
