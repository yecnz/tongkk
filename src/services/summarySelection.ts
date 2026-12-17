import type { SavedSummary } from './summaries';
import { formatLearningNumbers } from '../utils/learningScope';

// 자동 준비의 구간 요약은 page_range가 비어 있어도 전체 요약이 아니다.
export function summaryRangeLabel(summary: SavedSummary): string {
  const units = summary.generationConfig?.unit_numbers;
  if (Array.isArray(units) && units.length) {
    if (!units.every(n => Number.isSafeInteger(n) && n > 0)) return '선택 구간';
    return '구간 ' + formatLearningNumbers(units, Infinity);
  }
  const configured = summary.generationConfig?.pages;
  const pages = summary.pageRange?.trim() || (typeof configured === 'string' ? configured.trim() : '');
  if (!pages || pages === '전체' || pages.toLowerCase() === 'all') return '';
  const compact = /^\d+(?:\s*,\s*\d+)*$/.test(pages)
    ? formatLearningNumbers(pages.split(',').map(Number), Infinity) : pages;
  return compact + '쪽';
}

export function scopedSummaryTitle(summary: SavedSummary, title: string) {
  const scope = summaryRangeLabel(summary);
  return scope ? title + ' · ' + scope : title;
}

export function selectSavedSummary(summaries: SavedSummary[], requested: Pick<SavedSummary, 'id' | 'materialIds'> & { template?: SavedSummary['template'] }) {
  if (requested.id) return summaries.find(summary => summary.id === requested.id);
  const materialIds = [...(requested.materialIds || [])].sort();
  return summaries.filter(summary => {
    const ids = [...(summary.materialIds || [])].sort();
    return (!requested.template || summary.template === requested.template)
      && ids.length === materialIds.length && ids.every((id, index) => id === materialIds[index]);
  }).sort((a, b) => b.createdAt - a.createdAt)[0];
}
