import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../AuthContext';
import { emailWaitSeconds } from '../services/authEmails';
import { authErrorMessage } from '../services/authFlow';
import './LoginModal.css';

export default function ChangePasswordModal({ onClose }: { onClose: () => void }) {
  const { user, resetPassword } = useAuth();
  const email = user?.email?.trim() ?? '';
  const [sent, setSent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [now, setNow] = useState(Date.now);
  const pending = useRef(false);
  const form = useRef<HTMLFormElement>(null);
  const id = useId();
  const wait = emailWaitSeconds('reset', email, now);

  useEffect(() => {
    const previousFocus = document.activeElement;
    form.current?.querySelector('button')?.focus();
    return () => { if (previousFocus instanceof HTMLElement) previousFocus.focus(); };
  }, []);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (pending.current || !email || emailWaitSeconds('reset', email) > 0) return;
    setError('');
    pending.current = true;
    setSubmitting(true);
    try {
      await resetPassword(email);
      setSent(true);
    } catch (err) {
      setSent(false);
      setError(authErrorMessage(err, '인증 메일을 요청하지 못했어요. 잠시 후 다시 시도해 주세요.'));
    } finally {
      pending.current = false;
      setSubmitting(false);
      setNow(Date.now());
    }
  };

  return (
    <div className="auth-overlay" style={{ position: 'fixed', inset: 0, zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center',
      boxSizing: 'border-box', padding: 16, background: 'rgba(15,23,42,0.2)', backdropFilter: 'blur(6px)' }}>
      <form ref={form} className="auth-dialog auth-recovery" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`} noValidate onSubmit={handleSubmit}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            if (!pending.current) onClose();
          }
          if (event.key === 'Tab') {
            const controls = [...event.currentTarget.querySelectorAll<HTMLElement>('input:not(:disabled), button:not(:disabled)')];
            if (!controls.length) { event.preventDefault(); return; }
            const first = controls[0];
            const last = controls[controls.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
          }
        }}>
        <div className="auth-dialog-heading">
          <div>
            <h2 id={`${id}-title`}>비밀번호 변경</h2>
            <p id={`${id}-description`} className="auth-recovery-description">메일의 인증 링크를 연 뒤 새 비밀번호를 설정할 수 있어요. 링크는 메일을 요청한 이 브라우저에서 열어 주세요.</p>
          </div>
          <button type="button" className="auth-dialog-close" aria-label="닫기" disabled={submitting} onClick={onClose}>✕</button>
        </div>
        {email ? <p className="auth-recovery-description" style={{ overflowWrap: 'anywhere' }}>인증받을 이메일: <strong>{email}</strong></p>
          : <p role="alert" className="auth-form-error">계정의 이메일을 확인할 수 없어요. 다시 로그인해 주세요.</p>}
        {sent && <p role="status" className="auth-recovery-description">
          비밀번호 변경 메일을 요청했어요. 메일이 도착하면 링크를 열어 인증해 주세요. 스팸함도 확인해 주세요.
        </p>}
        {error && <p role="alert" className="auth-form-error">{error}</p>}
        <button type="submit" className="auth-dialog-submit" disabled={submitting || !email || wait > 0} data-cooldown={wait > 0}>
          {submitting ? '요청 중...' : wait > 0 ? `${wait}초 후 재전송 가능` : sent ? '인증 메일 다시 요청' : '인증 메일 요청'}
        </button>
        <button type="button" className="auth-recovery-link" disabled={submitting} onClick={onClose}>닫기</button>
      </form>
    </div>
  );
}
