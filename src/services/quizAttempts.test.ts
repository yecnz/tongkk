import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: vi.fn(), courses: vi.fn(), upsert: vi.fn(), insertResult: vi.fn(), read: vi.fn(), eq: vi.fn() }));
vi.mock('./courses', () => ({ fetchCourses: mocks.courses }));
vi.mock('./supabase', () => ({
  requireSupabaseUser: mocks.user, formatSupabaseError: (error: { message: string }) => error.message,
  supabase: { from: () => ({ upsert: mocks.upsert, select: () => ({ eq: mocks.eq }) }) },
}));
import { saveQuizAttemptToServer, type SavedQuizAttempt } from './quizAttempts';
const payload: Omit<SavedQuizAttempt, 'id' | 'createdAt'> = {
  quizSetId: null, difficulty: '보통', questionType: '단답형', count: 1, correctCount: 1, scorePercent: 100,
  weakTopics: [], answers: [{ question: '용어?', type: '단답형', studentAnswer: '인출', correctAnswer: '인출', isCorrect: true, explanation: '설명' }],
  durationSeconds: 20, timedOut: false, materialIds: ['material'],
};
const row = { id: 'attempt', quiz_set_id: null, difficulty: '보통', question_type: '단답형', count: 1,
  correct_count: 1, score_percent: 100, weak_topics: [], answers: payload.answers, duration_seconds: 20,
  timed_out: false, material_ids: ['material'], created_at: '2026-12-14T01:00:00Z' };
beforeEach(() => {
  vi.resetAllMocks(); mocks.user.mockResolvedValue({ id: 'alice' }); mocks.courses.mockResolvedValue([{ id: 'course', name: '과목' }]);
  mocks.upsert.mockReturnValue({ select: () => ({ maybeSingle: mocks.insertResult }) });
  mocks.eq.mockReturnValue({ eq: mocks.eq, single: mocks.read });
  mocks.insertResult.mockResolvedValue({ data: row, error: null }); mocks.read.mockResolvedValue({ data: row, error: null });
});

it('reserves the same primary key and never overwrites an already stored attempt', async () => {
  await saveQuizAttemptToServer('과목', payload, { id: 'attempt', userId: 'alice' });
  expect(mocks.upsert).toHaveBeenCalledWith(expect.objectContaining({ id: 'attempt', user_id: 'alice', course_id: 'course' }),
    { onConflict: 'id', ignoreDuplicates: true });
  mocks.insertResult.mockResolvedValue({ data: null, error: null });
  const replay = await saveQuizAttemptToServer('과목', payload, { id: 'attempt', userId: 'alice' });
  expect(replay.id).toBe('attempt'); expect(replay.scorePercent).toBe(100);
  expect(mocks.eq.mock.calls).toEqual([['id', 'attempt'], ['user_id', 'alice'], ['course_id', 'course']]);
});

it('retries a lost response with the same identity and returns the stored result', async () => {
  mocks.insertResult.mockRejectedValueOnce(new Error('response lost')).mockResolvedValueOnce({ data: null, error: null });
  await expect(saveQuizAttemptToServer('과목', payload, { id: 'attempt', userId: 'alice' })).rejects.toThrow('response lost');
  expect((await saveQuizAttemptToServer('과목', payload, { id: 'attempt', userId: 'alice' })).id).toBe('attempt');
  expect(mocks.upsert.mock.calls.map(call => call[0].id)).toEqual(['attempt', 'attempt']);
});

it('refuses a save when the account changes while resolving the course', async () => {
  mocks.user.mockResolvedValueOnce({ id: 'alice' }).mockResolvedValueOnce({ id: 'bob' });
  await expect(saveQuizAttemptToServer('과목', payload, { id: 'attempt', userId: 'alice' })).rejects.toThrow('계정이 변경');
  expect(mocks.upsert).not.toHaveBeenCalled();
});
