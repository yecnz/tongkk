import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { LearningApiError, learningRequest, readLocalDraft, removeLocalDraft, writeLocalDraft, type LearningSession } from '../../services/learningSessions';

type Props = { session: LearningSession; userId: string; busy: boolean; disabled: boolean;
  onSave: (view: LearningSession) => void; onSubmit: (text: string) => Promise<unknown>;
  flushRef: RefObject<(() => Promise<void>) | null>; help?: ReactNode };

export default function RecallInput({ session, userId, busy, disabled, onSave, onSubmit, flushRef, help }: Props) {
  const item = session.current!;
  const initial = useRef(readLocalDraft(userId, session.id, item.id));
  const [text, setText] = useState(initial.current?.text ?? item.draft);
  const [conflict, setConflict] = useState(Boolean(initial.current && initial.current.text !== item.draft && initial.current.revision !== item.revision));
  const conflictRef = useRef(conflict);
  const conflictBase = useRef(initial.current?.revision ?? item.revision);
  const [conflictReady, setConflictReady] = useState(true);
  const [conflictError, setConflictError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [composing, setComposing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const latest = useRef(text);
  const revision = useRef(item.revision);
  const serverText = useRef(item.draft);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  useEffect(() => {
    // An external edit must not silently overwrite local work or be overwritten by it.
    if (item.revision > revision.current) {
      if (latest.current !== serverText.current && latest.current !== item.draft) {
        if (!conflictRef.current) conflictBase.current = revision.current;
        conflictRef.current = true; setConflict(true);
      }
      else { latest.current = item.draft; setText(item.draft); }
      revision.current = item.revision;
      serverText.current = item.draft;
    }
  }, [item.revision, item.draft]);

  const refreshConflict = useCallback(async () => {
    setConflictReady(false); setConflictError('');
    try {
      const value = await learningRequest<LearningSession>(`/${session.id}`);
      if (!alive.current) return;
      if (value.current?.id !== item.id || value.current.phase !== 'recall_answering') {
        setConflictError('다른 화면에서 이 답변 단계를 마쳤어요. 현재 초안을 복사해 보관한 뒤 학습을 다시 열어 주세요.');
        return;
      }
      revision.current = value.current.revision;
      serverText.current = value.current.draft;
      onSave(value); setConflictReady(true); setSaveError('');
    } catch (e) {
      if (alive.current) setConflictError(e instanceof Error ? e.message : '최신 답변을 불러오지 못했어요.');
    }
  }, [session.id, item.id, onSave]);

  const save = useCallback(() => {
    queue.current = queue.current.catch(() => undefined).then(async () => {
        if (!alive.current) return;
        if (conflictRef.current) throw new Error('서버 답변과 현재 초안 중 사용할 내용을 선택해 주세요.');
        if (latest.current === serverText.current) return;
        const submitted = latest.current;
        setSaving(true);
        try {
          const value = await learningRequest<LearningSession>(`/${session.id}/draft`, 'PATCH', {
            item_id: item.id, expected_item_revision: revision.current, text: submitted,
          });
          revision.current = value.current!.revision;
          serverText.current = submitted;
          if (alive.current) {
            writeLocalDraft(userId, session.id, item.id, { text: latest.current, revision: revision.current });
            onSave(value); setSaveError('');
          }
        } catch (e) {
          if (alive.current) setSaveError(e instanceof Error ? e.message : '서버 저장에 실패했습니다.');
          if (alive.current && e instanceof LearningApiError && e.status === 409) {
            conflictBase.current = revision.current;
            conflictRef.current = true; setConflict(true);
            await refreshConflict();
          }
          throw e;
        } finally { if (alive.current) setSaving(false); }
    });
    return queue.current;
  }, [session.id, item.id, userId, onSave, refreshConflict]);

  useEffect(() => {
    flushRef.current = async () => {
      if (conflictRef.current || composing) throw new Error('답변 충돌 또는 입력을 먼저 마무리해 주세요.');
      await save();
    };
    return () => { flushRef.current = null; };
  }, [flushRef, save, conflict, composing]);

  useEffect(() => {
    if (composing || conflict || disabled || busy || submitting || text === serverText.current) return;
    const timer = window.setTimeout(() => { void save().catch(() => undefined); }, 800);
    return () => window.clearTimeout(timer);
  }, [text, composing, conflict, disabled, busy, submitting, save]);

  function edit(value: string) {
    latest.current = value;
    setText(value);
    if (!writeLocalDraft(userId, session.id, item.id, { text: value, revision: conflictRef.current ? conflictBase.current : revision.current })) {
      setSaveError('이 기기에 임시 저장할 수 없습니다. 화면을 떠나기 전에 서버 저장을 확인해 주세요.');
    }
  }

  async function submit() {
    if (submitLock.current || busy || disabled || composing || conflict || !latest.current.trim()) return;
    submitLock.current = true;
    setSubmitting(true);
    try {
      await queue.current.catch(() => undefined);
      if (!alive.current || conflictRef.current) return;
      await onSubmit(latest.current);
      removeLocalDraft(userId, session.id, item.id);
    } catch { /* Parent shows the request error; keep the local draft. */ }
    finally { submitLock.current = false; if (alive.current) setSubmitting(false); }
  }

  return <>
    {conflict && <div className="learning-notice" role="alert">
      <strong>이 기기의 초안과 서버 답변이 다릅니다.</strong>
      <p>작성한 초안은 아래 입력창에 그대로 남아 있어요.</p>
      {conflictReady ? <><p>서버 답변: {item.draft || '(비어 있음)'}</p><div className="learning-row">
        <button type="button" disabled={busy || disabled || saving} onClick={() => { conflictRef.current = false; edit(item.draft); setConflict(false); setSaveError(''); }}>서버 답변 사용</button>
        <button type="button" disabled={busy || disabled || saving} onClick={() => { conflictRef.current = false; edit(latest.current); setConflict(false); setSaveError(''); }}>현재 초안 사용</button>
      </div></> : conflictError ? <p>{conflictError} <button type="button" disabled={busy || disabled || saving} onClick={() => { void refreshConflict(); }}>최신 답변 다시 확인</button></p>
        : <p role="status">최신 서버 답변을 확인하는 중…</p>}
    </div>}
    <label className="learning-answer-label" htmlFor="recall-answer">내 설명</label>
    <p id="recall-instruction" className="learning-caption">기억나는 핵심 내용을 나만의 표현으로 설명해 주세요. 필요하면 아래에서 힌트를 볼 수 있어요.</p>
    <textarea id="recall-answer" value={text} maxLength={4000} disabled={busy || disabled || submitting} aria-describedby="recall-instruction recall-save-status"
      onChange={event => edit(event.target.value)} onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)} />
    <p id="recall-save-status" className="learning-caption learning-save-status" aria-live="polite">
      {text.length.toLocaleString()} / 4,000자 · {saveError || (saving ? '저장 중…' : text === item.draft ? '저장됨' : '임시 저장됨')}
    </p>
    {help && <fieldset className="learning-recall-help" aria-label="작성 중 도움말" disabled={busy || disabled || submitting}>{help}</fieldset>}
    <div className="learning-actions learning-recall-submit"><button type="button" className="primary" disabled={busy || disabled || submitting || composing || conflict || !text.trim()} onClick={() => { void submit(); }}>설명 제출</button>
      <span className="learning-caption">제출한 설명을 피드백과 비교해요.</span></div>
  </>;
}
