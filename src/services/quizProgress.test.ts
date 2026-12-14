// @vitest-environment jsdom
import { beforeEach, expect, it } from 'vitest';
import { clearQuizDraft, collectQuizAnswers, readQuizDraft, writeQuizDraft, type QuizDraft } from './quizProgress';
import { syncPrivateSessionUser } from './privateSession';

const draft = (id: string): QuizDraft => ({ userId: 'alice', course: '과목', attemptId: id, phase: 'result',
  quizzes: [{ id: 'q', question: '질문', explanation: '해설' }], current: 0, answers: { 0: '답' }, answerDrafts: { q: '답' },
  subjectiveGrades: {}, questionType: '단답형', difficulty: '보통', examMode: false, remainingSeconds: null,
  quizStartedAt: 1, finishedAt: 2, timedOut: false, openedQuizTitle: '퀴즈', activeQuizSetId: null, selectedMaterialIds: [], savedAt: Date.now() });
beforeEach(() => { sessionStorage.clear(); syncPrivateSessionUser('alice'); });

it('keeps a newer attempt when an earlier save finishes late', () => {
  writeQuizDraft(draft('new')); clearQuizDraft('alice', 'old');
  expect(readQuizDraft('alice')?.attemptId).toBe('new');
  clearQuizDraft('alice', 'new'); expect(readQuizDraft('alice')).toBeNull();
});

it('upgrades legacy drafts with a stable ID and never restores another account', () => {
  const old = { ...draft('') }; delete (old as Partial<QuizDraft>).attemptId;
  sessionStorage.setItem('tongkk:quizDraft', JSON.stringify(old));
  const restored = readQuizDraft('alice'); expect(restored?.attemptId).toBeTruthy();
  expect(readQuizDraft('alice')?.attemptId).toBe(restored?.attemptId);
  expect(readQuizDraft('bob')).toBeNull();
});

it('includes unfinished written answers at final submission without replacing submitted answers', () => {
  const questions = [{ id: 'first', type: '단답형' as const, question: '첫째', explanation: '' },
    { id: 'second', type: '주관식' as const, question: '둘째', explanation: '' }];
  expect(collectQuizAnswers(questions, '단답형', { 0: '제출 답' }, { first: '다른 초안', second: ' 설명 초안 ' }))
    .toEqual({ 0: '제출 답', 1: '설명 초안' });
});
