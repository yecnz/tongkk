import { dueFlashcards, type Flashcard } from '../../services/flashcards';
import type { ReviewCard } from '../../services/reviews';

export type ReviewTask = { kind: 'explanation'; card: ReviewCard } | { kind: 'flashcard'; card: Flashcard };
export function reviewTasks(reviews: ReviewCard[], flashcards: Flashcard[]): ReviewTask[] {
  return [...reviews.map(card => ({ kind: 'explanation' as const, card })),
    ...dueFlashcards(flashcards).map(card => ({ kind: 'flashcard' as const, card }))]
    .sort((a, b) => Date.parse(a.card.due_at) - Date.parse(b.card.due_at) || a.card.id.localeCompare(b.card.id));
}
export function reviewTaskUrl(task: ReviewTask) {
  return task.kind === 'explanation' ? `/learn/review/${encodeURIComponent(task.card.id)}`
    : `/flashcards?card=${encodeURIComponent(task.card.id)}&from=today`;
}
