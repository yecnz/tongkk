import type { SavedSummary } from './summaries';

export function selectSavedSummary(summaries: SavedSummary[], requested: Pick<SavedSummary, 'id' | 'materialIds'> & { template?: SavedSummary['template'] }) {
  if (requested.id) return summaries.find(summary => summary.id === requested.id);
  const materialIds = [...(requested.materialIds || [])].sort();
  return summaries.filter(summary => {
    const ids = [...(summary.materialIds || [])].sort();
    return (!requested.template || summary.template === requested.template)
      && ids.length === materialIds.length && ids.every((id, index) => id === materialIds[index]);
  }).sort((a, b) => b.createdAt - a.createdAt)[0];
}
