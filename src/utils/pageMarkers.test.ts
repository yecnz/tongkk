import { expect, it } from 'vitest';
import { pageRangeError } from './pageMarkers';

const markdown = '<!-- p.1 -->내용<!-- p.2 -->본문<!-- Slide number: 4 -->그림<!-- p.1 -->분석';

it('accepts the entire source, reversed ranges and a mix of slide and PDF page markers', () => {
  for (const input of ['', '전체', ' 2 - 1, 4 ', '1,1']) expect(pageRangeError(input, markdown)).toBe('');
});

it('rejects missing pages and malformed or oversized ranges before full-source fallback', () => {
  expect(pageRangeError('1-4', markdown)).toContain('3');
  for (const input of ['5', '1-2,', '2, 1x', '0', '1-999999999', '999999999999999999']) {
    expect(pageRangeError(input, markdown)).not.toBe('');
  }
});
