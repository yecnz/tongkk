type PreviewScope = { userId: string; course: string; materialId: string; filePath?: string | null; updatedAt: number };
const previews = new Map<string, string>();
let owner: string | null = null;
let generation = 0;

export function syncDocumentPreviewUser(userId: string | null) {
  if (owner === userId) return;
  generation += 1;
  owner = userId;
  for (const url of previews.values()) URL.revokeObjectURL(url);
  previews.clear();
}

/** A late conversion cannot repopulate the cache after sign-out, even if the same user signs in again. */
export function documentPreviewSlot(scope: PreviewScope) {
  const epoch = generation;
  const key = JSON.stringify([scope.userId, scope.course, scope.materialId, scope.filePath, scope.updatedAt]);
  const current = () => owner === scope.userId && generation === epoch;
  return {
    get: () => current() ? previews.get(key) : undefined,
    save(url: string) {
      if (!current()) { URL.revokeObjectURL(url); return false; }
      const previous = previews.get(key);
      if (previous && previous !== url) URL.revokeObjectURL(previous);
      previews.set(key, url);
      return true;
    },
  };
}
