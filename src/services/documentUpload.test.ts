import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CourseMaterial } from './materials';
const api = vi.hoisted(() => ({
  convert: vi.fn(), save: vi.fn(), upload: vi.fn(), original: vi.fn(), sign: vi.fn(),
}));
vi.mock('./supabase', () => ({ requireSupabaseUser: vi.fn() }));
vi.mock('./pdfPageCount', () => ({ getPdfPageCount: async () => 12 }));
vi.mock('./pdfToMarkdown', () => ({ convertDocument: api.convert }));
vi.mock('./materialFileCache', () => ({ fetchMaterialFile: api.original }));
vi.mock('./materials', () => ({
  MAX_ORIGINAL_FILE_BYTES: 1024, createCourseMaterialFileUrl: api.sign,
  uploadCourseMaterialFile: api.upload, saveDocumentMaterial: api.save,
}));
import { UploadScopeChangedError } from '../components/useUploadScope';
import { selectUpload, uploadDocuments, uploadStatusId } from './documentUpload';

function file(content: string, name = '강의.pdf') {
  return new File([content], name, { lastModified: 1 });
}
const legacy: CourseMaterial = { id: '강의.pdf:3', name: '강의.pdf', type: 'pdf', size: 3, pages: 10,
  slides: null, markdown: '기존 내용', updatedAt: 1, filePath: 'alice/old' };
function batch(files: File[], materials: CourseMaterial[] = []) {
  return {
    files, materials, course: '예시', retry: false,
    operation: { ownerId: 'alice', isCurrent: vi.fn(() => true), assertCurrent: vi.fn(async () => {}), finish: vi.fn() },
    onStep: vi.fn(), onSaved: vi.fn(),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.convert.mockImplementation(async (value: File) => ({ markdown: await value.text() }));
  api.sign.mockResolvedValue('https://example.invalid/old');
  api.original.mockResolvedValue(file('old'));
  api.upload.mockImplementation(async (_course, material) => ({ ...material, filePath: 'alice/' + material.id }));
  api.save.mockImplementation(async (_course, material, _owner, attachOnly) =>
    ({ material, action: attachOnly ? 'attached' : 'added' }));
});

describe('요약과 퀴즈의 공통 자료 업로드', () => {
  it('수정본을 선택할 때 이전 동명 자료는 해제하고 다른 선택은 유지한다', () => {
    const newer = { ...legacy, id: 'next', name: '강의 (2).pdf' };
    expect(selectUpload([legacy.id, 'other'], [legacy], '강의.PDF', newer)).toEqual(['other', 'next']);
    expect(selectUpload([legacy.id], [], '강의.pdf', newer)).toEqual([legacy.id, 'next']);
  });

  it('이름, 크기, 수정일이 같아도 내용이 다르면 별도로 저장하고 복사본은 재분석하지 않는다', async () => {
    const first = file('old');
    const second = file('new');
    const options = batch([first, second, file('new', 'copy.PDF')]);
    expect(uploadStatusId(first)).not.toBe(uploadStatusId(second));
    expect(uploadStatusId(first)).toBe(uploadStatusId(first));
    await uploadDocuments(options);
    expect(api.convert).toHaveBeenCalledTimes(2);
    expect(api.save).toHaveBeenCalledTimes(2);
    const [old, current] = api.save.mock.calls.map(call => call[1]);
    expect(old.name).toBe('강의.pdf');
    expect(current.name).toBe('강의 (2).pdf');
    expect(current.id).not.toBe(old.id);
    expect(current.id).toMatch(/^file:pdf:[a-f0-9]{64}$/);
    expect(options.onSaved.mock.calls[2][1]).toMatchObject({ action: 'existing', material: current });
  });

  it('과거 자료는 실제 원본까지 일치할 때만 재사용한다', async () => {
    const options = batch([file('old'), file('new')], [legacy]);
    await uploadDocuments(options);
    expect(options.onSaved.mock.calls[0][1]).toEqual({ action: 'existing', material: legacy });
    expect(api.convert).toHaveBeenCalledTimes(1);
    expect(api.save.mock.calls[0][1]).toMatchObject({ name: '강의 (2).pdf', markdown: 'new', pages: 12 });
    expect(legacy).toMatchObject({ markdown: '기존 내용', pages: 10 });
  });

  it('구버전 원본이 없거나 열리지 않으면 기존 본문에 새 원본을 연결하지 않는다', async () => {
    api.original.mockRejectedValue(new Error('removed'));
    for (const stored of [legacy, { ...legacy, filePath: null }]) {
      const options = batch([file('new')], [stored]);
      await uploadDocuments(options);
      expect(options.onSaved.mock.calls[0][1]).toMatchObject({
        action: 'added', material: { name: '강의 (2).pdf', markdown: 'new' },
      });
    }
    expect(api.upload.mock.calls.every(call => call[1].id !== legacy.id)).toBe(true);
  });

  it('원본 파일 저장이 끊긴 경우 내용이 동일한 파일만 재연결한다', async () => {
    api.upload.mockRejectedValueOnce(new Error('storage down'));
    const options = batch([file('old'), file('old')]);
    await uploadDocuments(options);
    const [first, next] = options.onSaved.mock.calls.map(call => call[1]);
    expect(first.warning).toContain('본문만 저장');
    expect(next.action).toBe('attached');
    expect(next.material.id).toBe(first.material.id);
    expect(api.save.mock.calls[1][3]).toBe(true);
    expect(api.convert).toHaveBeenCalledTimes(1);
  });

  it('앞 파일 저장은 다음 변환 전 끝내고, 실패·부분 완료 후에도 뒤 파일을 진행한다', async () => {
    const options = batch([file('one'), file('two'), file('tri'), file('end')]);
    api.convert.mockResolvedValueOnce({ markdown: 'one' }).mockRejectedValueOnce(new Error('변환 실패'))
      .mockResolvedValueOnce({ markdown: 'incomplete', analysis: { complete: false } });
    await uploadDocuments(options);
    expect(api.save.mock.invocationCallOrder[0]).toBeLessThan(api.convert.mock.invocationCallOrder[1]);
    expect(api.save.mock.calls.map(call => call[1].markdown)).toEqual(['one', 'end']);
    expect(options.onStep).toHaveBeenCalledWith(options.files[1], { state: 'failed', error: '변환 실패' });
    expect(options.onStep).toHaveBeenCalledWith(options.files[2], expect.objectContaining({ state: 'partial' }));
  });

  it('DB 저장 실패한 파일도 동일 배치에서 다시 시도할 수 있다', async () => {
    api.save.mockRejectedValueOnce(new Error('db'));
    const options = batch([file('one'), file('one')]);
    await uploadDocuments(options);
    expect(api.save).toHaveBeenCalledTimes(2);
    expect(options.onSaved).toHaveBeenCalledTimes(1);
    expect(options.onSaved.mock.calls[0][1].material.name).toBe('강의.pdf');
  });

  it('변환 중 계정이 바뀌면 파일 저장과 대기 중인 변환을 모두 중단한다', async () => {
    const options = batch([file('one'), file('two')]);
    api.convert.mockImplementationOnce(async () => {
      options.operation.assertCurrent.mockRejectedValue(new UploadScopeChangedError());
      return { markdown: 'one' };
    });
    await uploadDocuments(options);
    expect(api.convert).toHaveBeenCalledTimes(1);
    expect(api.upload).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(options.onSaved).not.toHaveBeenCalled();
  });
});
