// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ user: { id: 'owner' }, readPath: vi.fn() }));
vi.mock('../../AuthContext', () => ({ useAuth: () => ({ user: mocks.user }) }));
vi.mock('../../services/courses', () => ({ fetchCourses: async () => [{ id: 'course', name: '과목' }] }));
vi.mock('../../services/materials', () => ({ loadCourseMaterialsFromServer: async () => [] }));
vi.mock('../../services/flashcards', async original => ({ ...await original<typeof import('../../services/flashcards')>(), loadFlashcards: async () => [] }));
vi.mock('../../services/studyPaths', async original => ({ ...await original<typeof import('../../services/studyPaths')>(), readStudyPath: mocks.readPath }));
import Flashcards from '../flashcards/Flashcards';
import StudyPaths from '../studyPath/StudyPaths';
let root: Root, container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); localStorage.clear(); mocks.user = { id: 'owner' };
  vi.clearAllMocks(); container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  mocks.readPath.mockResolvedValue({ id: 'path', course_id: 'course', title: '원래 코스', revision: 1, created_at: '', updated_at: '',
    chapters: [{ id: 'chapter', title: '챕터', objective: '목표', material_id: 'm', material_name: '자료', unit_ids: ['u'], source_hash: 'hash', source_labels: ['p1'], included: true, source_changed: false, session_id: null, session_status: null, completed: false }] });
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const button = (label: string) => [...container.querySelectorAll('button')].find(b => b.textContent === label)!;
const click = async (label: string) => act(async () => button(label).click());
const app = () => <BrowserRouter><Routes><Route path="/" element={<p>대시보드</p>} /><Route path="/flashcards" element={<Flashcards />} /><Route path="/study-paths" element={<StudyPaths />} /></Routes></BrowserRouter>;
async function render(url: string) {
  window.history.replaceState({}, '', '/'); window.history.pushState({}, '', url);
  await act(async () => root.render(app()));
}
async function edit(input: HTMLInputElement | HTMLTextAreaElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function historyGo(direction: number) {
  await act(async () => { window.history.go(direction); await new Promise(resolve => setTimeout(resolve, 50)); });
}
it('restores card drafts after browser back and forward while retaining custom-link confirmation', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  await render('/flashcards'); await click('카드 만들기'); await click('직접 카드 추가');
  await edit(container.querySelector('textarea')!, '뒤로 가도 남을 질문');
  await edit(container.querySelectorAll('textarea')[1], '뒤로 가도 남을 답');
  await act(async () => (container.querySelector('.learning-header-back') as HTMLAnchorElement).click());
  expect(confirm).toHaveBeenCalledOnce(); expect(container.querySelector('textarea')!.value).toBe('뒤로 가도 남을 질문');
  await historyGo(-1); expect(window.location.pathname).toBe('/');
  await historyGo(1);
  expect(container.querySelector('textarea')!.value).toBe('뒤로 가도 남을 질문');
  expect(container.querySelectorAll('textarea')[1].value).toBe('뒤로 가도 남을 답');
  expect(container.textContent).toContain('보관한 카드 초안을 불러왔어요');
});
it('restores course edits after browser back and reload, retaining fresh server progress', async () => {
  await render('/study-paths?path=path'); await edit(container.querySelector('input')!, '보관할 코스 제목');
  await edit(container.querySelectorAll('input')[1], '보관할 챕터 제목');
  await historyGo(-1); await historyGo(1);
  expect(container.querySelector('input')!.value).toBe('보관할 코스 제목');
  expect(container.querySelectorAll('input')[1].value).toBe('보관할 챕터 제목');
  await act(async () => root.unmount()); root = createRoot(container);
  await act(async () => root.render(app()));
  expect(container.querySelector('input')!.value).toBe('보관할 코스 제목');
  await click('편집 되돌리기'); expect(container.querySelector('input')!.value).toBe('원래 코스');
  expect(localStorage.getItem('tongkk:learning-edit:owner:study-path:path')).toBeNull();
});
it('does not restore another account’s card drafts', async () => {
  await render('/flashcards'); await click('카드 만들기'); await click('직접 카드 추가');
  await edit(container.querySelector('textarea')!, '계정 전용 초안');
  mocks.user = { id: 'another' }; await act(async () => root.render(app()));
  expect(container.textContent).not.toContain('보관한 카드 초안을 불러왔어요');
  await click('카드 만들기'); expect(container.querySelector('textarea')).toBeNull();
  mocks.user = { id: 'owner' }; await act(async () => root.render(app()));
  expect(container.querySelector('textarea')!.value).toBe('계정 전용 초안');
});
it('asks before applying a course draft based on an older server revision', async () => {
  localStorage.setItem('tongkk:learning-edit:owner:study-path:path', JSON.stringify({ baseRevision: 0, title: '이전 초안', chapters: [{ id: 'chapter', title: '이전 챕터', included: true }] }));
  await render('/study-paths?path=path');
  expect(container.querySelector('input')!.value).toBe('원래 코스');
  expect(container.textContent).toContain('다른 화면에서 변경됐어요');
  await click('보관한 초안 적용'); expect(container.querySelector('input')!.value).toBe('이전 초안');
  expect(JSON.parse(localStorage.getItem('tongkk:learning-edit:owner:study-path:path')!).baseRevision).toBe(1);
});
