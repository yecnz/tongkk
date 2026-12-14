import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ owner: 'owner-a', courses: vi.fn(), from: vi.fn(), upsert: vi.fn(), select: vi.fn(),
  eq: vi.fn(), order: vi.fn(), remove: vi.fn(), storage: vi.fn(), upload: vi.fn() }));
vi.mock('./supabase', () => ({
  requireSupabaseUser: async () => ({ id: mocks.owner }),
  formatSupabaseError: (error: { message: string }) => error.message,
  supabase: { from: mocks.from, storage: { from: mocks.storage } },
}));
vi.mock('./courses', () => ({ fetchCourses: mocks.courses }));
vi.mock('./materialFileCache', () => ({ evictMaterialFile: vi.fn() }));
vi.mock('./summaries', () => ({ deleteSummariesByMaterialId: vi.fn() }));
vi.mock('./summaryChats', () => ({ deleteChatSessionsByMaterialId: vi.fn() }));
import { appendCourseMaterials, invalidateMaterialsCache, uploadCourseMaterialFile, type CourseMaterial } from './materials';

const material: CourseMaterial = { id: 'new-file', name: 'slides.pdf', type: 'pdf', size: 10, pages: 400, slides: null, markdown: 'complete body', updatedAt: 1 };
beforeEach(() => {
  vi.resetAllMocks(); invalidateMaterialsCache(); mocks.owner = 'owner-a';
  mocks.courses.mockResolvedValue([{ id: 'course-a', name: 'Course A' }]);
  mocks.from.mockReturnValue({ upsert: mocks.upsert, select: mocks.select, delete: mocks.remove });
  mocks.upsert.mockResolvedValue({ error: null });
  mocks.select.mockReturnValue({ eq: mocks.eq });
  mocks.eq.mockReturnValue({ order: mocks.order });
  mocks.order.mockResolvedValue({ data: [material, { ...material, id: 'other-tab', name: 'other.pdf', markdown: 'another tab content' }], error: null });
  mocks.storage.mockReturnValue({ upload: mocks.upload });
  mocks.upload.mockResolvedValue({ error: null });
});

describe('persisting finished document uploads', () => {
  it('upserts only completed uploads and preserves materials added by another tab', async () => {
    const saved = await appendCourseMaterials('Course A', [material], 'owner-a');
    expect(mocks.remove).not.toHaveBeenCalled();
    expect(mocks.upsert).toHaveBeenCalledWith([expect.objectContaining({ id: 'new-file', user_id: 'owner-a', course_id: 'course-a', markdown: 'complete body' })], { onConflict: 'course_id,id' });
    expect(saved.map(item => item.id).sort()).toEqual(['new-file', 'other-tab']);
    expect(mocks.select).toHaveBeenCalledWith(expect.stringContaining('markdown'));
  });

  it('rejects a stale owner before looking up or modifying any course', async () => {
    mocks.owner = 'owner-b';
    await expect(appendCourseMaterials('Course A', [material], 'owner-a')).rejects.toThrow('계정이 변경');
    expect(mocks.courses).not.toHaveBeenCalled();
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('stops if the account changes during the course lookup', async () => {
    mocks.courses.mockImplementationOnce(async () => { mocks.owner = 'owner-b'; return [{ id: 'course-a', name: 'Course A' }]; });
    await expect(appendCourseMaterials('Course A', [material], 'owner-a')).rejects.toThrow('계정이 변경');
    expect(mocks.upsert).not.toHaveBeenCalled();
  });

  it('keeps row ownership pinned and does not return stale results if the account changes during a request', async () => {
    mocks.upsert.mockImplementationOnce(async () => { mocks.owner = 'owner-b'; return { error: null }; });
    await expect(appendCourseMaterials('Course A', [material], 'owner-a')).rejects.toThrow('계정이 변경');
    expect(mocks.upsert.mock.calls[0][0][0].user_id).toBe('owner-a');
    expect(mocks.select).not.toHaveBeenCalled();
  });

  it('does not upload an old account file after an account change during lookup', async () => {
    mocks.courses.mockImplementationOnce(async () => { mocks.owner = 'owner-b'; return [{ id: 'course-a', name: 'Course A' }]; });
    const file = { name: 'slides.pdf', size: 10 } as File;
    await expect(uploadCourseMaterialFile('Course A', material, file, 'owner-a')).rejects.toThrow('계정이 변경');
    expect(mocks.upload).not.toHaveBeenCalled();
  });
});
