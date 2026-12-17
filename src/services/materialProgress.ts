import { fetchCourses } from './courses';
import { learningRequest } from './learningSessions';

export type MaterialProgress = { material_id: string; completed: number; resume_id: string | null };
export type CourseProgress = { materials: MaterialProgress[]; limited: boolean };

export async function loadMaterialProgress(course: string, signal: AbortSignal) {
  const record = (await fetchCourses()).find(item => item.name === course);
  if (!record) throw new Error('강의를 찾을 수 없어요.');
  return learningRequest<CourseProgress>(`/material-progress?course_id=${encodeURIComponent(record.id)}`, 'GET', undefined, signal);
}

export function learnUrl(course: string, materialId?: string, resumeId?: string | null) {
  if (resumeId) return '/learn/' + encodeURIComponent(resumeId);
  const params = new URLSearchParams({ course });
  if (materialId) params.set('material', materialId);
  return '/learn?' + params;
}
