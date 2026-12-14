import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { documentPreviewSlot, syncDocumentPreviewUser } from './documentPreviewCache';
const revoke = vi.fn();
const scope = { userId: 'a', course: 'math', materialId: 'slides.pptx:100', filePath: 'a/math/slides', updatedAt: 1 };
beforeEach(() => { vi.stubGlobal('URL', { revokeObjectURL: revoke }); syncDocumentPreviewUser(null); revoke.mockClear(); syncDocumentPreviewUser('a'); });
afterEach(() => { syncDocumentPreviewUser(null); vi.unstubAllGlobals(); });
it('reuses only the same user, course, storage path and material version', () => {
  documentPreviewSlot(scope).save('blob:a');
  expect(documentPreviewSlot(scope).get()).toBe('blob:a');
  for (const changed of [{ course: 'physics' }, { filePath: 'a/math/replaced' }, { updatedAt: 2 }, { userId: 'b' }]) {
    expect(documentPreviewSlot({ ...scope, ...changed }).get()).toBeUndefined();
  }
});
it('revokes previews at sign-out and rejects late conversions, including an A-B-A account switch', () => {
  const pending = documentPreviewSlot(scope);
  pending.save('blob:original');
  syncDocumentPreviewUser('b'); syncDocumentPreviewUser('a');
  expect(pending.save('blob:late')).toBe(false);
  expect(documentPreviewSlot(scope).get()).toBeUndefined();
  expect(revoke.mock.calls.flat()).toEqual(['blob:original', 'blob:late']);
});
