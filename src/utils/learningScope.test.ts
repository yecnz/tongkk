import { describe, expect, it } from 'vitest';
import type { Scopes } from '../services/learningSessions';
import { formatLearningNumbers, learningPageNumbers, resolveLearningScope } from './learningScope';

const scopes = (units: Scopes['units'], max_chars = 12000): Scopes => ({
  material_name: '자료', source_hash: 'source-hash', total_chars: units.reduce((sum, unit) => sum + unit.chars, 0), max_chars, units,
});
const unit = (id: string, page: number | null, chars = 100) => ({ id, page, chars, label: id });

describe('page ranges', () => {
  it('counts seven unique pages and includes both native and visual units for each selected page', () => {
    const source = scopes([
      ...Array.from({ length: 7 }, (_, index) => unit(`native-${index + 1}`, index + 1, 100)),
      ...Array.from({ length: 7 }, (_, index) => unit(`visual-${index + 1}`, index + 1, 200)),
    ]);
    expect(learningPageNumbers(source)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(resolveLearningScope('1', source)).toMatchObject({ scope: { type: 'pages', pages: [1] }, count: 1, chars: 302, error: '' });
    expect(resolveLearningScope('1-2, 2', source)).toMatchObject({ scope: { type: 'pages', pages: [1, 2] }, count: 2, chars: 606 });
  });

  it('accepts comma ranges, spaces and reversed ranges, and removes duplicates', () => {
    const source = scopes(Array.from({ length: 12 }, (_, index) => unit(`u${index + 1}`, index + 1)));
    expect(resolveLearningScope(' 3 - 1, 8, 10-12, 2 ', source).scope)
      .toEqual({ type: 'pages', pages: [1, 2, 3, 8, 10, 11, 12] });
  });

  it('keeps explicit pages distinct from all, which also includes an unnumbered preamble', () => {
    const source = scopes([unit('preamble', null, 50), unit('page-1', 1, 100), unit('visual-1', 1, 20)]);
    expect(resolveLearningScope('1', source)).toMatchObject({ scope: { type: 'pages', pages: [1] }, chars: 122 });
    for (const input of ['', ' ', '전체', ' 전체 ']) {
      expect(resolveLearningScope(input, source)).toMatchObject({ scope: { type: 'all' }, chars: 174, all: true });
    }
  });

  it.each(['0', '-1', '1.5', '1,', '1,,2', '1-2-3', 'abc', '1 2', '1e2', '전체,1', '9007199254740992'])('rejects invalid syntax: %s', input => {
    const result = resolveLearningScope(input, scopes([unit('one', 1), unit('two', 2)]));
    expect(result.scope).toBeNull();
    expect(result.error).not.toBe('');
  });

  it('rejects nonexistent pages even when they lie between available first/last pages', () => {
    const source = scopes([unit('one', 1), unit('three', 3)]);
    expect(resolveLearningScope('1-3', source).error).toContain('없는 페이지예요: 2');
    expect(formatLearningNumbers(learningPageNumbers(source))).toBe('1, 3');
  });

  it('bounds expansion and observes the server limit while allowing all without an explicit page list', () => {
    const source = scopes(Array.from({ length: 400 }, (_, index) => unit(`u${index + 1}`, index + 1, 1)));
    expect(resolveLearningScope('1-1000000000', source).error).toContain('300페이지');
    expect(resolveLearningScope('1-301', source).scope).toBeNull();
    expect(resolveLearningScope('1-300', source).scope?.pages).toHaveLength(300);
    expect(resolveLearningScope('전체', source).scope).toEqual({ type: 'all' });
  });

  it('counts all duplicate page units and join separators against the character limit', () => {
    const source = scopes([unit('native', 1, 8000), unit('visual', 1, 4000)]);
    const result = resolveLearningScope('1', source);
    expect(result.chars).toBe(12002);
    expect(result.scope).toBeNull();
    expect(result.error).toContain('12,000자');
  });
});

describe('text without page markers', () => {
  it('maps visible one-based unit numbers to stable source unit IDs without inventing pages', () => {
    const source = scopes([unit('u0', null), unit('u101', null), unit('u203', null)]);
    expect(resolveLearningScope('2-3', source)).toMatchObject({
      mode: 'units', scope: { type: 'units', unit_ids: ['u101', 'u203'] }, count: 2, chars: 202,
    });
    expect(resolveLearningScope('4', source).error).toContain('없는 구간');
  });

  it('observes the 100-unit schema limit but permits all within the character budget', () => {
    const source = scopes(Array.from({ length: 101 }, (_, index) => unit(`u${index}`, null, 1)));
    expect(resolveLearningScope('1-101', source).error).toContain('100개 구간');
    expect(resolveLearningScope('전체', source).scope).toEqual({ type: 'all' });
  });

  it('rejects an empty source and counts joins even when total_chars is within the limit', () => {
    expect(resolveLearningScope('', scopes([])).scope).toBeNull();
    const source = scopes([unit('a', null, 6000), unit('b', null, 6000)]);
    expect(source.total_chars).toBe(12000);
    expect(resolveLearningScope('', source).error).toContain('범위를 줄여');
  });
});
