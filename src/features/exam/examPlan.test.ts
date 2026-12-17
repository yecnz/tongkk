import { describe, expect, it, vi } from 'vitest';
import type { CourseMaterial } from '../../services/materials';
import type { SavedQuizSet } from '../../services/quizSets';
import type { SavedQuizAttempt } from '../../services/quizAttempts';
import type { SavedSummary } from '../../services/summaries';
import { examPlan, matchExamCourse } from './examPlan';
import { planDestination } from './planDestination';

const course = '운영체제 & OS';
const material = { id: '강의+1', name: '세마포어', updatedAt: 4 } as CourseMaterial;
const quiz = { id: 'q', count: 2, createdAt: 50, title: '동기화' } as SavedQuizSet;
const data = { course, days: 7, materials: [material], sets: [quiz], progress: { materials: [], limited: false }, attempts: [] };
function attempt(time: number, correct: boolean): SavedQuizAttempt {
  return { id: String(time), quizSetId: 'q', createdAt: time, materialIds: [material.id], correctCount: correct ? 1 : 0, count: 1,
    answers: [{ questionId: 'a', question: '교착 조건', isCorrect: correct }] } as SavedQuizAttempt;
}

describe('시험 대비', () => {
  it('uses an explicit link first, then a linked goal, and avoids ambiguous matches', () => {
    const exam = { id: 'd', date: '2027-01-01', subj: '수학1 중간고사' };
    const names = [{ id: 'a', name: '수학' }, { id: 'b', name: '수학1' }];
    const pace = [{ ddayId: 'd', course: '수학1', progress: 70, today: 10, unit: '문항' }];
    expect(matchExamCourse(exam, names, [])).toBe('');
    expect(matchExamCourse(exam, names, pace)).toBe('수학1');
    expect(matchExamCourse({ ...exam, courseId: 'a' }, names, pace)).toBe('수학');
    expect(matchExamCourse({ ...exam, courseId: 'a' }, [{ id: 'a', name: '기초 수학' }], pace)).toBe('기초 수학');
    expect(matchExamCourse({ ...exam, courseId: '삭제됨' }, names, pace)).toBe('');
  });

  it('counts unique studied materials and unresolved questions, weighting recent answers by question count', () => {
    const attempts = [attempt(1, true), attempt(2, false), { ...attempt(3, true), count: 4, correctCount: 3 }, attempt(4, false)];
    const model = examPlan({ ...data, attempts });
    expect(model).toMatchObject({ progressValue: '1/1', open: 1, accuracy: 50 });
    expect(model.tasks[0].to).toBe('/review?' + new URLSearchParams({ tab: 'wrong', course }));
    expect(model.tasks[1].detail).toBe('세마포어');
    const done = examPlan({ ...data, attempts: [...attempts, attempt(Date.now(), true)] });
    expect(done.open).toBe(0);
    expect(done.tasks[0].to).toContain('/learn?');
  });

  it('prioritizes a started lesson and switches to a quiz near exam day', () => {
    expect(examPlan({ ...data, days: 0 }).tasks[0].state?.retryQuizSetId).toBe('q');
    const session = { material_id: material.id, resume_id: 's', completed: 1 };
    expect(examPlan({ ...data, days: 0, progress: { materials: [session], limited: false } }).tasks[0].to).toBe('/learn/s');
    expect(examPlan({ ...data, sets: [], materials: [] }).tasks[0].to).toBe('/summary');
    expect(examPlan({ ...data, progress: null }).progressLabel).toBe('퀴즈 풀이 자료');
    expect(examPlan(data).accuracy).toBeNull();
  });
});

it('separates retry, create, exact summary, and original material navigation', async () => {
  const load = {
    quizzes: vi.fn(async () => [{ ...quiz, id: 'older', createdAt: 3 }, quiz]),
    summaries: vi.fn(async () => [{ id: 'summary', createdAt: 8 } as SavedSummary]),
    materials: vi.fn(async () => [material]),
  };
  const next = (action: Parameters<typeof planDestination>[0]) => planDestination(action, course, load);
  expect((await next('make_quiz')).state?.retryQuizSetId).toBeUndefined();
  expect(load.quizzes).not.toHaveBeenCalled();
  expect((await next('retry_quiz')).state?.retryQuizSetId).toBe('q');
  expect((await next('review_summary')).state).toMatchObject({ openSummary: true, summaryId: 'summary' });
  expect((await next('read_material')).state).toMatchObject({ viewMaterial: true, materialId: material.id });
  load.quizzes.mockResolvedValue([]);
  expect((await next('retry_quiz')).state?.retryQuizSetId).toBeUndefined();
  load.summaries.mockResolvedValue([]);
  expect((await next('review_summary')).state?.materialId).toBe(material.id);
});
