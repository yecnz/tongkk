import type { LearningSession } from '../../services/learningSessions';
import Markdown from './LearningMarkdown';

type Props = { item: NonNullable<LearningSession['current']>; blocked: boolean; selfCheck: boolean; canRequest: boolean;
  onHelp: (type: string) => void; onSelfCheck: (value: string) => void };
export default function LearningHelp({ item, blocked, selfCheck, canRequest, onHelp, onSelfCheck }: Props) {
  const steps = [
    { type: 'hint1', title: '첫 힌트', number: 1 },
    { type: 'hint2', title: '추가 힌트', number: 2 },
    { type: 'reference', title: '모범 설명', number: 3 },
  ];
  const revealed = steps.filter(step => item.help[step.type]);
  const next = !item.help.hint1 ? { type: 'hint1', label: '첫 힌트' }
    : !item.help.hint2 ? { type: 'hint2', label: '다음 힌트' }
      : !item.help.reference ? { type: 'reference', label: '모범 설명' } : null;
  const compare = selfCheck || ['recall_feedback', 'repair'].includes(item.phase);
  return <section className="learning-help-inline" aria-label="도움 받기">
    <div className="learning-section-heading"><h3>힌트·모범 설명</h3><span className="learning-caption">필요할 때</span></div>
    <p className="learning-caption learning-help-intro">{item.phase.startsWith('check')
      ? '직접 설명할 때의 도움말이에요. 확인 문제의 정답은 답안 제출 후 볼 수 있어요.'
      : compare ? '내 설명과 비교하며 빠진 내용을 확인해 보세요.' : '막히는 부분이 있다면 힌트부터 차근차근 확인해 보세요.'}</p>
    <div className="learning-help-content" aria-live="polite">
      {revealed.length > 0 && <ol className="learning-help-steps">{revealed.map(step => <li key={step.type}>
        <span className="learning-help-number" aria-hidden="true">{step.number}</span><section><h3>{step.title}</h3><Markdown text={item.help[step.type]!} /></section>
      </li>)}</ol>}
      {canRequest && <div className="learning-help-buttons">
        {next && !(compare && next.type === 'reference') && <button type="button" disabled={blocked} onClick={() => onHelp(next.type)}>{next.label}</button>}
        {compare && !item.help.reference && <button type="button" disabled={blocked} onClick={() => onHelp('reference')}>모범 설명과 비교하기</button>}
      </div>}
      {(item.help.source || canRequest) && <section className="learning-source" aria-label="원문 근거"><h3>원문 근거</h3>
        {item.help.source ? <Markdown text={item.help.source} /> : <button type="button" className="learning-button learning-source-button" disabled={blocked} onClick={() => onHelp('source')}>관련 원문 보기</button>}
      </section>}
      {selfCheck && item.help.reference && <fieldset className="learning-self-check" disabled={blocked}><legend>직접 점검하기</legend>
        {[['understood', '설명을 이해했어요'], ['needs_review', '추가 확인이 필요해요'], ['unknown', '아직 모르겠어요']].map(([value, label]) =>
          <button type="button" key={value} onClick={() => onSelfCheck(value)}>{label}</button>)}
      </fieldset>}
    </div>
    {canRequest && <p className="learning-caption learning-help-policy">도움 사용 여부가 학습 기록에 남아요.</p>}
  </section>;
}
