import type { PlanAction } from '../../services/studyPlanner';
import type { SavedSummary } from '../../services/summaries';
import type { SavedQuizSet } from '../../services/quizSets';
import type { CourseMaterial } from '../../services/materials';
import { learningTargetUrl } from '../../services/learningTargets';

export type Destination = { to: string; state?: Record<string, unknown> };
type Loaders = {
  quizzes: (course: string) => Promise<SavedQuizSet[]>;
  summaries: (course: string) => Promise<SavedSummary[]>;
  materials: (course: string) => Promise<CourseMaterial[]>;
};

export function quizDestination(course: string, quizSetId?: string): Destination {
  return { to: '/quiz', state: { course, fromDashboard: true, ...(quizSetId ? { retryQuizSetId: quizSetId } : {}) } };
}

export async function planDestination(action: PlanAction, course: string, load: Loaders): Promise<Destination> {
  if (action === 'review_wrong') return { to: learningTargetUrl({ kind: 'wrong', course }) };
  if (action === 'make_quiz') return quizDestination(course);
  if (action === 'retry_quiz') {
    const sets = await load.quizzes(course);
    const latest = sets.filter(set => set.count > 0).sort((a, b) => b.createdAt - a.createdAt)[0];
    return quizDestination(course, latest?.id);
  }
  const state = { selectedCourse: course, fromDashboard: true };
  if (action === 'review_summary') {
    const saved = await load.summaries(course);
    const latest = saved.filter(row => row.id).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (latest) return { to: '/summary', state: { ...state, openSummary: true, summaryId: latest.id, materialIds: latest.materialIds } };
  }
  const materials = await load.materials(course);
  const latest = [...materials].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return { to: '/summary', state: latest ? { ...state, materialId: latest.id, viewMaterial: true, materialDetailTab: 'original' } : state };
}
