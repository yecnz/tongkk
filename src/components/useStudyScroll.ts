import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

type Position = { top: number; lists: Map<string, number> };

// Restore only entries in this tab. Lists can arrive after the route's first render.
export function useStudyScroll(owner: string) {
  const { pathname, hash, key, state } = useLocation();
  const fromList = Boolean(state?.originListKey);
  const navigation = useNavigationType();
  const positions = useRef(new Map<string, Position>());
  const previousPath = useRef(pathname);
  useLayoutEffect(() => {
    const prior = history.scrollRestoration;
    history.scrollRestoration = 'manual';
    const saved = positions.current;
    return () => { history.scrollRestoration = prior; saved.clear(); };
  }, [owner]);

  useLayoutEffect(() => {
    const entries = positions.current;
    const stored = navigation === 'POP' && !hash ? entries.get(key) : undefined;
    const current: Position = { top: stored?.top ?? 0, lists: new Map(stored?.lists) };
    let waiting = Boolean(stored);
    const capture = (event: Event) => {
      if (waiting) return;
      if (event.target === document || event.target === window) current.top = window.scrollY;
      const el = event.target;
      if (el instanceof HTMLElement && el.dataset.scrollList) current.lists.set(el.dataset.scrollList, el.scrollTop);
    };
    const stop = () => { waiting = false; observer?.disconnect(); };
    const restore = () => {
      if (!waiting) return;
      window.scrollTo({ top: current.top, behavior: 'instant' });
      let complete = Math.abs(window.scrollY - current.top) < 2;
      for (const [name, top] of current.lists) {
        if (!top) continue;
        const node = [...document.querySelectorAll<HTMLElement>('[data-scroll-list]')].find(el => el.dataset.scrollList === name);
        if (!node) { complete = false; continue; }
        node.scrollTop = top;
        if (Math.abs(node.scrollTop - top) >= 2) complete = false;
      }
      if (complete) stop();
    };
    const observer = stored ? new MutationObserver(restore) : null;
    const interrupts = ['wheel', 'touchstart', 'pointerdown', 'keydown'];
    if (stored) {
      observer?.observe(document.body, { childList: true, subtree: true });
      interrupts.forEach(type => window.addEventListener(type, stop, { once: true, passive: true }));
      restore();
    } else if ((previousPath.current !== pathname || (fromList && navigation === 'PUSH')) && !hash) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    previousPath.current = pathname;
    current.top = stored?.top ?? window.scrollY;
    const timeout = stored ? window.setTimeout(stop, 5000) : undefined;
    window.addEventListener('scroll', capture, true);
    return () => {
      stop();
      clearTimeout(timeout);
      window.removeEventListener('scroll', capture, true);
      interrupts.forEach(type => window.removeEventListener(type, stop));
      entries.set(key, current);
      if (entries.size > 40) entries.delete(entries.keys().next().value!);
    };
  }, [key, pathname, hash, navigation, owner, fromList]);
}
