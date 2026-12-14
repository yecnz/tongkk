// @vitest-environment jsdom
import { act, createElement as h } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  user: { email: '' } as { email: string } | null,
  resetPassword: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}));
vi.mock('../AuthContext', () => ({ useAuth: () => ({ user: mocks.user, resetPassword: mocks.resetPassword }) }));
vi.mock('../services/supabase', () => ({ supabase: { auth: { resetPasswordForEmail: mocks.resetPasswordForEmail } } }));
import { emailWaitSeconds, sendAuthEmail } from '../services/authEmails';
import ChangePasswordModal from './ChangePasswordModal';

let root: Root;
let container: HTMLDivElement;
let serial = 0;
const onClose = vi.fn();

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.user = { email: `password-change-${++serial}@example.test` };
  mocks.resetPasswordForEmail.mockResolvedValue({ error: null });
  mocks.resetPassword.mockImplementation((email: string) => sendAuthEmail('reset', email));
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(h(ChangePasswordModal, { onClose })));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function submit(twice = false) {
  await act(async () => {
    const form = container.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    if (twice) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

describe('password change email verification request', () => {
  it('shows the account email and never accepts a new password before email verification', () => {
    expect(container.textContent).toContain(mocks.user!.email);
    expect(container.textContent).toContain('메일의 인증 링크를 연 뒤');
    expect(container.querySelector('input')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('button'));
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  it('requests one email despite duplicate submits and keeps the delivery status in the modal', async () => {
    let finish!: (result: { error: null }) => void;
    mocks.resetPasswordForEmail.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await submit(true);
    expect(mocks.resetPassword).toHaveBeenCalledTimes(1);
    expect(mocks.resetPassword).toHaveBeenCalledWith(mocks.user!.email);
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledWith(mocks.user!.email, {
      redirectTo: `${window.location.origin}/auth/reset-password`,
    });
    expect([...container.querySelectorAll('button')].every(button => button.disabled)).toBe(true);
    await act(async () => container.querySelector('form')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(onClose).not.toHaveBeenCalled();
    expect(container.querySelector('[role=status]')).toBeNull();
    await act(async () => finish({ error: null }));
    expect(container.querySelector('[role=status]')?.textContent).toContain('메일을 요청했어요');
    expect(container.querySelector('[role=status]')?.textContent).toContain('메일이 도착하면');
    expect(onClose).not.toHaveBeenCalled();
    expect(emailWaitSeconds('reset', mocks.user!.email)).toBe(60);
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);
  });

  it('shares the reset-email cooldown across reopening the modal and permits retry after 60 seconds', async () => {
    await sendAuthEmail('reset', mocks.user!.email);
    await act(async () => root.render(h(ChangePasswordModal, { key: 'reopened', onClose })));
    expect(container.querySelector('button[type=submit]')?.textContent).toContain('60초 후');
    await submit();
    expect(mocks.resetPassword).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false);
    await submit();
    expect(mocks.resetPassword).toHaveBeenCalledTimes(1);
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(2);
  });

  it('explains a send failure and permits retry without claiming delivery', async () => {
    mocks.resetPasswordForEmail.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('인터넷 연결');
    expect(container.querySelector('[role=status]')).toBeNull();
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(false);
    await submit();
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(2);
    expect(container.querySelector('[role=alert]')).toBeNull();
    expect(container.querySelector('[role=status]')?.textContent).toContain('메일을 요청했어요');
  });

  it('honors the shared cooldown after the email provider rate limits requests', async () => {
    mocks.resetPasswordForEmail.mockResolvedValueOnce({ error: { status: 429, code: 'over_email_send_rate_limit' } });
    await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('메일 요청이 너무 많아요');
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);
    await submit();
    expect(mocks.resetPasswordForEmail).toHaveBeenCalledTimes(1);
  });

  it('disables requests if the current account has no email', async () => {
    mocks.user = null;
    await act(async () => root.render(h(ChangePasswordModal, { key: 'signed-out', onClose })));
    expect(container.querySelector('[role=alert]')?.textContent).toContain('다시 로그인');
    expect(container.querySelector<HTMLButtonElement>('button[type=submit]')?.disabled).toBe(true);
    await submit();
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });

  it('allows closing without sending a message', async () => {
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="닫기"]')!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.resetPassword).not.toHaveBeenCalled();
  });
});
