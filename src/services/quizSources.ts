import type { CourseMaterial } from './materials';
import type { SavedSummary } from './summaries';
import { summaryRangeLabel } from './summarySelection';

export type QuizSource = 'raw' | `summary:${string}`;

export function quizSummarySource(summary: SavedSummary): QuizSource {
  return `summary:${summary.id ?? [summary.template, summary.createdAt, summaryRangeLabel(summary)].join(':')}`;
}

// 같은 템플릿이라도 구간이 다르면 출제 자료를 따로 선택할 수 있어야 한다.
// 동일 범위는 최신 요약을 표시하되, 보고 있던 요약에서 넘어왔다면 해당 버전을 우선한다.
export function quizSummaries(material: Pick<CourseMaterial, 'id' | 'name'>, summaries: SavedSummary[], requestedId?: string) {
  const choices = new Map<string, SavedSummary>();
  for (const summary of summaries) {
    if (summary.template === 'MINDMAP') continue;
    const matches = summary.materialIds?.length
      ? summary.materialIds.length === 1 && summary.materialIds[0] === material.id
      : summary.materialNames?.length === 1 && summary.materialNames[0].trim().toLowerCase() === material.name.trim().toLowerCase();
    if (!matches) continue;
    const key = summary.template + ':' + summaryRangeLabel(summary);
    const previous = choices.get(key);
    if (!previous || (requestedId && summary.id === requestedId)
      || ((!requestedId || previous.id !== requestedId) && previous.createdAt < summary.createdAt)) {
      choices.set(key, summary);
    }
  }
  return [...choices.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function defaultQuizSource(choices: SavedSummary[], template?: SavedSummary['template'] | null, requestedId?: string): QuizSource {
  const whole = choices.filter(summary => !summaryRangeLabel(summary));
  const selected = requestedId ? choices.find(summary => summary.id === requestedId)
    : whole.find(summary => summary.template === template) ?? whole.find(summary => summary.template === 'GENERAL');
  return selected ? quizSummarySource(selected) : 'raw';
}
