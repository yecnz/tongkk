import { useLayoutEffect, useRef } from 'react';
import { requireSupabaseUser } from '../services/supabase';

export class UploadScopeChangedError extends Error {
  constructor() { super('화면 또는 로그인 계정이 바뀌어 자료 저장을 중단했어요. 현재 화면에서 파일을 다시 선택해 주세요.'); }
}

export type UploadOperation = {
  ownerId: string;
  isCurrent: () => boolean;
  assertCurrent: () => Promise<void>;
  finish: () => void;
};

/** 서버 분석은 계속될 수 있지만 이전 화면의 결과를 새 계정·과목에 저장하지 않는다. */
export function useUploadScope(ownerId: string | undefined, course: string | null) {
  const scopeRef = useRef({ active: false, pending: false, ownerId, course });
  useLayoutEffect(() => {
    const scope = { active: true, pending: false, ownerId, course };
    scopeRef.current = scope;
    return () => { scope.active = false; };
  }, [ownerId, course]);

  return (): UploadOperation | null => {
    const scope = scopeRef.current;
    if (!ownerId || !course || !scope.active || scope.pending || scope.ownerId !== ownerId || scope.course !== course) return null;
    scope.pending = true;
    const isCurrent = () => scope.active && scopeRef.current === scope;
    return {
      ownerId,
      isCurrent,
      assertCurrent: async () => {
        if (!isCurrent()) throw new UploadScopeChangedError();
        const user = await requireSupabaseUser();
        if (!isCurrent() || user.id !== ownerId) throw new UploadScopeChangedError();
      },
      finish: () => { scope.pending = false; },
    };
  };
}
