import { useId } from 'react';

type PageRangeFieldProps = {
  idPrefix?: string;
  label?: string;
  describedBy?: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
  disabled?: boolean;
  maxLength?: number;
};

export function PageRangeField({ idPrefix, label = '페이지 범위', describedBy, value, onChange, hint, error, disabled, maxLength = 4000 }: PageRangeFieldProps) {
  const generatedId = useId();
  const id = idPrefix || generatedId;
  const descriptions = [error && `${id}-error`, `${id}-hint`, describedBy].filter(Boolean).join(' ');
  return <div className="workflow-surface workflow-field">
    <label htmlFor={`${id}-range`}>{label}</label>
    <input id={`${id}-range`} type="text" autoComplete="off" spellCheck={false} value={value} disabled={disabled} maxLength={maxLength}
      placeholder="예: 1-5, 8" onChange={event => onChange(event.target.value)}
      aria-invalid={Boolean(error)} aria-describedby={descriptions} />
    {error && <p id={`${id}-error`} role="alert" className="workflow-field-error">{error}</p>}
    <p id={`${id}-hint`} className="workflow-muted">{hint || '비워 두거나 ‘전체’를 입력하면 전체 범위를 사용해요.'}</p>
  </div>;
}
