import { StartRevision } from '../review/ExplanationRevision';
import { reviewRequest } from '../../services/reviews';
import { useEffect, useRef, useState } from 'react';
import { Card } from '../../common';
import { learningRequest, type LearningHistoryItem, type SessionSummary } from '../../services/learningSessions';
import LearningFeedback from './LearningFeedback';
import Markdown from './LearningMarkdown';
import LearningLink from './LearningLink';

type HistoryData = { items?: LearningHistoryItem[]; sessions?: SessionSummary[]; next_cursor?: { updated_at: string; id: string } | null };
export default function LearningHistory({ sessionId }: { sessionId?: string }) {
  const [data, setData] = useState<HistoryData | null>(null);
  const [cards, setCards] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const loading = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function load(older = false) {
    if (loading.current) return;
    loading.current = true;
    setBusy(true); setError('');
    const cursor = older ? data?.next_cursor : null;
    const query = cursor ? `?${new URLSearchParams({ before_updated_at: cursor.updated_at, before_id: cursor.id })}` : '';
    try {
      const value = await learningRequest<HistoryData>(sessionId ? `/${sessionId}/history` : `/history${query}`);
      if (mounted.current) setData(previous => older ? { ...value, sessions: [...(previous?.sessions || []),
        ...(value.sessions || []).filter(record => !previous?.sessions?.some(item => item.id === record.id))] } : value);
    } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : '기록을 불러오지 못했어요.'); }
    finally { loading.current = false; if (mounted.current) setBusy(false); }
  }
  return <Card className="learning-card" style={{ marginTop: 24 }}>
    <h2>{sessionId ? '내 학습 기록' : '완료한 학습'}</h2>
    {!data && <button type="button" disabled={busy} onClick={() => { void load(); }}>{busy ? '불러오는 중…' : sessionId ? '내 답변·피드백 보기' : '완료한 학습 보기'}</button>}
    {error && <p role="alert">{error}</p>}
    {data?.sessions && <ul className="learning-resume-list">{data.sessions.map(record => <li key={record.id}>
      <LearningLink to={`/learn/${record.id}`}><span className="learning-resume-material"><strong>{record.material_name}</strong>
        <small>{record.status === 'completed' ? '완료' : '취소'} · {new Date(record.updated_at).toLocaleDateString('ko-KR')}</small></span><span className="learning-resume-action">기록 보기 →</span></LearningLink>
    </li>)}{!data.sessions.length && <li>완료한 학습이 없습니다.</li>}</ul>}
    {data?.next_cursor && <button type="button" disabled={busy} onClick={() => { void load(true); }}>{busy ? '이전 기록을 불러오는 중…' : '이전 학습 기록 더 보기'}</button>}
    {data?.items?.map(item => <details className="learning-result-row" key={item.id}><summary>{item.title}{item.skipped ? ' · 건너뜀' : ''}</summary>
      {item.question && <Markdown text={item.question} />}
      {item.answer ? <><h3>내 설명</h3><Markdown text={item.answer} /></> : <p>제출한 설명이 없습니다.</p>}
      {item.feedback && <LearningFeedback feedback={item.feedback} />}
      {sessionId && item.answer && <StartRevision sessionId={sessionId} itemId={item.id} />}
      {item.check && <><h3>확인 문제</h3><Markdown text={item.check.question} />
        {item.check_result && <><p>내 선택: {item.check.options[item.check_result.selected]}</p><p>정답: {item.check.options[item.check_result.answer_index]}</p><Markdown text={item.check_result.explanation} /></>}</>}
      {Object.entries(item.help).filter(([, text]) => text).map(([kind, text]) => <details key={kind}><summary>{({ source: '원문', hint1: '첫 힌트', hint2: '추가 힌트', reference: '모범 설명' } as Record<string, string>)[kind] || '사용한 도움'}</summary><Markdown text={text!} /></details>)}
      {sessionId && (cards[item.id] ? <LearningLink to={`/learn/review/${cards[item.id]}`} className="learning-button">복습 시작 →</LearningLink>
        : <button type="button" disabled={busy} onClick={() => {
          setBusy(true); setError('');
          void reviewRequest<{ id: string }>('', 'POST', { session_id: sessionId, item_id: item.id })
            .then(card => setCards(previous => ({ ...previous, [item.id]: card.id })))
            .catch(e => setError(e instanceof Error ? e.message : '복습을 추가하지 못했어요.')).finally(() => setBusy(false));
        }}>복습에 추가</button>)}
    </details>)}
  </Card>;
}
