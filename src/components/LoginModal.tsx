import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { useAuth } from "../AuthContext";
import { authErrorMessage, INVALID_LOGIN_CREDENTIALS_MESSAGE, isValidAuthEmail } from "../services/authFlow";
import { emailWaitSeconds } from "../services/authEmails";
import closeIcon from "../assets/mini/login-close.svg";
import LegalLinks from "./LegalLinks";
import PasswordControl, { type PasswordControlProps } from "./PasswordControl";
import "./LoginModal.css";

export type AuthMode = "signIn" | "signUp";
type View = 'credentials' | 'reset';
type LoginModalProps = {
  onClose: () => void;
  onAuthenticated?: () => void;
  initialMode?: AuthMode;
  initialView?: 'credentials' | 'reset';
  subtitle?: string;
  // 메뉴바 팝오버(/mini)용: 배경을 덮지 않고 팝오버 카드 자리(창 위쪽)에 작게 뜬다.
  compact?: boolean;
};

function SignupPasswordField({ hint, valid, error, compact, ...control }: Omit<PasswordControlProps, 'autoComplete' | 'invalid' | 'describedBy'> & {
  hint: string;
  valid: boolean;
  error: string;
  compact: boolean;
}) {
  const hintId = control.id + '-hint';
  return (
    <div className={compact ? 'mini-login-field' : undefined}>
      <PasswordControl {...control} autoComplete="new-password" invalid={!!error} describedBy={hintId} />
      <p id={hintId} className="auth-signup-hint" data-valid={valid} role={error ? 'alert' : undefined}>
        {!error && valid && <svg aria-hidden="true" width={12} height={12} viewBox="0 0 12 12" fill="none"><path d="M1.25 5.5L4.75 9L10.75 3" stroke="currentColor" strokeWidth={1.5} /></svg>}
        {error || hint}
      </p>
    </div>
  );
}

export default function LoginModal({ onClose, onAuthenticated = onClose, initialMode = "signIn", initialView = 'credentials', subtitle, compact = false }: LoginModalProps) {
  const { signIn, signUp, resetPassword } = useAuth();
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [view, setView] = useState<View>(initialView);
  const [email, setEmail] = useState("");
  const [emailTypeMismatch, setEmailTypeMismatch] = useState(false);
  const [password, setPassword] = useState("");
  const [passwordConfirmation, setPasswordConfirmation] = useState("");
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const pending = useRef(false);
  const [now, setNow] = useState(Date.now);
  const id = useId();
  const signingUp = view === 'credentials' && mode === 'signUp';
  const webSignIn = !compact && view === 'credentials' && mode === 'signIn';
  const resetting = view === 'reset';
  const webReset = resetting && !compact;
  const emailValid = isValidAuthEmail(email) && !emailTypeMismatch;
  const passwordValid = password.length >= 8;
  const passwordsMatch = passwordConfirmation.length > 0 && password === passwordConfirmation;
  const signupValid = emailValid && passwordValid && passwordsMatch;
  const emailError = attempted && !emailValid && '올바르지 않은 이메일입니다. 이메일 형식에 맞게 입력해 주세요.';
  const wait = emailWaitSeconds('reset', email, now);

  useEffect(() => {
    if (view === 'credentials') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [view]);

  function changeView(next: View) {
    setView(next); setError(''); setMessage(''); setPassword(''); setNow(Date.now());
    setPasswordConfirmation(''); setAttempted(false);
  }

  function changeEmail(event: ChangeEvent<HTMLInputElement>) {
    setEmail(event.target.value);
    setEmailTypeMismatch(event.target.validity.typeMismatch);
    setMessage('');
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current) return;
    if (webReset) { setAttempted(true); setError(''); if (!emailValid) return; }
    if (signingUp) {
      setAttempted(true);
      setError('');
      if (!signupValid) return;
    }
    if (webSignIn && (!emailValid || !password)) {
      setError(INVALID_LOGIN_CREDENTIALS_MESSAGE);
      return;
    }
    const trimmedEmail = email.trim();
    if (!isValidAuthEmail(trimmedEmail) || (webReset && emailTypeMismatch)) {
      setError("이메일 주소를 다시 확인해 주세요."); return;
    }
    if (view === 'reset' && emailWaitSeconds('reset', email) > 0) return;
    pending.current = true;
    setError(''); setMessage(''); setSubmitting(true);
    try {
      if (view === 'reset') {
        await resetPassword(trimmedEmail);
        setMessage('재설정 메일을 요청했습니다. 가입한 이메일이라면 메일함과 스팸함을 확인해 주세요.');
      } else if (mode === 'signIn') {
        await signIn(trimmedEmail, password);
        onAuthenticated();
      } else {
        await signUp(trimmedEmail, password);
        onAuthenticated();
      }
    } catch (err) {
      const fallback = view === 'reset' ? '재설정 메일을 보내지 못했어요. 잠시 후 다시 시도해 주세요.'
        : mode === 'signUp' ? '회원가입을 완료하지 못했어요. 잠시 후 다시 시도해 주세요.'
        : '로그인하지 못했어요. 잠시 후 다시 시도해 주세요.';
      setError(authErrorMessage(err, fallback));
    } finally {
      pending.current = false; setSubmitting(false); setNow(Date.now());
    }
  };

  const title = view === 'reset' ? '비밀번호 찾기' : mode === 'signIn' ? '로그인' : '회원가입';
  const buttonLabel = view === 'reset' ? '재설정 메일 보내기' : title;
  const compactCredentials = compact && view === 'credentials';
  const submitDisabled = submitting || (view === 'reset' && wait > 0);

  return (
    <div className={compact ? 'mini-stage' : 'auth-overlay'}
      style={compact ? undefined : { position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center',
        boxSizing: 'border-box', background: 'rgba(15,23,42,0.2)', backdropFilter: 'blur(6px)' }}>
      <form onSubmit={handleSubmit} noValidate={signingUp || webSignIn || webReset} role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        aria-describedby={webSignIn && subtitle ? `${id}-description` : undefined}
        className={[compact ? 'mini-login-card' : 'auth-dialog', signingUp ? 'auth-signup' : '', webReset ? 'auth-recovery' : ''].filter(Boolean).join(' ')}
        onKeyDown={compact ? (event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          if (!pending.current) onClose();
        } : undefined}>
        <div className={compact ? 'mini-login-heading' : 'auth-dialog-heading'}>
          <div>
            <h2 id={`${id}-title`}>{title}</h2>
            {webReset ? (
              <p className="auth-recovery-description" role={message ? 'status' : undefined}>
                {message ? <>가입한 이메일이라면 재설정 링크를 보냈어요.<br />메일이 안 보이면 스팸함을 확인해 주세요.</>
                  : '가입한 이메일로 비밀번호 재설정 링크를 보내드려요.'}
                <br />메일의 링크는 요청한 이 브라우저에서 열어 주세요.
              </p>
            ) : webSignIn ? (subtitle && <p id={`${id}-description`} className="sr-only">{subtitle}</p>)
              : !signingUp && <p>{resetting ? '가입한 이메일로 재설정 링크를 받아 주세요' : subtitle ?? '계정에 로그인해 주세요'}</p>}
          </div>
          <button type="button" onClick={onClose} disabled={submitting} aria-label="닫기"
            className={compact ? 'mini-login-close' : 'auth-dialog-close'}>
            {compact ? <img src={closeIcon} alt="" /> : '✕'}
          </button>
        </div>
        {signingUp && <div className="auth-credential-fields">
          <div className={compact ? 'mini-login-field' : undefined}>
            <input id={`${id}-email`} className="auth-credential-input" type="email" aria-label="이메일"
              aria-invalid={!!emailError} aria-describedby={emailError ? `${id}-email-error` : undefined}
              placeholder="이메일" autoComplete="email" autoFocus={compact} required disabled={submitting}
              value={email} onChange={changeEmail} />
            {emailError && <p id={`${id}-email-error`} className="auth-signup-hint" role="alert">{emailError}</p>}
          </div>
          <SignupPasswordField id={`${id}-password`} label="비밀번호" value={password} onChange={setPassword}
            hint="8자 이상" valid={passwordValid} compact={compact} disabled={submitting}
            error={attempted && !passwordValid ? '비밀번호를 8자 이상 입력해 주세요.' : ''} />
          <SignupPasswordField id={`${id}-password-confirmation`} label="비밀번호 확인" value={passwordConfirmation}
            onChange={setPasswordConfirmation} hint="비밀번호 일치" valid={passwordsMatch && passwordValid}
            compact={compact} disabled={submitting}
            error={attempted && !passwordsMatch ? '비밀번호가 일치하지 않아요.' : ''} />
        </div>}
        {webSignIn && <div className="auth-credential-fields">
          <input id={`${id}-email`} className="auth-credential-input" type="email" aria-label="이메일"
            placeholder="이메일" autoComplete="email" required disabled={submitting} value={email} onChange={changeEmail} />
          <PasswordControl id={`${id}-password`} label="비밀번호" value={password} onChange={setPassword}
            autoComplete="current-password" disabled={submitting} />
          <button type="button" className="auth-login-reset" disabled={submitting} onClick={() => changeView('reset')}>
            비밀번호를 잊으셨나요?
          </button>
        </div>}
        {webReset && <div>
          <input id={`${id}-email`} className="auth-credential-input" type="email" aria-label="이메일"
            placeholder="이메일" autoComplete="email" required disabled={submitting} value={email} onChange={changeEmail}
            aria-invalid={!!emailError} aria-describedby={emailError ? `${id}-email-error` : undefined} />
          {emailError && <p id={`${id}-email-error`} className="auth-signup-hint" role="alert">{emailError}</p>}
        </div>}
        {compact && !signingUp && <div className="mini-login-field">
          <label htmlFor={`${id}-email`}>이메일</label>
          <input id={`${id}-email`} type="email" value={email} disabled={submitting} required autoComplete="email" autoFocus={compact}
            onChange={changeEmail} placeholder="이메일을 입력해 주세요" />
        </div>}
        {compactCredentials && !signingUp && <div className="mini-login-field">
          <label htmlFor={`${id}-password`}>비밀번호</label>
          <input id={`${id}-password`} type="password" value={password} disabled={submitting} required
            onChange={event => setPassword(event.target.value)}
            placeholder="비밀번호를 입력해 주세요" autoComplete="current-password" minLength={1} />
        </div>}
        {compactCredentials && <button type="button" className="mini-login-reset" disabled={submitting} onClick={() => changeView('reset')}>비밀번호를 잊으셨나요?</button>}
        {compact && resetting && <p role={message ? 'status' : undefined} style={{ fontSize: 13, lineHeight: 1.7, color: 'var(--color-text-secondary)' }}>{message} 메일의 링크는 요청한 이 브라우저에서 열어 주세요.</p>}
        {error && <p role="alert" className="auth-form-error">{error}</p>}
        <button type="submit" disabled={submitDisabled}
          className={compact ? 'mini-login-submit' : 'auth-dialog-submit'}
          data-cooldown={webReset && wait > 0}
          data-incomplete={signingUp && !signupValid}>
          {submitting ? '처리 중...' : view === 'reset' && wait > 0 ? `${wait}초 후 재전송 가능` : buttonLabel}
        </button>
        <div className={compact ? 'mini-login-footer' : 'auth-dialog-footer'}>
          {view === 'credentials' ? <>
            <span>{signingUp ? '이미 계정이 있나요?' : webSignIn && error ? '계정이 없나요?' : '처음이신가요?'}</span>
            <button type="button" disabled={submitting} onClick={() => { setMode(mode === 'signIn' ? 'signUp' : 'signIn'); changeView('credentials'); }}>
              {mode === 'signIn' ? '회원가입' : '로그인'}
            </button>
          </> : (
            <button type="button" className={webReset ? 'auth-recovery-link' : undefined} disabled={submitting} onClick={() => { setMode('signIn'); changeView('credentials'); }}>로그인으로 돌아가기</button>
          )}
        </div>
        {!compact && signingUp && <LegalLinks signup onNavigate={onClose} />}
      </form>
    </div>
  );
}
