import { useId, type MouseEventHandler, type ReactNode } from "react";
import ModalDialog from "./ModalDialog";

type DeleteConfirmProps = {
  title: string;
  children: ReactNode;
  busy?: boolean;
  error?: string;
  onCancel: () => void;
  onConfirm: () => void;
};

export function DeleteConfirmDialog({ title, children, busy, error, onCancel, onConfirm }: DeleteConfirmProps) {
  const titleId = useId();
  return (
    <ModalDialog labelledBy={titleId} onClose={() => { if (!busy) onCancel(); }} width={420}>
      <div className="workflow-surface workflow-panel workflow-stack delete-confirm">
        <h2 id={titleId}>{title}</h2>
        <p>{children}</p>
        {error && <p role="alert">{error}</p>}
        <div className="workflow-actions">
          <button type="button" onClick={onCancel} disabled={busy}>취소</button>
          <button type="button" className="delete-confirm-action" onClick={onConfirm} disabled={busy}>
            {busy ? "삭제 중…" : "삭제"}
          </button>
        </div>
      </div>
    </ModalDialog>
  );
}

export function DeleteButton({ label, onClick, className = "" }: {
  label: string;
  onClick: MouseEventHandler<HTMLButtonElement>;
  className?: string;
}) {
  return (
    <button type="button" className={`delete-button ${className}`} aria-label={label} title="삭제" onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
      </svg>
    </button>
  );
}
