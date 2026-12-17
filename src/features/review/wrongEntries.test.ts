import { expect, it } from 'vitest';
import type { SavedQuizAttemptWithCourse, QuizAttemptAnswer } from '../../services/quizAttempts';
import type { SavedQuizSet } from '../../services/quizSets';
import { buildWrongEntries, dueWrongEntries, practiceSource, retryQuestion, wrongSourceLinks } from './wrongEntries';

const answer: QuizAttemptAnswer = {
  questionId: 'one', questionVersion: 1, question: '다음 중 옳은 것은?', type: '객관식',
  correctAnswer: '옳음', studentAnswer: '틀림', isCorrect: false, explanation: '근거 p.3',
};
const attempt = (createdAt: number, overrides: Partial<QuizAttemptAnswer> = {}): SavedQuizAttemptWithCourse => ({
  id: String(createdAt), courseName: '알고리즘', quizSetId: 'set', createdAt, difficulty: '보통', questionType: '객관식',
  count: 1, correctCount: 0, scorePercent: 0, weakTopics: [], durationSeconds: null, timedOut: false,
  materialIds: ['source'], answers: [{ ...answer, ...overrides }],
});
const set: SavedQuizSet = {
  id: 'set', title: '기초', difficulty: '보통', questionType: '객관식', count: 2, materialIds: ['source'],
  questions: ['other', 'one'].map(id => ({ id, version: 1, question: answer.question, explanation: answer.explanation,
    options: [id, '옳음'], answer: 1 })), createdAt: 1, updatedAt: 1,
};
const threeDays = 3 * 86_400_000;

it('keeps identical prompts distinct by course, question ID and version', () => {
  const entries = buildWrongEntries([attempt(1), attempt(2, { questionId: 'other' }), attempt(3, { questionVersion: 2 }),
    { ...attempt(4), courseName: '운영체제' }, attempt(5, { isCorrect: true })]);
  expect(entries.length).toBe(4);
  expect(entries.map(e => e.resolved)).toEqual([false, false, false, true]);
  expect(retryQuestion(entries[3], [set])?.options).toEqual(['one', '옳음']);
  expect(retryQuestion(entries[1], [set])).toBeNull();
  expect(retryQuestion(entries[2], [set])?.options).toEqual(['other', '옳음']);
});

it('counts mistakes, schedules one delayed check after resolution and reopens a missed check', () => {
  const attempts = [attempt(2), attempt(4, { isCorrect: true }), attempt(1), attempt(3, { isCorrect: true })];
  const history = buildWrongEntries(attempts);
  expect(history[0]).toMatchObject({ resolved: true, mistakeCount: 2, studentAnswer: '틀림', createdAt: 2 });
  expect(dueWrongEntries(history, 2 + threeDays)).toHaveLength(0);
  expect(dueWrongEntries(history, 3 + threeDays)).toHaveLength(1);
  expect(buildWrongEntries([...attempts, attempt(3 + threeDays, { isCorrect: true })])[0].checkAt).toBeNull();
  expect(buildWrongEntries([...attempts, attempt(3 + threeDays)])[0]).toMatchObject({ resolved: false, checkAt: null, mistakeCount: 3 });
});

it('uses the saved options when a set has gone, and never takes a different set by title', () => {
  const ancient = { ...attempt(1, { questionId: undefined }), quizSetId: null };
  const [orphan] = buildWrongEntries([ancient]);
  expect(retryQuestion(orphan, [set])).toBeNull();
  const [stored] = buildWrongEntries([attempt(1, { options: ['옳음', '다름'], answerIndex: 0 })]);
  expect(retryQuestion(stored, [])).toMatchObject({ options: ['옳음', '다름'], answer: 0,
    reviewSource: { materialIds: ['source'], quizSetId: 'set', questionIndex: 0 } });
});

it('recovers old questions by position only in the recorded set and keeps the ID through retries', () => {
  const legacy = { ...attempt(1), answers: [0, 1].map(() => ({ ...answer, questionId: undefined })) };
  const entries = buildWrongEntries([legacy]);
  expect(entries).toHaveLength(2);
  const restored = retryQuestion(entries[1], [set]);
  expect(restored).toMatchObject({ id: 'set:1', answer: 1, options: ['one', '옳음'] });
  const retried = { ...attempt(2, { questionId: restored!.id, isCorrect: true, reviewSource: restored!.reviewSource }), quizSetId: null };
  expect(buildWrongEntries([legacy, retried]).filter(e => !e.resolved)).toHaveLength(1);
});

it('links to the specific original page and lets the reader choose among multiple sources', () => {
  const [entry] = buildWrongEntries([attempt(1)]);
  const params = (ids: string[]) => new URL(wrongSourceLinks({ ...entry, materialIds: ids })[0].url, 'https://local.invalid').searchParams;
  expect(params(['one']).get('page')).toBe('3');
  expect(params(['one']).get('material')).toBe('one');
  expect(params(['one', 'two']).getAll('candidate')).toEqual(['one', 'two']);
  expect(wrongSourceLinks({ ...entry, materialIds: [] })).toEqual([]);
});

it('uses only unresolved questions, their answers and explanations for fresh practice', () => {
  const entries = buildWrongEntries([attempt(1), attempt(2, { questionId: 'two', explanation: '해결한 해설' }),
    attempt(3, { questionId: 'two', isCorrect: true })]);
  const practice = practiceSource(entries)!;
  expect(practice.markdown).toContain('근거 p.3');
  expect(practice.markdown).not.toContain('틀림');
  expect(practice.markdown).not.toContain('해결한 해설');
  expect(practiceSource(entries.filter(e => e.resolved))).toBeNull();
});
