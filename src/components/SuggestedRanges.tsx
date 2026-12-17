import type { Scope } from '../services/learningSessions';
import { rangeKey, type SuggestedRange } from '../utils/learningScope';
import './SuggestedRanges.css';

type Props = {
  ranges: SuggestedRange[];
  selected?: Scope | null;
  disabled: boolean;
  onSelect: (input: string) => void;
  preparationStatuses?: Map<string, string>;
};

export default function SuggestedRanges({ ranges, selected, disabled, onSelect, preparationStatuses }: Props) {
  if (!ranges.length) return null;
  const active = rangeKey(selected);
  return <section className="suggested-ranges" aria-label="추천 범위">
    <div className="suggested-ranges-heading">
      <strong>추천 범위 {ranges.length}개</strong>
      <span>한 번에 한 범위 선택</span>
    </div>
    <div className="suggested-range-options">
      {ranges.map(range => {
        const progress = range.progress?.status;
        const status = preparationStatuses?.get(range.key) ?? (progress === 'completed'
          ? '학습 완료' : progress === 'preparing' ? '학습 준비 중' : progress ? '학습 중' : '');
        return <button key={range.key} type="button" aria-pressed={range.key === active}
          disabled={disabled} onClick={() => onSelect(range.input)}>
          <span>{range.label}</span>
          <small>{status && <strong>{status} · </strong>}{range.chars.toLocaleString()}자</small>
        </button>;
      })}
    </div>
  </section>;
}
