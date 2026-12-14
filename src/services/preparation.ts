import { fetchCourses } from './courses';
import { WorkflowError, workflowRequest } from './workflow';
import { requireSupabaseUser } from './supabase';
export type PreparationKind = 'summary' | 'quiz' | 'pack';
export type Preparation = { id: string; course_id: string; material_id: string; pages: string; prepared_pack_key?: string; source_changed: boolean;
  artifacts: { id: string; kind: PreparationKind; status: 'queued' | 'ready' | 'failed' | 'applied' | 'discarded'; generation: number; error_code: string | null; applied_id: string | null;
    preview: { content?: string; questions?: { question: string; options: string[]; explanation: string; answer_index?: number; answer?: number | string }[]; concepts?: string[] } }[] };
export class PreparationScopeChangedError extends Error {}
export class PreparationRequestRejectedError extends WorkflowError {}
type RequestContext = { ownerId?: string; courseId?: string; recover?: boolean };
export async function queuePreparation(course: string, materialId: string, kinds: PreparationKind[], pages = '', regenerate = false, id: string = crypto.randomUUID(), signal?: AbortSignal, context: RequestContext = {}) {
  const ownerId = context.ownerId || (await requireSupabaseUser()).id;
  const assertCurrent = async () => {
    signal?.throwIfAborted();
    if ((await requireSupabaseUser()).id !== ownerId) throw new PreparationScopeChangedError('계정이 변경되어 준비 요청을 보내지 않았어요.');
    signal?.throwIfAborted();
  };
  await assertCurrent();
  // A pending request retains its resolved course ID, even if course names or
  // caches change before a retry. Only a brand-new request resolves the name.
  const courseId = context.courseId || (await fetchCourses()).find(c => c.name === course)?.id;
  if (!courseId) throw new Error('과목을 찾을 수 없어요.');
  await assertCurrent();
  if (context.recover) {
    try {
      const existing = await workflowRequest<Preparation>(`/preparation-requests/${id}`, 'GET', undefined, signal);
      await assertCurrent();
      return existing;
    } catch (error) {
      if (!(error instanceof WorkflowError) || error.status !== 404) throw error;
    }
  }
  await assertCurrent();
  let result: Preparation;
  try {
    result = await workflowRequest<Preparation>('/preparation-requests', 'POST', {
      id, course_id: courseId, material_id: materialId, kinds: [...kinds], pages, regenerate,
    }, signal);
  } catch (error) {
    // A failed recovery GET says nothing about whether the earlier POST worked.
    // Only a definite rejection of this POST lets the UI release its request ID.
    if (error instanceof WorkflowError && error.status >= 400 && error.status < 500 && error.status !== 408) {
      throw new PreparationRequestRejectedError(error.message, error.status);
    }
    throw error;
  }
  await assertCurrent();
  return result;
}
export async function prepareUploadedMaterials(course: string, materials: { id: string; name: string }[], kinds: PreparationKind[], assertCurrent?: () => Promise<void>) {
  if (!kinds.length) return '';
  const ownerId = (await requireSupabaseUser()).id;
  const failures: string[] = [];
  for (const material of materials) {
    await assertCurrent?.();
    try { await queuePreparation(course, material.id, kinds, '', false, undefined, undefined, { ownerId }); }
    catch (error) {
      if (error instanceof PreparationScopeChangedError) throw error;
      failures.push(`${material.name}: ${error instanceof Error ? error.message : '연결 오류'}`);
    }
  }
  return failures.length ? `${failures.join(', ')} 자료는 자동 준비를 시작하지 못했어요. 자료 상세에서 범위와 준비 설정을 확인해 주세요.` : '학습 자료 준비를 예약했어요. 자료 상세에서 결과를 확인할 수 있어요.';
}
