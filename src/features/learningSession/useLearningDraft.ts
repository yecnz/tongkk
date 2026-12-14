import { useCallback, useEffect, useState } from 'react';
import { useLearningNavigation } from './navigation';

/** The owning screen is keyed by user and document, so drafts never cross accounts. */
export function useLearningDraft<T>(ownerId: string, scope: string, validate: (value: unknown) => value is T) {
  const key = `tongkk:learning-edit:${encodeURIComponent(ownerId)}:${scope}`;
  const [initial] = useState<T | null>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) || 'null');
      return validate(value) ? value : null;
    } catch { return null; }
  });
  const [error, setError] = useState('');
  const persist = useCallback((value: T | null) => {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      setError('');
    } catch {
      setError('이 브라우저에 초안을 보관하지 못했어요. 화면을 떠나기 전에 저장해 주세요.');
    }
  }, [key]);
  return { initial, persist, error };
}

export function useLearningDraftGuard(busy: boolean, dirty: boolean, beforeLeave: () => void) {
  const { beforeLeaveRef } = useLearningNavigation();
  useEffect(() => {
    beforeLeaveRef.current = async () => { beforeLeave(); };
    const prevent = (event: BeforeUnloadEvent) => { if (dirty || busy) event.preventDefault(); };
    window.addEventListener('beforeunload', prevent);
    return () => { beforeLeaveRef.current = null; window.removeEventListener('beforeunload', prevent); };
  }, [beforeLeaveRef, beforeLeave, busy, dirty]);
}
