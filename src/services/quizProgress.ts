import type { QuizDifficulty, QuizQuestion, QuizQuestionType, SubjectiveGradeResult } from './gpt';
import { readPrivateSessionDraft, writePrivateSessionDraft } from './privateSession';

export type QuizDraft = {
  userId: string;
  course: string;
  attemptId: string;
  phase: 'quiz' | 'finishing' | 'result';
  quizzes: QuizQuestion[];
  current: number;
  answers: Record<number, number | string>;
  answerDrafts: Record<string, string>;
  subjectiveGrades: Record<number, SubjectiveGradeResult>;
  questionType: QuizQuestionType;
  difficulty: QuizDifficulty;
  examMode: boolean;
  remainingSeconds: number | null;
  quizStartedAt: number | null;
  finishedAt: number | null;
  timedOut: boolean;
  openedQuizTitle: string;
  activeQuizSetId: string | null;
  selectedMaterialIds: string[];
  savedAt: number;
};

const KEY = 'tongkk:quizDraft';
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const quizQuestionKey = (question: QuizQuestion, index: number) =>
  question.reviewSource && question.id ? JSON.stringify([question.id, question.version || 1])
    : question.id || `legacy:${index}:${question.question}`;

export function collectQuizAnswers(questions: QuizQuestion[], type: QuizQuestionType,
  answers: QuizDraft['answers'], drafts: QuizDraft['answerDrafts']): QuizDraft['answers'] {
  const collected = { ...answers };
  questions.forEach((question, index) => {
    if (collected[index] !== undefined || !['단답형', '주관식'].includes(question.type || type)) return;
    const draft = drafts[quizQuestionKey(question, index)]?.trim();
    if (draft) collected[index] = draft;
  });
  return collected;
}

export function readQuizDraft(userId?: string): QuizDraft | null {
  const draft = readPrivateSessionDraft<QuizDraft>(KEY, userId);
  if (!draft?.course || !Array.isArray(draft.quizzes) || !draft.quizzes.length
    || Date.now() - (draft.savedAt || 0) > MAX_AGE_MS) return null;
  // Existing drafts predate attempt IDs and text drafts. Upgrade once, retaining
  // that ID on subsequent reloads and ambiguous save retries.
  const restored: QuizDraft = { ...draft, attemptId: draft.attemptId || crypto.randomUUID(),
    phase: ['quiz', 'finishing', 'result'].includes(draft.phase) ? draft.phase : 'quiz',
    answerDrafts: draft.answerDrafts || {}, finishedAt: draft.finishedAt ?? null, timedOut: draft.timedOut || false };
  if (!draft.attemptId) writePrivateSessionDraft(KEY, restored);
  return restored;
}

export const writeQuizDraft = (draft: QuizDraft) => writePrivateSessionDraft(KEY, draft);

export function clearQuizDraft(userId?: string, attemptId?: string): void {
  try {
    // A late save must not erase a newer attempt or another account's draft.
    const draft = readPrivateSessionDraft<QuizDraft>(KEY, userId);
    if (draft && (!attemptId || draft.attemptId === attemptId)) sessionStorage.removeItem(KEY);
  } catch { /* Disabled storage cannot contain a recoverable draft. */ }
}
