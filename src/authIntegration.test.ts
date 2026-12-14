// @vitest-environment jsdom
import { act, createElement as h, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const auth = vi.hoisted(() => ({ initialize: vi.fn(), getSession: vi.fn(), getClaims: vi.fn(), getUser: vi.fn(), onAuthStateChange: vi.fn(),
  setSession: vi.fn(), signUp: vi.fn(), signOut: vi.fn(), updateUser: vi.fn(), resetPasswordForEmail: vi.fn(), resend: vi.fn(), verifyOtp: vi.fn() }));
vi.mock('./services/supabase', () => ({ supabase: { auth } }));
vi.mock('./services/courses', () => ({ invalidateCoursesCache: vi.fn() }));
vi.mock('./services/materials', () => ({ invalidateMaterialsCache: vi.fn() }));
vi.mock('./services/summaries', () => ({ invalidateSummariesCache: vi.fn() }));
vi.mock('./services/quizSets', () => ({ invalidateQuizSetsCache: vi.fn() }));
vi.mock('./services/learningSessions', () => ({ clearLearningDrafts: vi.fn() }));
import { AuthProvider, useAuth } from './AuthContext';
import { AuthGateProvider, useAuthGate } from './AuthGateContext';
import { ToastProvider } from './ToastContext';
import Auth from './pages/Auth';
import Legal from './pages/Legal';
import LoginModal from './components/LoginModal';
import AuthCallbackBoundary from './components/AuthCallbackBoundary';

const session = { access_token: 'synthetic', refresh_token: 'synthetic', user: { id: 'user-1', email: 'student@example.test' } };
function recoveryClaims(method = 'recovery') {
  const now = Math.floor(Date.now() / 1000);
  return { sub: session.user.id, role: 'authenticated', session_id: 'recovery-session-1', exp: now + 3600,
    amr: [{ method, timestamp: now }] };
}
let root: Root | null = null;
let container: HTMLDivElement;
let currentAuth: ReturnType<typeof useAuth>;
const closed = vi.fn();
function Probe() {
  const value = useAuth();
  useEffect(() => { currentAuth = value; }, [value]);
  return null;
}
async function render(path: string, options: { modal?: boolean; signup?: boolean; keepUrl?: boolean } = {}) {
  if (root) await act(async () => root!.unmount());
  document.body.innerHTML = '';
  if (!options.keepUrl) window.history.replaceState(null, '', path);
  container = document.createElement('div'); document.body.appendChild(container);
  root = createRoot(container);
  const content = options.modal
    ? h(LoginModal, { onClose: closed, initialMode: options.signup ? 'signUp' : 'signIn' })
    : h(AuthCallbackBoundary, null, h(Routes, null,
      h(Route, { path: '/auth', element: h(Auth) }),
      h(Route, { path: '/auth/reset-password', element: h(Auth) }),
      h(Route, { path: '/', element: h('p', null, '대시보드 테스트') })));
  await act(async () => root!.render(h(AuthProvider, null, h(MemoryRouter, { initialEntries: [path] },
    h(ToastProvider, null, h(Probe), content)))));
}
async function input(index: number, value: string) {
  await act(async () => {
    const element = container.querySelectorAll('input')[index];
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function click(text: string) {
  await act(async () => {
    const button = [...container.querySelectorAll('button')].find(b => b.textContent === text);
    expect(button, text).toBeTruthy(); button!.click();
  });
}
async function submit(twice = false) {
  await act(async () => {
    const form = container.querySelector('form')!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    if (twice) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  auth.initialize.mockResolvedValue({ error: null });
  auth.getSession.mockResolvedValue({ data: { session }, error: null });
  auth.getClaims.mockResolvedValue({ data: { claims: recoveryClaims('password') }, error: null });
  auth.getUser.mockResolvedValue({ data: { user: session.user }, error: null });
  auth.signOut.mockResolvedValue({ error: null });
  auth.onAuthStateChange.mockReturnValue({ data: { listener: null, subscription: { unsubscribe: vi.fn() } } });
  auth.updateUser.mockResolvedValue({ error: null });
  auth.setSession.mockResolvedValue({ error: null });
  auth.resetPasswordForEmail.mockResolvedValue({ error: null });
  auth.resend.mockResolvedValue({ error: null });
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null; document.body.innerHTML = ''; vi.unstubAllGlobals();
});

describe('password recovery routing and forms', () => {
  beforeEach(() => {
    auth.getClaims.mockResolvedValue({ data: { claims: recoveryClaims() }, error: null });
  });
  it('keeps the password form after reload with a restored session and no URL tokens', async () => {
    await render('/auth/reset-password');
    expect(container.textContent).toContain('새 비밀번호 설정');
    expect(currentAuth.recoveryMode).toBe(true);
    await render('/auth/reset-password');
    expect(container.querySelectorAll('input[type=password]')).toHaveLength(2);
  });
  it('routes a legacy recovery callback from /auth into the dedicated form', async () => {
    window.history.replaceState(null, '', '/auth#access_token=synthetic&type=recovery');
    auth.initialize.mockImplementation(async () => { window.history.replaceState(null, '', '/auth'); return { error: null }; });
    await render('/auth', { keepUrl: true });
    expect(container.textContent).toContain('새 비밀번호 설정');
    expect(container.textContent).not.toContain('대시보드 테스트');
  });
  it('recognizes a verified PKCE recovery session without a type parameter', async () => {
    window.history.replaceState(null, '', '/auth/reset-password?code=private-code');
    await render('/auth/reset-password', { keepUrl: true });
    expect(currentAuth.recoveryMode).toBe(true);
    expect(container.textContent).toContain('새 비밀번호 설정');
    expect(window.location.search).not.toContain('private-code');
    expect(auth.getClaims).toHaveBeenCalledWith(session.access_token);
  });
  it('shows expired link guidance even with a previous login and retains it after reload', async () => {
    const path = '/auth/reset-password';
    window.history.replaceState(null, '', path + '#error=access_denied&error_code=otp_expired&error_description=private');
    auth.initialize.mockResolvedValue({ error: { code: 'otp_expired' } });
    await render(path, { keepUrl: true });
    expect(container.querySelector('[role=alert]')?.textContent).toContain('만료');
    expect(container.querySelector('input[type=password]')).toBeNull();
    expect(window.location.href).not.toContain('private');
    expect(window.location.search).toContain('auth_error=invalid_link');
    auth.initialize.mockResolvedValue({ error: null });
    await render(path, { keepUrl: true });
    expect(container.querySelector('input[type=password]')).toBeNull();
    await click('재설정 메일 다시 받기');
    expect(container.querySelector('[role=dialog]')?.textContent).toContain('비밀번호 찾기');
  });
  it('requires a valid session and blocks password submission while signed out', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await render('/auth/reset-password');
    expect(container.querySelector('[role=alert]')?.textContent).toBe('이 링크는 만료되었거나 더 이상 사용할 수 없어요.');
    expect(container.querySelector('input[type=password]')).toBeNull();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
  it('validates matching passwords and explains provider errors', async () => {
    await render('/auth/reset-password');
    await input(0, 'new-password'); await input(1, 'other-password'); await submit();
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(container.textContent).toContain('일치하지');
    await input(1, 'new-password');
    auth.updateUser.mockResolvedValue({ error: { code: 'same_password' } });
    await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('기존 비밀번호');
    expect(container.textContent).toContain('새 비밀번호 설정');
  });
  it('submits once, signs out the recovery session and returns to login after success', async () => {
    let finish!: (value: { error: null }) => void;
    auth.updateUser.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await render('/auth/reset-password');
    await input(0, 'new-password'); await input(1, 'new-password');
    await submit(true);
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain('대시보드 테스트');
    await act(async () => finish({ error: null }));
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(container.textContent).toContain('로그인이 필요합니다');
    expect(currentAuth.user).toBeNull();
    expect(currentAuth.recoveryMode).toBe(false);
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await render('/auth/reset-password');
    expect(container.querySelector('input[type=password]')).toBeNull();
  });
  it('exits loading after initialization throws', async () => {
    auth.initialize.mockRejectedValue(new Error('network'));
    await render('/auth');
    expect(currentAuth.loading).toBe(false);
    expect(container.querySelector('[role=alert]')?.textContent).toContain('다시 시도');
  });
  it('reports a changed password separately from a failed sign-out and permits only logout retry', async () => {
    auth.signOut.mockResolvedValueOnce({ error: { code: 'unexpected_failure' } });
    await render('/auth/reset-password');
    await input(0, 'new-password'); await input(1, 'new-password'); await submit();
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('비밀번호를 변경했어요');
    expect(container.querySelector('input[type=password]')).toBeNull();
    await expect(currentAuth.updatePassword('another-password')).rejects.toMatchObject({ code: 'password_recovery_required' });
    await click('로그아웃 후 로그인');
    expect(container.textContent).toContain('로그인이 필요합니다');
    expect(currentAuth.user).toBeNull();
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });
  it('signs out a previous recovery session when returning from an invalid link to login', async () => {
    window.history.replaceState(null, '', '/auth/reset-password?auth_error=invalid_link');
    await render('/auth/reset-password', { keepUrl: true });
    await click('로그인으로 돌아가기');
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(currentAuth.recoveryMode).toBe(false);
    expect(currentAuth.user).toBeNull();
    expect(container.textContent).toContain('로그인이 필요합니다');
  });
});

describe('login, signup and reset email UI', () => {
  it.each([
    ['privacy', '개인정보처리방침'],
    ['terms', '이용약관'],
  ] as const)('closes the signup dialog on navigation to /%s', async (kind, title) => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    function OpenDialog() {
      const { openLogin } = useAuthGate();
      return h('button', { onClick: () => openLogin('signUp') }, '팝업 열기');
    }

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root!.render(h(AuthProvider, null, h(MemoryRouter, null,
      h(AuthGateProvider, null, h(Routes, null,
        h(Route, { path: '/', element: h(OpenDialog) }),
        h(Route, { path: `/${kind}`, element: h(Legal, { kind }) }),
      ))))));

    await click('팝업 열기');
    const link = container.querySelector<HTMLAnchorElement>(`[role=dialog] a[href="/${kind}"]`);
    expect(link).not.toBeNull();
    await act(async () => link!.click());
    expect(container.querySelector('h1')?.textContent).toBe(title);
    expect(container.querySelector('[role=dialog]')).toBeNull();
  });

  it('establishes the returned Supabase session and closes on a successful login', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ access_token: 'user-access', refresh_token: 'user-refresh' }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    await render('/auth', { modal: true });
    await input(0, 'login@example.test'); await input(1, 'correct-password'); await submit(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(auth.setSession).toHaveBeenCalledWith({ access_token: 'user-access', refresh_token: 'user-refresh' });
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it.each([
    ['student@gmail', 'some-password'],
    ['student@@example.test', 'some-password'],
    ['student@example.test', ''],
  ])('uses the login error for invalid credentials without calling the server (%s)', async (email, password) => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await render('/auth', { modal: true });
    expect(container.querySelector('form')?.noValidate).toBe(true);
    await input(0, email); await input(1, password); await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toBe('이메일 또는 비밀번호가 맞지 않아요. 다시 확인해 주세요.');
    expect(fetch).not.toHaveBeenCalled();
  });
  it('keeps login available for retry after a network failure', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await render('/auth', { modal: true });
    await input(0, 'offline@example.test'); await input(1, 'password'); await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('인터넷 연결');
    expect(container.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(false);
    expect(closed).not.toHaveBeenCalled();
  });
  it('uses a separate reset form and prevents duplicate emails and immediate resend', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    let finish!: (value: { error: null }) => void;
    auth.resetPasswordForEmail.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await render('/auth', { modal: true }); await click('비밀번호를 잊으셨나요?');
    expect(container.querySelector('input[type=password]')).toBeNull();
    expect(container.querySelector('form')?.noValidate).toBe(true);
    await input(0, 'student@@example.test'); await submit();
    expect(container.querySelector('.auth-signup-hint[role=alert]')?.textContent).toBe('올바르지 않은 이메일입니다. 이메일 형식에 맞게 입력해 주세요.');
    expect(container.querySelector('input[type=email]')?.getAttribute('aria-invalid')).toBe('true');
    expect(auth.resetPasswordForEmail).not.toHaveBeenCalled();
    await input(0, 'ui-reset@example.test'); await submit(true);
    expect(auth.resetPasswordForEmail).toHaveBeenCalledTimes(1);
    expect(container.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    await act(async () => finish({ error: null }));
    expect(container.querySelector('[role=status]')?.textContent).toContain('가입한 이메일이라면 재설정 링크를 보냈어요.');
    expect(container.querySelector('button[type=submit]')?.textContent).toContain('초 후');
    expect(container.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    await render('/auth', { modal: true }); await click('비밀번호를 잊으셨나요?'); await input(0, 'ui-reset@example.test');
    expect(container.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
  });
  it('uses inline signup validation and blocks invalid credentials before calling auth', async () => {
    await render('/auth', { modal: true, signup: true });
    expect(container.querySelector('form')?.noValidate).toBe(true);
    await input(0, 'student@invalid!.test'); await input(1, 'ab'); await input(2, 'different'); await submit();
    expect([...container.querySelectorAll('input[aria-invalid="true"]')].map(element => {
      const description = element.getAttribute('aria-describedby')!;
      return document.getElementById(description)?.textContent;
    })).toEqual([
      '올바르지 않은 이메일입니다. 이메일 형식에 맞게 입력해 주세요.',
      '비밀번호를 8자 이상 입력해 주세요.',
      '비밀번호가 일치하지 않아요.',
    ]);
    expect(auth.signUp).not.toHaveBeenCalled();
  });
  it('does not report signup success or request a code when hosted confirmation is still enabled', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    auth.signUp.mockResolvedValue({ data: { session: null }, error: null });
    await render('/auth', { modal: true, signup: true });
    await input(0, 'ui-signup@example.test'); await input(1, 'new-password'); await input(2, 'new-password'); await submit();
    expect(closed).not.toHaveBeenCalled();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('관리자에게 문의');
    expect(container.querySelector('input[autocomplete="one-time-code"]')).toBeNull();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.resend).not.toHaveBeenCalled();
  });
  it('closes after immediate signup when confirmation is disabled', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    auth.signUp.mockResolvedValue({ data: { session }, error: null });
    await render('/auth', { modal: true, signup: true });
    await input(0, 'instant@example.test'); await input(1, 'new-password'); await input(2, 'new-password'); await submit(true);
    expect(auth.signUp).toHaveBeenCalledExactlyOnceWith({ email: 'instant@example.test', password: 'new-password' });
    expect(auth.resend).not.toHaveBeenCalled();
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(container.querySelector('input[autocomplete="one-time-code"]')).toBeNull();
    expect(closed).toHaveBeenCalledTimes(1);
  });
  it('explains a legacy inactive account without reopening email verification', async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ detail: '이메일 인증을 완료해 주세요.', error_code: 'email_not_confirmed' }), { status: 403 })));
    await render('/auth', { modal: true });
    await input(0, 'pending@example.test'); await input(1, 'password'); await submit();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('계정 활성화');
    expect(container.querySelector('input[autocomplete="one-time-code"]')).toBeNull();
    expect(auth.resend).not.toHaveBeenCalled();
    expect(closed).not.toHaveBeenCalled();
  });
});

describe('email verification required for the password change flow', () => {
  it('ignores a late recovery verification result after signing out', async () => {
    let finish!: (value: unknown) => void;
    auth.getClaims.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    await render('/auth/reset-password');
    expect(currentAuth.loading).toBe(true);
    await act(async () => auth.onAuthStateChange.mock.calls[0][0]('SIGNED_OUT', null));
    await act(async () => finish({ data: { claims: recoveryClaims() }, error: null }));
    expect(currentAuth.recoveryMode).toBe(false);
    expect(currentAuth.user).toBeNull();
    expect(currentAuth.loading).toBe(false);
    expect(container.querySelector('input[type=password]')).toBeNull();
  });
  it.each(['/auth/reset-password', '/auth/reset-password#type=recovery'])('rejects a password login even at %s', async path => {
    window.history.replaceState(null, '', path);
    await render('/auth/reset-password', { keepUrl: true });
    expect(currentAuth.recoveryMode).toBe(false);
    expect(container.querySelector('input[type=password]')).toBeNull();
    await expect(currentAuth.updatePassword('new-password')).rejects.toMatchObject({ code: 'password_recovery_required' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('does not accept a claimed recovery event with a password-login token', async () => {
    auth.onAuthStateChange.mockImplementation(callback => {
      callback('PASSWORD_RECOVERY', session);
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    await render('/auth/reset-password');
    expect(currentAuth.recoveryMode).toBe(false);
    expect(container.querySelector('input[type=password]')).toBeNull();
  });

  it('blocks updates when token verification fails', async () => {
    auth.getClaims.mockResolvedValue({ data: null, error: { code: 'bad_jwt' } });
    await render('/auth/reset-password');
    expect(currentAuth.loading).toBe(false);
    expect(container.querySelector('input[type=password]')).toBeNull();
    await expect(currentAuth.updatePassword('new-password')).rejects.toMatchObject({ code: 'password_recovery_required' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('rechecks recovery verification and rejects expiry between opening and submitting', async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: recoveryClaims() }, error: null });
    await render('/auth/reset-password');
    await input(0, 'new-password'); await input(1, 'new-password');
    auth.getClaims.mockResolvedValue({ data: null, error: { code: 'bad_jwt' } });
    await submit();
    expect(auth.updateUser).not.toHaveBeenCalled();
    expect(container.querySelector('[role=alert]')?.textContent).toContain('이메일 인증');
  });

  it('rejects a revoked recovery session before updating the password', async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: recoveryClaims() }, error: null });
    await render('/auth/reset-password');
    auth.getUser.mockResolvedValue({ data: { user: null }, error: { code: 'session_not_found' } });
    await expect(currentAuth.updatePassword('new-password')).rejects.toMatchObject({ code: 'session_not_found' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });

  it('rejects switching to a different recovery session before submission', async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: recoveryClaims() }, error: null });
    await render('/auth/reset-password');
    auth.getClaims.mockResolvedValue({ data: { claims: { ...recoveryClaims(), session_id: 'another-session' } }, error: null });
    await expect(currentAuth.updatePassword('new-password')).rejects.toMatchObject({ code: 'password_recovery_required' });
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
});
