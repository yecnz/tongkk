import type { QuizQuestion } from '../../services/gpt';
import type { QuizAttemptAnswer, SavedQuizAttemptWithCourse } from '../../services/quizAttempts';
import type { SavedQuizSet } from '../../services/quizSets';
import { buildSourceUrl, parseSourcePage } from '../sources/sourceNavigation';

export type WrongEntry = QuizAttemptAnswer & {
  entryKey: string;
  courseName: string;
  materialIds: string[];
  quizSetId: string | null;
  attemptId: string;
  questionIndex: number;
  createdAt: number;
  mistakeCount: number;
  resolved: boolean;
  checkAt: number | null;
};

// First success after a mistake schedules one delayed check. An early retake
// doesn't skip that check. Any subsequent mistake reopens the original entry.
const CHECK_DELAY = 3 * 24 * 60 * 60 * 1000;

export function buildWrongEntries(attempts: SavedQuizAttemptWithCourse[]): WrongEntry[] {
  const entries = new Map<string, WrongEntry>();
  for (const attempt of [...attempts].sort((a, b) => a.createdAt - b.createdAt)) {
    for (const [questionIndex, answer] of attempt.answers.entries()) {
      const quizSetId = answer.reviewSource ? answer.reviewSource.quizSetId : attempt.quizSetId;
      const sourceIndex = answer.reviewSource?.questionIndex ?? questionIndex;
      // Matches the ID assigned by quizSets.ts for old, unversioned sets.
      // Unlinked historical questions are never combined by their text.
      const questionId = answer.questionId || (quizSetId ? `${quizSetId}:${sourceIndex}` : `attempt:${attempt.id}:${questionIndex}`);
      const questionVersion = answer.questionVersion || 1;
      const key = JSON.stringify([attempt.courseName, questionId, questionVersion]);
      const entry = entries.get(key);
      if (answer.isCorrect) {
        if (!entry) continue;
        if (!entry.resolved) entry.checkAt = attempt.createdAt + CHECK_DELAY;
        else if (entry.checkAt && attempt.createdAt >= entry.checkAt) entry.checkAt = null;
        entry.resolved = true;
        continue;
      }
      const materialIds = answer.reviewSource?.materialIds ?? attempt.materialIds ?? [];
      const inheritedSource = !quizSetId && entry?.quizSetId
        ? { quizSetId: entry.quizSetId, questionIndex: entry.reviewSource?.questionIndex ?? entry.questionIndex, materialIds: entry.materialIds }
        : undefined;
      entries.set(key, {
        ...answer, entryKey: key, questionId, questionVersion, courseName: attempt.courseName,
        reviewSource: answer.reviewSource ?? inheritedSource,
        quizSetId: quizSetId ?? entry?.quizSetId ?? null,
        materialIds: materialIds.length ? materialIds : entry?.materialIds || [],
        attemptId: attempt.id, questionIndex, createdAt: attempt.createdAt,
        resolved: false, mistakeCount: (entry?.mistakeCount ?? 0) + 1, checkAt: null,
      });
    }
  }
  return [...entries.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export function dueWrongEntries(entries: WrongEntry[], now = Date.now()) {
  return entries.filter(entry => entry.checkAt !== null && entry.checkAt <= now);
}

type QuestionRef = Pick<WrongEntry, 'quizSetId' | 'questionIndex' | 'question' | 'questionId' | 'questionVersion' | 'reviewSource'>;

export function originalQuestion(entry: QuestionRef, sets: SavedQuizSet[]) {
  const set = sets.find(s => s.id === entry.quizSetId);
  const index = entry.reviewSource?.questionIndex ?? entry.questionIndex;
  const question = entry.questionId && entry.questionId !== `${entry.quizSetId}:${index}`
    ? set?.questions.find(q => q.id === entry.questionId && (q.version || 1) === (entry.questionVersion || 1))
    : set?.questions[index];
  return question?.question === entry.question && (question.version || 1) === (entry.questionVersion || 1) ? question : undefined;
}

export function retryQuestion(entry: WrongEntry, sets: SavedQuizSet[]): QuizQuestion | null {
  const original = originalQuestion(entry, sets);
  const materialIds = entry.materialIds.length ? entry.materialIds : sets.find(s => s.id === entry.quizSetId)?.materialIds ?? [];
  const quiz: QuizQuestion = {
    question: entry.question, type: entry.type, explanation: entry.explanation,
    id: entry.questionId, version: entry.questionVersion,
    reviewSource: { quizSetId: entry.quizSetId, questionIndex: entry.reviewSource?.questionIndex ?? entry.questionIndex, materialIds },
  };
  if (entry.type === '객관식' || entry.type === 'OX') {
    // The snapshot uses the option order actually shown, even if the original set was deleted.
    const options = entry.options ?? original?.options;
    const answer = entry.options ? entry.answerIndex : original?.answer;
    if (!options || answer === undefined || !Number.isInteger(answer) || options[answer] === undefined) return null;
    if (typeof entry.correctAnswer === 'string' && options[answer] !== entry.correctAnswer) return null;
    return { ...quiz, answer, options };
  }
  const answerText = typeof entry.correctAnswer === 'string' ? entry.correctAnswer : original?.answerText;
  return answerText ? { ...quiz, answerText } : null;
}

export function wrongSourceLinks(entry: WrongEntry) {
  const ids = entry.materialIds;
  if (!ids.length) return [];
  const matches = (entry.explanation || '').matchAll(/\bpp?\.\s*(\d+)|(\d+)\s*(?:페이지|쪽)/gi);
  const pages = new Set<number>();
  for (const match of matches) {
    const page = parseSourcePage(match[1] || match[2]);
    if (page) pages.add(page);
  }
  if (pages.size) return [...pages].map(page => ({
    title: `원문 ${page}쪽`,
    url: buildSourceUrl({ courseName: entry.courseName, page, ...(ids.length === 1 ? { materialId: ids[0] } : { candidates: ids }) }),
  }));
  return ids.map((material, index) => ({
    title: ids.length === 1 ? '원문 보기' : `자료 ${index + 1} 보기`,
    url: `/summary?${new URLSearchParams({ course: entry.courseName, view: 'material', material })}`,
  }));
}

export function practiceSource(entries: WrongEntry[]) {
  const focus = entries.filter(entry => !entry.resolved && (entry.explanation || typeof entry.correctAnswer === 'string'))
    .sort((a, b) => b.mistakeCount - a.mistakeCount || b.createdAt - a.createdAt).slice(0, 5);
  if (!focus.length) return null;
  return {
    markdown: focus.map(entry => [
      `기존 질문: ${entry.question}`,
      typeof entry.correctAnswer === 'string' ? `정답: ${entry.correctAnswer}` : '',
      entry.explanation,
    ].filter(Boolean).join('\n')).join('\n\n---\n\n'),
    materialIds: [...new Set(focus.flatMap(entry => entry.materialIds))],
    exclude: focus.map(entry => entry.question),
  };
}
