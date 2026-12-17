import { fetchCourses } from './courses';
import { formatSupabaseError, requireSupabaseUser, supabase } from './supabase';
import type { QuizDifficulty, QuizQuestionType, ReviewSource } from './gpt';

export type QuizAttemptAnswer = {
  questionId?: string;
  questionVersion?: number;
  options?: string[];
  answerIndex?: number;
  reviewSource?: ReviewSource;
  question: string;
  type: QuizQuestionType;
  studentAnswer: number | string | null;
  correctAnswer: number | string | null;
  isCorrect: boolean;
  score?: number;
  feedback?: string;
  explanation: string;
};

export type SavedQuizAttempt = {
  id: string;
  quizSetId: string | null;
  difficulty: QuizDifficulty;
  questionType: QuizQuestionType;
  count: number;
  correctCount: number;
  scorePercent: number;
  weakTopics: string[];
  answers: QuizAttemptAnswer[];
  durationSeconds: number | null;
  timedOut: boolean;
  materialIds: string[];
  createdAt: number;
};

type QuizAttemptRow = {
  id: string;
  quiz_set_id: string | null;
  difficulty: QuizDifficulty;
  question_type: QuizQuestionType;
  count: number;
  correct_count: number;
  score_percent: number;
  weak_topics: string[] | null;
  answers?: QuizAttemptAnswer[] | null;
  duration_seconds: number | null;
  timed_out: boolean;
  material_ids: string[] | null;
  created_at: string;
};

const toSavedQuizAttempt = (row: QuizAttemptRow): SavedQuizAttempt => ({
  id: row.id,
  quizSetId: row.quiz_set_id,
  difficulty: row.difficulty,
  questionType: row.question_type,
  count: row.count,
  correctCount: row.correct_count,
  scorePercent: row.score_percent,
  weakTopics: row.weak_topics || [],
  answers: row.answers || [],
  durationSeconds: row.duration_seconds,
  timedOut: row.timed_out,
  materialIds: row.material_ids || [],
  createdAt: new Date(row.created_at).getTime(),
});

const getCourseId = async (course: string) => {
  const courses = await fetchCourses();
  return courses.find(item => item.name === course)?.id || null;
};

// answers(문항별 응답 JSONB)는 응시당 수십 KB라 통계·페이스·개수 조회에 함께 받으면 Egress가 커진다.
// 응답 본문이 실제로 필요한 화면(퀴즈 리뷰/이어풀기, 복습노트 오답 추출)만 includeAnswers로 받는다.
export async function loadQuizAttemptsFromServer(
  course: string,
  options?: { includeAnswers?: boolean },
): Promise<SavedQuizAttempt[]> {
  const courseId = await getCourseId(course);
  if (!courseId) return [];

  const { data, error } = options?.includeAnswers
    ? await supabase
        .from('quiz_attempts')
        .select('id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, answers, duration_seconds, timed_out, material_ids, created_at')
        .eq('course_id', courseId)
        .order('created_at', { ascending: false })
    : await supabase
        .from('quiz_attempts')
        .select('id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, duration_seconds, timed_out, material_ids, created_at')
        .eq('course_id', courseId)
        .order('created_at', { ascending: false });

  if (error) throw new Error(formatSupabaseError(error));
  return (data || []).map(toSavedQuizAttempt);
}

export type SavedQuizAttemptWithCourse = SavedQuizAttempt & { courseName: string };

export async function loadAllQuizAttemptsFromServer(
  options?: { includeAnswers?: boolean },
): Promise<SavedQuizAttemptWithCourse[]> {
  const user = await requireSupabaseUser();
  const courses = await fetchCourses();
  const courseNameById = new Map(courses.map(course => [course.id, course.name]));

  const { data, error } = options?.includeAnswers
    ? await supabase
        .from('quiz_attempts')
        .select('id, course_id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, answers, duration_seconds, timed_out, material_ids, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
    : await supabase
        .from('quiz_attempts')
        .select('id, course_id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, duration_seconds, timed_out, material_ids, created_at')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

  if (error) throw new Error(formatSupabaseError(error));
  return (data || []).map((row): SavedQuizAttemptWithCourse => ({
    ...toSavedQuizAttempt(row),
    courseName: courseNameById.get(row.course_id) || '알 수 없는 과목',
  }));
}

export async function saveQuizAttemptToServer(
  course: string,
  attempt: Omit<SavedQuizAttempt, 'id' | 'createdAt'>,
  identity: { id: string; userId: string },
): Promise<SavedQuizAttempt> {
  const user = await requireSupabaseUser();
  if (user.id !== identity.userId) throw new Error('계정이 변경되어 풀이를 저장하지 않았습니다.');
  const courseId = await getCourseId(course);
  if (!courseId) {
    throw new Error('과목을 찾을 수 없습니다.');
  }

  if ((await requireSupabaseUser()).id !== identity.userId) {
    throw new Error('계정이 변경되어 풀이를 저장하지 않았습니다.');
  }
  // The browser reserves this UUID when the attempt starts and retains it in its
  // recovery draft. A lost response may retry the insert, but never create a new
  // attempt or overwrite the first completed result.
  const { data, error } = await supabase
    .from('quiz_attempts')
    .upsert({
      id: identity.id,
      course_id: courseId,
      user_id: user.id,
      quiz_set_id: attempt.quizSetId,
      difficulty: attempt.difficulty,
      question_type: attempt.questionType,
      count: attempt.count,
      correct_count: attempt.correctCount,
      score_percent: attempt.scorePercent,
      weak_topics: attempt.weakTopics,
      answers: attempt.answers,
      duration_seconds: attempt.durationSeconds,
      timed_out: attempt.timedOut,
      material_ids: attempt.materialIds,
    }, { onConflict: 'id', ignoreDuplicates: true })
    .select('id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, answers, duration_seconds, timed_out, material_ids, created_at')
    .maybeSingle();

  if (error) throw new Error(formatSupabaseError(error));
  if (data) return toSavedQuizAttempt(data);
  const { data: existing, error: readError } = await supabase.from('quiz_attempts')
    .select('id, quiz_set_id, difficulty, question_type, count, correct_count, score_percent, weak_topics, answers, duration_seconds, timed_out, material_ids, created_at')
    .eq('id', identity.id).eq('user_id', identity.userId).eq('course_id', courseId).single();
  if (readError) throw new Error(formatSupabaseError(readError));
  return toSavedQuizAttempt(existing);
}
