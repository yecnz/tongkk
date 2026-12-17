import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Card } from '../../common';
import CustomSelect from '../../components/CustomSelect';
import { loadMaterialProgress } from '../../services/materialProgress';
import { loadCourseMaterialsFromServer } from '../../services/materials';
import { loadQuizAttemptsFromServer } from '../../services/quizAttempts';
import { loadQuizSetsFromServer } from '../../services/quizSets';
import { formatDdayLabel, getDaysLeft, type Dday } from '../../services/studyPlanner';
import { examPlan, matchExamCourse, type ExamCourses, type ExamPace } from './examPlan';
import './ExamPanel.css';

type Props = { exams: Dday[]; courses: ExamCourses; pace: ExamPace[]; onConnect: (exam: Dday, courseId: string) => void };
const examKey = (exam: Dday) => exam.id || `${exam.date}/${exam.subj}`;

export default function ExamPanel({ exams, courses, pace, onConnect }: Props) {
  const [params, setParams] = useSearchParams();
  const current = exams.find(item => examKey(item) === params.get('exam')) || exams[0];
  if (!current) return null;
  const expanded = params.has('exam');
  const course = matchExamCourse(current, courses, pace);
  const goal = pace.find(plan => current.id && plan.ddayId === current.id && plan.course === course);
  const days = getDaysLeft(current.date);
  function select(key?: string) {
    setParams(prev => {
      const next = new URLSearchParams(prev);
      if (key) next.set('exam', key); else next.delete('exam');
      return next;
    }, { replace: true, preventScrollReset: true });
  }
  return <Card className="workflow-panel exam-panel" role="region" aria-label="시험 대비">
    <div className="exam-heading">
      <span className="exam-days">{formatDdayLabel(days)}</span>
      <div><h2>{current.subj}</h2><p>{[course, current.date].filter(Boolean).join(' · ')}</p></div>
      <button className="workflow-button" type="button" aria-expanded={expanded} aria-controls="exam-content"
        onClick={() => select(expanded ? undefined : examKey(current))}>{expanded ? '접기' : '시험 대비'}</button>
    </div>
    <div id="exam-content" hidden={!expanded}>
      {expanded && <>
        <div className="exam-selectors">
          {exams.length > 1 && <CustomSelect aria-label="대비할 시험" value={examKey(current)} onChange={select}
            options={exams.map(item => ({ value: examKey(item), label: item.subj + ' · ' + formatDdayLabel(getDaysLeft(item.date)) }))} />}
          {courses.length ? <CustomSelect aria-label="시험 대비 강의" value={courses.find(row => row.name === course)?.id || ''} placeholder="강의 선택"
            options={courses.map(row => ({ value: row.id, label: row.name }))} onChange={id => onConnect(current, id)} />
            : <a className="workflow-button" href="#courses-heading">강의 추가하기</a>}
          {goal && <span className="workflow-meta">{goal.progress >= 100 ? '목표 달성' : `오늘 목표 ${goal.today}${goal.unit}`}</span>}
        </div>
        {course && <ExamTasks key={course} course={course} days={days} pace={goal} />}
      </>}
    </div>
  </Card>;
}

type Data = Omit<Parameters<typeof examPlan>[0], 'course' | 'days' | 'pace'>;
function ExamTasks({ course, days, pace }: { course: string; days: number; pace?: ExamPace }) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    Promise.all([
      loadCourseMaterialsFromServer(course), loadQuizSetsFromServer(course),
      loadQuizAttemptsFromServer(course, { includeAnswers: true }),
      loadMaterialProgress(course, controller.signal).catch(() => null),
    ]).then(([materials, sets, attempts, progress]) => {
      if (!controller.signal.aborted) setData({ materials, sets, attempts, progress });
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [course, retry]);
  if (failed) return <div role="alert">시험 준비 기록을 불러오지 못했어요. <button type="button" className="workflow-button" onClick={() => setRetry(n => n + 1)}>다시 시도</button></div>;
  if (!data) return <p className="workflow-muted" role="status">학습 기록을 불러오는 중…</p>;
  const report = examPlan({ ...data, course, days, pace });
  const [first, ...rest] = report.tasks;
  return <>
    <dl className="exam-metrics">
      <div><dt>{report.progressLabel}</dt><dd>{report.progressValue}</dd></div>
      <div><dt>최근 정답률</dt><dd>{report.accuracy === null ? '—' : report.accuracy + '%'}</dd></div>
      <div><dt>미해결 오답</dt><dd>{report.open}개</dd></div>
    </dl>
    <div className="exam-caption">
      <span>정답률은 최근 퀴즈 최대 3회 기준</span>
      {!data.progress && <span role="status">설명 학습 기록 미연결 <button type="button" onClick={() => { setData(null); setRetry(n => n + 1); }}>다시 시도</button></span>}
      {data.progress?.limited && <span>설명 학습 최근 300회 기준</span>}
    </div>
    <h3>오늘의 추천 학습</h3>
    <div className="exam-action">
      <div><strong>{first.label}</strong><p>{first.detail}</p></div>
      <Link className="workflow-button workflow-primary" to={first.to} state={first.state}>오늘 학습 시작</Link>
    </div>
    {rest.map(task => <Link key={task.label} className="exam-action" to={task.to} state={task.state}>
      <div><strong>{task.label}</strong><p>{task.detail}</p></div><span aria-hidden="true">→</span>
    </Link>)}
  </>;
}
