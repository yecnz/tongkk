import { expect, it } from 'vitest';
import type { SavedSummary } from './summaries';
import { defaultQuizSource, quizSummaries, quizSummarySource } from './quizSources';
import { scopedSummaryTitle, summaryRangeLabel } from './summarySelection';

const material = { id: 'doc', name: 'lecture.pdf' };
const whole: SavedSummary = { id: 'whole', template: 'GENERAL', materialIds: ['doc'], content: '전체 내용', createdAt: 1 };
const unit = { ...whole, id: 'unit', createdAt: 2, content: '구간 내용', generationConfig: { unit_numbers: [1, 2, 3, 6] } };
const page = { ...whole, id: 'page', createdAt: 3, content: '일부 페이지', pageRange: '4,5,6' };

it('다른 범위의 요약을 구분하고 기본 출처로 전체 요약만 선택한다', () => {
  const choices = quizSummaries(material, [whole, unit, page]);
  expect(choices.map(summaryRangeLabel)).toEqual(['4-6쪽', '구간 1-3, 6', '']);
  expect(defaultQuizSource(choices)).toBe(quizSummarySource(whole));
  expect(defaultQuizSource(quizSummaries(material, [unit, page]), 'GENERAL')).toBe('raw');
  expect(scopedSummaryTitle(unit, '일반 요약')).toBe('일반 요약 · 구간 1-3, 6');
  expect(scopedSummaryTitle(whole, '일반 요약')).toBe('일반 요약');
});

it('요약 화면에서 선택한 버전은 같은 범위의 새 요약이 있어도 유지한다', () => {
  const newer = { ...page, id: 'newer', pageRange: '4-6', createdAt: 4 };
  expect(quizSummaries(material, [page, newer, whole])).toEqual([newer, whole]);
  const choices = quizSummaries(material, [page, newer, whole], page.id);
  const source = defaultQuizSource(choices, 'GENERAL', page.id);
  expect(choices.find(summary => quizSummarySource(summary) === source)?.id).toBe(page.id);
  expect(defaultQuizSource(choices, 'GENERAL', 'deleted')).toBe('raw');
});

it('메타데이터에만 범위가 남아 있어도 부분 요약을 기본 출처에서 제외한다', () => {
  const partial = { ...whole, generationConfig: { pages: '1-4, 8' } };
  expect(defaultQuizSource([partial])).toBe('raw');
  expect(summaryRangeLabel(partial)).toBe('1-4, 8쪽');
  expect(defaultQuizSource([{ ...whole, pageRange: '전체' }])).toBe(quizSummarySource(whole));
});

it('같은 이름의 다른 버전, 합본, 마인드맵은 한 자료의 출제 선택지로 노출하지 않는다', () => {
  const legacy = { ...whole, materialNames: [material.name], materialIds: undefined };
  expect(quizSummaries(material, [
    { ...legacy, materialIds: ['old'] }, { ...whole, materialIds: ['doc', 'other'] },
    { ...whole, template: 'MINDMAP' }, legacy,
  ])).toEqual([legacy]);
});
