import { useEffect, useState } from 'react';
import { loadFlashcards } from '../../services/flashcards';
import { reviewRequest, type ReviewCard } from '../../services/reviews';
import LearningLink from '../learningSession/LearningLink';
import { reviewTasks, reviewTaskUrl, type ReviewTask } from './reviewTasks';

export default function ReviewNextStep({ reviewId }: { reviewId: string }) {
  const [next, setNext] = useState<ReviewTask | null>(null);
  useEffect(() => {
    let active = true;
    Promise.allSettled([reviewRequest<{ cards: ReviewCard[] }>('?due_only=true&limit=100'), loadFlashcards()])
      .then(([reviews, flashcards]) => {
        if (!active) return;
        const available = reviews.status === 'fulfilled' ? (reviews.value.cards || []).filter(card => card.id !== reviewId && !card.paused && !card.source_changed) : [];
        setNext(reviewTasks(available, flashcards.status === 'fulfilled' ? flashcards.value : [])[0] || null);
      });
    return () => { active = false; };
  }, [reviewId]);
  return <div className="learning-actions">
    {next && <LearningLink className="learning-button primary" to={reviewTaskUrl(next)}>다음 {next.kind === 'explanation' ? '설명 복습' : '암기 카드'} →</LearningLink>}
    <LearningLink className={`learning-button${next ? '' : ' primary'}`} to="/review?tab=today">오늘 복습으로 돌아가기</LearningLink>
  </div>;
}
