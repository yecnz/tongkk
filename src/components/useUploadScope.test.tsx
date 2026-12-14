// @vitest-environment jsdom
import { act, createElement as h, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const auth = vi.hoisted(() => ({ owner: 'owner-a', getUser: vi.fn() }));
vi.mock('../services/supabase', () => ({ requireSupabaseUser: auth.getUser }));
import { useUploadScope, UploadScopeChangedError } from './useUploadScope';

let root: Root | null;
let container: HTMLDivElement;
let begin: ReturnType<typeof useUploadScope>;
function Probe({ owner = 'owner-a', course = 'Course A' }: { owner?: string; course?: string }) {
  const next = useUploadScope(owner, course);
  useEffect(() => { begin = next; }, [next]);
  return null;
}
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  auth.owner = 'owner-a';
  auth.getUser.mockImplementation(async () => ({ id: auth.owner }));
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root!.render(h(Probe)));
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); container.remove(); vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('upload lifetime and account ownership', () => {
  it('blocks duplicate uploads until the current operation is finished', async () => {
    const upload = begin()!;
    expect(begin()).toBeNull();
    await expect(upload.assertCurrent()).resolves.toBeUndefined();
    upload.finish();
    expect(begin()).not.toBeNull();
  });

  it('prevents completed conversion callbacks from saving after unmount', async () => {
    const upload = begin()!;
    await act(async () => root!.unmount()); root = null;
    expect(upload.isCurrent()).toBe(false);
    await expect(upload.assertCurrent()).rejects.toBeInstanceOf(UploadScopeChangedError);
  });

  it.each([{ owner: 'owner-b', course: 'Course A' }, { owner: 'owner-a', course: 'Course B' }])('isolates old work after switching to $owner / $course', async props => {
    const previousBegin = begin;
    const previous = begin()!;
    await act(async () => root!.render(h(Probe, props)));
    const current = begin()!;
    expect(previousBegin()).toBeNull();
    expect(previous.isCurrent()).toBe(false);
    expect(current.isCurrent()).toBe(true);
    previous.finish();
    expect(begin()).toBeNull();
    current.finish();
    expect(begin()).not.toBeNull();
  });

  it('checks the live session again before persistence, even before an auth rerender', async () => {
    const upload = begin()!;
    auth.owner = 'owner-b';
    await expect(upload.assertCurrent()).rejects.toBeInstanceOf(UploadScopeChangedError);
  });
});
