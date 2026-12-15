// '반영할 페이지'는 변환 시점에 심는 페이지 마커(<!-- p.N -->, <!-- Slide number: N -->)에
// 의존한다. 마커가 없는(기능 추가 전 변환된) 자료는 페이지 선택이 동작하지 않는다.
// 자료 요약·퀴즈 생성이 같은 게이트를 쓰도록 공용 모듈로 둔다(백엔드 _filter_markdown_by_pages와 대응).
export const PAGE_MARKER_PATTERN = /<!--\s*(?:p\.|Slide number:\s*)(\d+)\s*-->/;

export const hasPageMarkers = (markdown: string) => PAGE_MARKER_PATTERN.test(markdown);

export function pageRangeError(input: string, markdown: string): string {
  if (!input.trim() || input.trim() === '전체') return '';
  if (input.length > 4000) return '범위를 더 짧게 입력해 주세요.';
  const available = new Set<number>();
  for (const marker of markdown.matchAll(new RegExp(PAGE_MARKER_PATTERN, 'g'))) {
    available.add(Number(marker[1]));
  }
  const selected = new Set<number>();
  for (const part of input.split(',')) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match) return '1-5, 8처럼 입력해 주세요.';
    const first = Number(match[1]);
    const last = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 1 || last < 1) return '1 이상의 페이지 번호를 입력해 주세요.';
    const start = Math.min(first, last);
    const end = Math.max(first, last);
    if (end - start >= 10000) return '한 번에 최대 10,000페이지까지 선택할 수 있어요.';
    for (let page = start; page <= end; page++) {
      if (!available.has(page)) return `자료에 없는 페이지예요: ${page}`;
      selected.add(page);
      if (selected.size > 10000) return '한 번에 최대 10,000페이지까지 선택할 수 있어요.';
    }
  }
  return '';
}
