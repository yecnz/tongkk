import type { SavedQuizAttempt } from '../../services/quizAttempts';
import type { Dday } from '../../services/studyPlanner';
import type { CourseProgress } from '../../services/materialProgress';
import type { CourseMaterial } from '../../services/materials';
import type { SavedQuizSet } from '../../services/quizSets';
import { learningTargetUrl } from '../../services/learningTargets';
import { buildWrongEntries, dueWrongEntries } from '../review/wrongEntries';
import { quizDestination, type Destination } from './planDestination';

export type ExamPace = { course: string; ddayId: string; progress: number; today: number; unit: string };

export type ExamCourses = readonly { id: string; name: string }[];

export function matchExamCourse(exam: Dday, records: ExamCourses, plans: Pick<ExamPace, 'ddayId' | 'course'>[]) {
  if (exam.courseId) return records.find(record => record.id === exam.courseId)?.name || '';
  const courses = records.map(record => record.name);
  const linked = plans.find(plan => exam.id && plan.ddayId === exam.id && courses.includes(plan.course));
  if (linked) return linked.course;
  const matches = courses.filter(name => exam.subj.includes(name));
  return matches.length === 1 ? matches[0] : '';
}

type Task = Destination & { label: string; detail: string };
type ExamData = {
  course: string; days: number; attempts: SavedQuizAttempt[]; sets: SavedQuizSet[];
  materials: CourseMaterial[]; progress: CourseProgress | null; pace?: ExamPace;
};

export function examPlan({ course, days, attempts, sets, materials, progress, pace }: ExamData) {
  const recent = [...attempts].sort((a, b) => b.createdAt - a.createdAt);
  const entries = buildWrongEntries(recent.map(row => ({ ...row, courseName: course })));
  const open = entries.filter(row => !row.resolved);
  const due = dueWrongEntries(entries);
  const top = [...open].sort((a, b) => b.mistakeCount - a.mistakeCount)[0];
  const tasks: Task[] = [];
  const wrongUrl = learningTargetUrl({ kind: 'wrong', course });
  if (top) tasks.push({ to: wrongUrl, label: `미해결 오답 ${open.length}문항`, detail: top.question });
  if (due.length) tasks.push({ to: wrongUrl + '&status=due', label: `다시 확인할 문제 ${due.length}문항`, detail: due[0].question });
  const available = new Set(materials.map(m => m.id));
  const sessions = progress?.materials.filter(s => available.has(s.material_id)) || [];
  const active = sessions.find(s => s.resume_id);
  const practiced = new Set([...recent.flatMap(row => row.materialIds), ...sessions.filter(s => s.completed).map(s => s.material_id)]);
  const covered = materials.filter(m => practiced.has(m.id)).length;
  const latest = sets.filter(s => s.count > 0).sort((a,b) => b.createdAt - a.createdAt)[0];
  const latestWrong = top?.materialIds.find(id => available.has(id));
  const material = materials.find(m => m.id === (active?.material_id || latestWrong))
    ?? materials.find(m => !practiced.has(m.id)) ?? materials[0];
  const practice: Task | null = material ? {
    label: active ? '설명 학습 이어서 하기' : latestWrong ? '틀린 내용 설명하기' : '직접 설명하기',
    detail: material.name,
    to: active ? '/learn/' + encodeURIComponent(active.resume_id!) : '/learn?' + new URLSearchParams({ course, material: material.id }),
  } : null;
  const quiz: Task | null = latest
    ? { ...quizDestination(course, latest.id), label: '최근 퀴즈 다시 풀기', detail: latest.title }
    : material ? { to: '/quiz', state: { course, materialIds: [material.id], fromDashboard: true }, label: '퀴즈 만들기', detail: material.name } : null;
  for (const task of (days <= 3 && !active ? [quiz, practice] : [practice, quiz])) {
    if (task) tasks.push(task);
  }
  if (!tasks.length) tasks.push({ to: '/summary', state: { selectedCourse: course, fromDashboard: true }, label: '강의자료 추가', detail: course });
  const score = recent.slice(0, 3).reduce((sum, a) => ({ correct: sum.correct + a.correctCount, count: sum.count + a.count }), { correct: 0, count: 0 });
  return {
    tasks: tasks.slice(0, 3), open: open.length, accuracy: score.count ? Math.round(100 * score.correct / score.count) : null,
    progressLabel: pace ? '목표 진도' : !progress ? '퀴즈 풀이 자료' : '학습한 자료',
    progressValue: pace ? `${pace.progress}%` : `${covered}/${materials.length}`,
  };
}
