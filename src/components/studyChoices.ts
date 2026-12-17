import { createContext, useContext, useLayoutEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';

// Created per signed-in workspace. Only selectors, never answers or source bodies.
export const StudyChoices = createContext<Map<string, unknown> | null>(null);

export function useStudyChoice<T>(name: string, initial: T) {
  const entries = useContext(StudyChoices);
  const { key } = useLocation();
  const id = key + ':' + name;
  const result = useState<T>(() => entries?.has(id) ? entries.get(id) as T : initial);
  const [value] = result;
  useLayoutEffect(() => {
    if (!entries) return;
    entries.delete(id);
    entries.set(id, value);
    if (entries.size > 240) entries.delete(entries.keys().next().value!);
  }, [entries, id, value]);
  return result;
}
