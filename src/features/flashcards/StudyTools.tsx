import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../AuthContext';
import { pageRoutes } from '../../common';
import { countDueFlashcards } from '../../services/flashcards';

export default function StudyTools() {
  const { user } = useAuth();
  const [due, setDue] = useState<number | null>(null);
  useEffect(() => {
    let active = true;
    if (!user) return;
    countDueFlashcards().then(count => { if (active) setDue(count); }).catch(() => { if (active) setDue(null); });
    return () => { active = false; };
  }, [user]);
  const tools = [
    { to: pageRoutes['학습 세션'], name: '설명 학습', subtitle: '직접 설명하고 피드백 받기' },
    { to: pageRoutes['암기 카드'], name: '암기 카드', subtitle: due === null ? '질문 카드로 짧게 복습하기' : due ? `지금 복습할 카드 ${due}개` : '새 카드를 만들어 복습하기' },
    { to: pageRoutes['학습 코스'], name: '학습 코스', subtitle: '여러 자료를 단원별로 학습하기' },
  ];
  return <nav className="study-tools" aria-labelledby="study-tools-heading">
    <h2 id="study-tools-heading" className="dashboard-section-title">학습 도구</h2>
    <div className="study-tools-grid">
      {tools.map(tool => <Link key={tool.to} to={tool.to} className="tongkk-hover-lift">
        <strong>{tool.name}</strong>
        <span>{tool.subtitle}</span>
        <span aria-hidden="true">→</span>
      </Link>)}
    </div>
  </nav>;
}
