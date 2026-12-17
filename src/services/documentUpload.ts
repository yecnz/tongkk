import { UploadScopeChangedError, type UploadOperation } from '../components/useUploadScope';
import { fileFingerprint } from './fileFingerprint';
import { fetchMaterialFile } from './materialFileCache';
import {
  createCourseMaterialFileUrl, MAX_ORIGINAL_FILE_BYTES, saveDocumentMaterial,
  uploadCourseMaterialFile, type CourseMaterial,
} from './materials';
import { getPdfPageCount } from './pdfPageCount';
import { convertDocument, type ConversionResult, type ConversionSnapshot } from './pdfToMarkdown';

const suffix = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const imageTypes = ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff'];
export const isSupportedDocumentFile = (file: File) =>
  ['pdf', 'ppt', 'pptx', 'docx', 'txt', 'md', ...imageTypes].includes(suffix(file.name));

function materialType(file: File): CourseMaterial['type'] {
  const ext = suffix(file.name);
  if (ext === 'pdf') return 'pdf';
  if (ext === 'ppt' || ext === 'pptx') return 'ppt';
  return imageTypes.includes(ext) ? 'img' : 'file';
}

// 상태 행은 분석 전부터 필요하다. 같은 이름·크기·수정일을 가진 별도 파일도 구분한다.
const statusIds = new WeakMap<File, string>();
export function uploadStatusId(file: File) {
  let id = statusIds.get(file);
  if (!id) {
    id = crypto.randomUUID();
    statusIds.set(file, id);
  }
  return id;
}

export function includeMaterial(items: CourseMaterial[], saved: CourseMaterial) {
  return [...items.filter(item => item.id !== saved.id), saved]
    .sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true, sensitivity: 'base' }));
}

const nameKey = (name: string) => name.trim().normalize('NFC').toLowerCase();

// 새 버전을 업로드할 때 기존 동명 자료까지 내용에 섞이지 않도록 한다.
// 한 번에 선택한 파일들끼리는 이름이 같아도 각각 선택 상태를 유지한다.
export function selectUpload(previous: string[], before: CourseMaterial[], fileName: string, saved: CourseMaterial) {
  const older = new Set(before.filter(item => nameKey(item.name) === nameKey(fileName)).map(item => item.id));
  return [...previous.filter(id => id !== saved.id && !older.has(id)), saved.id];
}

function availableName(name: string, materials: CourseMaterial[]) {
  const taken = new Set(materials.map(item => nameKey(item.name)));
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ending = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; taken.has(nameKey(candidate)); n++) candidate = `${stem} (${n})${ending}`;
  return candidate;
}

async function identify(file: File, materials: CourseMaterial[], operation: UploadOperation) {
  const digest = await fileFingerprint(file);
  const id = `file:${suffix(file.name)}:${digest}`;
  const existing = materials.find(item => item.id === id);
  if (existing) return { id, existing };

  // 구버전 자료는 이름과 크기가 일치해도 원본 바이트가 확인된 경우에만 재사용한다.
  for (const item of materials) {
    if (item.id !== `${item.name}:${item.size}` || !item.filePath || item.size !== file.size || nameKey(item.name) !== nameKey(file.name)) continue;
    await operation.assertCurrent();
    try {
      const url = await createCourseMaterialFileUrl(item);
      if (!url) continue;
      const original = await fetchMaterialFile(url, { cacheKey: item.filePath });
      if (await fileFingerprint(original) === digest) return { id: item.id, existing: item };
    } catch {
      // 원본 확인이 불가능하면 기존 자료에 덮어쓰지 않고 별도 자료로 저장한다.
    }
  }
  return { id, existing: undefined };
}

type UploadStep =
  | { state: 'reading' | 'storing' }
  | { state: 'progress'; progress: ConversionSnapshot }
  | { state: 'partial'; result: ConversionResult }
  | { state: 'failed'; error: string };

type SavedFile = {
  material: CourseMaterial;
  action: 'added' | 'attached' | 'existing';
  warning?: string;
  result?: ConversionResult;
};
type UploadOptions = {
  course: string;
  materials: CourseMaterial[];
  files: File[];
  operation: UploadOperation;
  retry: boolean;
  onStep: (file: File, event: UploadStep) => void;
  onSaved: (file: File, outcome: SavedFile) => void | Promise<void>;
};

async function uploadOne(file: File, materials: CourseMaterial[], options: UploadOptions): Promise<SavedFile | null> {
  const { course, operation, retry, onStep } = options;
  await operation.assertCurrent();
  onStep(file, { state: 'reading' });
  const { id, existing } = await identify(file, materials, operation);
  await operation.assertCurrent();
  if (existing) {
    if (existing.filePath || file.size > MAX_ORIGINAL_FILE_BYTES) return { action: 'existing', material: existing };
    onStep(file, { state: 'storing' });
    const attached = await uploadCourseMaterialFile(course, existing, file, operation.ownerId);
    await operation.assertCurrent();
    return saveDocumentMaterial(course, attached, operation.ownerId, true);
  }

  const type = materialType(file);
  const result = await convertDocument(file, { retry, onProgress: progress => {
    if (operation.isCurrent()) onStep(file, { state: 'progress', progress });
  } });
  await operation.assertCurrent();
  if (result.analysis && !result.analysis.complete) {
    onStep(file, { state: 'partial', result });
    return null;
  }

  const pages = type === 'pdf' ? result.analysis?.total_pages || await getPdfPageCount(file) : null;
  const slides = type === 'ppt' ? result.analysis?.total_pages ?? null : null;
  let material: CourseMaterial = {
    id, name: availableName(file.name, materials), size: file.size, type, pages, slides,
    markdown: result.markdown, updatedAt: Date.now(),
  };
  await operation.assertCurrent();
  onStep(file, { state: 'storing' });
  let warning: string | undefined;
  if (file.size > MAX_ORIGINAL_FILE_BYTES) {
    warning = '50MB 초과로 원본을 제외한 본문만 저장했어요.';
  } else {
    try {
      material = await uploadCourseMaterialFile(course, material, file, operation.ownerId);
    } catch (error) {
      if (error instanceof UploadScopeChangedError) throw error;
      warning = '원본 저장에 실패해 본문만 저장했어요. 같은 파일을 다시 올려 원본을 연결할 수 있어요.';
    }
  }
  await operation.assertCurrent();
  const saved = await saveDocumentMaterial(course, material, operation.ownerId);
  return { ...saved, warning: saved.material.filePath ? undefined : warning, result };
}

// 한 파일을 DB에 저장한 뒤 다음 분석을 시작한다. 앞선 성공은 후속 오류의 영향을 받지 않는다.
export async function uploadDocuments(options: UploadOptions) {
  const { files, operation, onStep, onSaved } = options;
  let known = options.materials;
  for (const file of files) {
    if (!operation.isCurrent()) return;
    let saved: SavedFile | null;
    try {
      saved = await uploadOne(file, known, options);
      await operation.assertCurrent();
    } catch (error) {
      if (!operation.isCurrent() || error instanceof UploadScopeChangedError) return;
      await operation.assertCurrent();
      onStep(file, { state: 'failed', error: error instanceof Error ? error.message : '자료를 저장하지 못했어요.' });
      continue;
    }
    if (!saved) continue;
    known = includeMaterial(known, saved.material);
    await onSaved(file, saved);
  }
}
