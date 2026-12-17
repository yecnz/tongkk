import type { RangeProgress, Scope, Scopes } from '../services/learningSessions';

export const MAX_LEARNING_SCOPE_INPUT = 2000;
const MAX_PAGES = 300;
const MAX_UNITS = 100;

export type LearningScopeSelection = {
  mode: 'pages' | 'units';
  scope: Scope | null;
  chars: number;
  count: number;
  all: boolean;
  error: string;
};

export function learningPageNumbers(scopes: Scopes): number[] {
  return [...new Set(scopes.units.flatMap(unit =>
    Number.isSafeInteger(unit.page) && Number(unit.page) > 0 ? [Number(unit.page)] : []))].sort((a, b) => a - b);
}

/** Match the familiar summary range syntax, but reject invalid/missing values before sending a scope. */
function parseNumbers(input: string, maximum: number, noun: string): number[] {
  if (input.length > MAX_LEARNING_SCOPE_INPUT) throw new Error('범위를 더 짧게 입력해 주세요.');
  const selected = new Set<number>();
  for (const part of input.split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match) throw new Error('1-5, 8, 10-12처럼 입력해 주세요.');
    const first = Number(match[1]);
    const last = match[2] === undefined ? first : Number(match[2]);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < 1) {
      throw new Error('1 이상의 번호를 입력해 주세요.');
    }
    const start = Math.min(first, last);
    const end = Math.max(first, last);
    // Check before expanding: a tiny range string must not allocate millions of entries.
    if (end - start + 1 > maximum) throw new Error(`한 번에 최대 ${maximum}${noun}까지 지정할 수 있어요.`);
    for (let value = start; value <= end; value += 1) selected.add(value);
    if (selected.size > maximum) throw new Error(`한 번에 최대 ${maximum}${noun}까지 지정할 수 있어요.`);
  }
  return [...selected].sort((a, b) => a - b);
}

export function resolveLearningScope(input: string, scopes: Scopes): LearningScopeSelection {
  const availablePages = learningPageNumbers(scopes);
  // A preamble and parts of an oversize page are addressable by source unit.
  const unitInput = /^\s*구간\s+/;
  const mode = availablePages.length && !unitInput.test(input) ? 'pages' : 'units';
  const all = !input.trim() || input.trim() === '전체';
  const result: LearningScopeSelection = { mode, scope: null, chars: 0, count: 0, all, error: '' };
  let chosen = scopes.units;
  let scope: Scope = { type: 'all' };
  try {
    if (!all) {
      const numbers = parseNumbers(input.replace(unitInput, ''), mode === 'pages' ? MAX_PAGES : MAX_UNITS, mode === 'pages' ? '페이지' : '개 구간');
      const available = new Set(mode === 'pages' ? availablePages : scopes.units.map((_, index) => index + 1));
      const missing = numbers.filter(number => !available.has(number));
      if (missing.length) {
        const shown = missing.slice(0, 6).join(', ') + (missing.length > 6 ? '…' : '');
        throw new Error(`자료에 없는 ${mode === 'pages' ? '페이지' : '구간'}예요: ${shown}`);
      }
      const selected = new Set(numbers);
      chosen = scopes.units.filter((unit, index) => mode === 'pages'
        ? unit.page !== null && selected.has(unit.page)
        : selected.has(index + 1));
      scope = mode === 'pages' ? { type: 'pages', pages: numbers } : { type: 'units', unit_ids: chosen.map(unit => unit.id) };
      result.count = numbers.length;
    } else {
      result.count = mode === 'pages' ? availablePages.length : chosen.length;
    }
    // The server joins every chosen unit in source order, including repeated page markers.
    result.chars = chosen.reduce((sum, unit) => sum + unit.chars, 0) + Math.max(0, chosen.length - 1) * 2;
    if (!chosen.length || result.chars < 1) throw new Error('학습할 원문이 없습니다. 다른 자료를 선택해 주세요.');
    if (result.chars > scopes.max_chars) {
      throw new Error(`선택한 원문이 ${scopes.max_chars.toLocaleString()}자를 넘어요. 범위를 줄여 주세요.`);
    }
    result.scope = scope;
  } catch (error) {
    result.error = error instanceof Error ? error.message : '학습 범위를 다시 입력해 주세요.';
  }
  return result;
}

/** Compact availability hint; never imply that a missing page exists. */
export function formatLearningNumbers(numbers: number[], maxGroups = 8): string {
  const groups: string[] = [];
  for (let index = 0; index < numbers.length; index += 1) {
    const start = numbers[index];
    let end = start;
    while (index + 1 < numbers.length && numbers[index + 1] === end + 1) end = numbers[++index];
    groups.push(start === end ? String(start) : `${start}-${end}`);
  }
  return groups.slice(0, maxGroups).join(', ') + (groups.length > maxGroups ? '…' : '');
}

export type SuggestedRange = {
  input: string;
  label: string;
  chars: number;
  key: string;
  progress?: RangeProgress;
};

export const rangeKey = (scope?: Scope | null) => {
  if (scope?.type === 'pages') return 'p:' + scope.pages?.join(',');
  if (scope?.type === 'units') return 'u:' + scope.unit_ids?.join(',');
  return '';
};

/** Keep repeated native and visual markers together. Only break a page into
 * its source units if the page itself would not fit a single request. */
export function suggestLearningRanges(source: Scopes): SuggestedRange[] {
  const { units, max_chars: limit } = source;
  const length = units.reduce((sum, unit) => sum + unit.chars + 2, -2);
  if (length <= limit) return [];
  const pages = new Map<number, number[]>();
  const unnumbered: number[] = [];
  units.forEach((unit, index) => {
    if (!unit.page) { unnumbered.push(index); return; }
    if (!pages.has(unit.page)) pages.set(unit.page, []);
    pages.get(unit.page)!.push(index);
  });
  const progress = new Map(source.progress?.map(row => [row.unit_ids.join(','), row]));
  const ranges: SuggestedRange[] = [];
  let group: number[] = [];
  let indices: number[] = [];
  let chars = 0;
  let asUnits = true;
  const flush = () => {
    if (!group.length) return;
    const numbers = formatLearningNumbers(group, Infinity);
    // Source order, even if the file groups native and visual text separately.
    const ids = indices.sort((a, b) => a - b).map(i => units[i].id);
    const scope: Scope = asUnits ? { type: 'units', unit_ids: ids } : { type: 'pages', pages: group };
    const page = units[indices[0]].page;
    const label = asUnits
      ? (page ? page + '쪽 · ' : pages.size ? '머리말 · ' : '') + '구간 ' + numbers
      : numbers + '쪽';
    ranges.push({ input: asUnits && pages.size ? '구간 ' + numbers : numbers,
      label, key: rangeKey(scope), chars, progress: progress.get(ids.join(',')) });
    group = []; indices = []; chars = 0;
  };
  const append = (number: number, members: number[], size: number, byUnit: boolean) => {
    if (asUnits !== byUnit || chars + size + 2 > limit || group.length >= (byUnit ? MAX_UNITS : MAX_PAGES)
      || (byUnit && group.length > 0 && number !== group[group.length - 1] + 1)
      || (!byUnit && group.length >= 150 && formatLearningNumbers([...group, number], Infinity).length > 1000)) flush();
    if (size > limit) return; // A server predating unit subdivision may still return an oversize unit.
    chars += size + (group.length ? 2 : 0);
    asUnits = byUnit;
    group.push(number);
    indices.push(...members);
  };
  const addUnit = (index: number) => append(index + 1, [index], units[index].chars, true);
  unnumbered.forEach(addUnit);
  for (const [page, members] of [...pages].sort(([a], [b]) => a - b)) {
    const size = members.reduce((sum, i) => sum + units[i].chars + 2, -2);
    if (size > limit || page > 10000) {
      flush();
      members.forEach(addUnit);
      flush();
    } else {
      append(page, members, size, false);
    }
  }
  flush();
  return ranges;
}
