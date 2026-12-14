import './ResumeDismissButton.css';

export default function ResumeDismissButton({ title, onDismiss }: { title: string; onDismiss: () => void }) {
  return <button type="button" className="resume-dismiss-button" aria-label={`${title} 이어서 학습하기에서 삭제`}
    title="이어서 학습하기에서 삭제" onClick={onDismiss}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
      <path d="m6 6 12 12M18 6 6 18" />
    </svg>
  </button>;
}
