import { useSyncExternalStore } from 'react';

const CHANGED = 'tongkk:resume-dismissed';
const EMPTY = '[]';

function subscribe(listener: () => void) {
  window.addEventListener('storage', listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener('storage', listener);
    window.removeEventListener(CHANGED, listener);
  };
}

function read(key: string): string {
  try { return localStorage.getItem(key) || EMPTY; } catch { return EMPTY; }
}

function parse(value: string): string[] {
  try {
    const items: unknown = JSON.parse(value);
    return Array.isArray(items) ? items.filter((item): item is string => typeof item === 'string') : [];
  } catch { return []; }
}

/** 이 브라우저의 목록 표시만 숨긴다. 다른 계정이나 새 학습에는 적용하지 않는다. */
export function useResumeDismissals(ownerId: string | undefined) {
  const key = `tongkk:resume-dismissed:${encodeURIComponent(ownerId || '')}`;
  const snapshot = useSyncExternalStore(subscribe, () => ownerId ? read(key) : EMPTY, () => EMPTY);
  const dismissed = parse(snapshot);
  return {
    isDismissed: (item: string) => dismissed.includes(item),
    dismiss: (item: string) => {
      if (!ownerId) return;
      // 클릭 직전 값을 읽어 다른 화면에서 숨긴 항목도 보존한다.
      const next = Array.from(new Set([...parse(read(key)), item]));
      localStorage.setItem(key, JSON.stringify(next));
      window.dispatchEvent(new Event(CHANGED));
    },
  };
}
