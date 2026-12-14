import { expect, it } from 'vitest';
import { selectSavedSummary } from './summarySelection';
import type { SavedSummary } from './summaries';

const rows: SavedSummary[] = [
  { id: 'chosen', template: 'GENERAL', materialIds: ['m'], content: '선택한 요약', createdAt: 1 },
  { id: 'newer', template: 'GENERAL', materialIds: ['m'], content: '다른 요약', createdAt: 2 },
];
it('opens the chosen summary even when a newer summary has matching materials', () => {
  expect(selectSavedSummary(rows, { id: 'chosen', materialIds: ['m'] })?.content).toBe('선택한 요약');
  expect(selectSavedSummary(rows, { id: 'deleted', materialIds: ['m'] })).toBeUndefined();
});
it('uses the newest matching summary only for older links without an ID', () => {
  expect(selectSavedSummary(rows, { materialIds: ['m'] })?.id).toBe('newer');
});
