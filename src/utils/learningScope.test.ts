import { describe, expect, it } from 'vitest';
import type { Scopes } from '../services/learningSessions';
import { formatLearningNumbers, learningPageNumbers, rangeKey, resolveLearningScope, suggestLearningRanges } from './learningScope';

const scopes = (units: Scopes['units'], max_chars = 12000): Scopes => ({
  material_name: '자료', source_hash: 'source-hash', total_chars: units.reduce((sum, unit) => sum + unit.chars, 0), max_chars, units,
});
const unit = (id: string, page: number | null, chars = 100) => ({ id, page, chars, label: id });

describe('suggested ranges', () => {
  it('uses the server limit and separators, and avoids splitting exactly at the limit', () => {
    const source = scopes([unit('a', 1, 5), unit('b', 2, 5)], 12);
    expect(suggestLearningRanges(source)).toEqual([]);
    expect(suggestLearningRanges({ ...source, max_chars: 11 }).map(r => r.input)).toEqual(['1', '2']);
  });

  it('keeps duplicate markers in original order and matches the exact session scope', () => {
    const source = scopes([unit('a', 1), unit('b', 2), unit('c', 4), unit('d', 1), unit('e', 2)], 406);
    source.progress = [{ session_id: 'done', unit_ids: ['a', 'b', 'd', 'e'], status: 'completed' }];
    const ranges = suggestLearningRanges(source);
    expect(ranges.map(r => r.input)).toEqual(['1-2', '4']);
    expect(ranges[0].progress?.status).toBe('completed');
    expect(ranges[1].progress).toBeUndefined();
  });

  it('keeps a preamble and makes the sections of one oversize page independently selectable', () => {
    const source = scopes([unit('intro', null), unit('first', 1, 9000), unit('second', 1, 6000), unit('last', 2)]);
    const ranges = suggestLearningRanges(source);
    expect(ranges.map(r => r.input)).toEqual(['구간 1', '구간 2', '구간 3', '2']);
    expect(ranges.map(r => resolveLearningScope(r.input, source).scope)).toEqual([
      { type: 'units', unit_ids: ['intro'] }, { type: 'units', unit_ids: ['first'] },
      { type: 'units', unit_ids: ['second'] }, { type: 'pages', pages: [2] },
    ]);
  });

  it('produces a complete, disjoint cover for 400 sparse pages without truncated inputs', () => {
    const source = scopes(Array.from({ length: 400 }, (_, i) => unit('u' + i, 1000 + 2 * i, 40)));
    const selected = suggestLearningRanges(source).flatMap(range => {
      expect(range.input.length).toBeLessThanOrEqual(1000);
      const resolved = resolveLearningScope(range.input, source);
      expect(rangeKey(resolved.scope)).toBe(range.key);
      expect(resolved.chars).toBe(range.chars);
      return resolved.scope!.pages!;
    });
    expect(selected).toEqual(learningPageNumbers(source));
  });

  it('caps explicit unit counts even for very short paragraphs and long materials', () => {
    const source = scopes(Array.from({ length: 250 }, (_, i) => unit('u' + i, null, 50)));
    const ranges = suggestLearningRanges(source);
    expect(ranges.map(r => r.input)).toEqual(['1-100', '101-200', '201-250']);
    expect(ranges.flatMap(r => resolveLearningScope(r.input, source).scope!.unit_ids!)).toEqual(source.units.map(u => u.id));
  });
});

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
