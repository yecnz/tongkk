import { useState, type CSSProperties } from "react";
import { PINK, Card } from "../../common";
import { PageRangeField } from "../../components/PageRangeField";
import { hasPageMarkers, pageRangeError } from "../../utils/pageMarkers";
import type { SummaryTemplate } from "../../services/gpt";
import { summaryTypeIcon } from "./utils";

type TemplateSelectViewProps = { onSelect: (template: SummaryTemplate, opts?: { pageRange?: string; focusPrompt?: string }) => void; onBack: () => void; pageHint?: string; markdown: string };

type SummaryRangeSettingsProps = {
  pageRange: string;
  onRange: (value: string) => void;
  focusPrompt: string;
  onFocus: (value: string) => void;
  pageHint?: string;
  error: string;
  disabledHint?: string;
};

export function SummaryRangeSettings({ pageRange, onRange, focusPrompt, onFocus, pageHint, error, disabledHint }: SummaryRangeSettingsProps) {
  return <div className="workflow-surface workflow-stack">
    <PageRangeField value={disabledHint ? "" : pageRange} onChange={onRange} disabled={Boolean(disabledHint)} error={error}
      hint={disabledHint || (pageHint ? `${pageHint} · 비워 두면 전체 범위를 사용해요.` : undefined)} />
    <label className="workflow-field">
      집중할 내용 (선택)
      <textarea value={focusPrompt} onChange={event => onFocus(event.target.value)}
        placeholder="예: 시험에 나올 핵심 정의와 공식 위주로 정리해줘" rows={3} style={{ resize: "vertical" }} />
    </label>
  </div>;
}

export const TemplateSelectView = ({ onSelect, onBack, pageHint, markdown }: TemplateSelectViewProps) => {
  const [pageRange, setPageRange] = useState("");
  const [focusPrompt, setFocusPrompt] = useState("");
  const hasPages = hasPageMarkers(markdown);
  const error = hasPages ? pageRangeError(pageRange, markdown) : "";
  // 아이콘 색은 브랜드 핑크 하나로 통일한다(색을 여러 개 쓰면 통일감이 없어 촌스러워진다).
  // 카드 구분은 색이 아니라 아이콘 모양이 담당. accent는 아이콘·호버 색(--accent)으로 쓴다.
  const templates: Array<{ key: SummaryTemplate; name: string; desc: string; accent: string }> = [
    { key: "GENERAL", name: "일반 요약", desc: "강의 자료 내용을 깔끔하게 정리", accent: PINK },
    { key: "LECTURE_NOTE", name: "강의 노트", desc: "개념, 흐름, 시험 포인트를 구조화", accent: PINK },
    { key: "MINDMAP", name: "마인드맵", desc: "중심 주제와 하위 개념의 관계를 구조화", accent: PINK },
    { key: "CHEAT_SHEET", name: "치트시트", desc: "시험 직전 빠르게 보는 암기표", accent: PINK },
  ];

  return (
    <div>
      <button type="button" onClick={onBack} style={{
        background: "none", border: "none", color: "var(--color-muted)", cursor: "pointer", fontSize: 14, marginBottom: 20, padding: 0
      }}>← 돌아가기</button>

      <div style={{ marginBottom: 24 }}>
        <h2 style={{ margin: "0 0 6px", fontSize: 20, fontWeight: 700, color: "var(--color-text-strong)" }}>출력 템플릿 선택</h2>
        <p style={{ margin: 0, fontSize: 13, color: "var(--color-muted)" }}>요약 범위와 형식을 선택해 주세요</p>
      </div>

      <div style={{ marginBottom: 24, maxWidth: 720 }}>
        <SummaryRangeSettings pageRange={pageRange} onRange={setPageRange} focusPrompt={focusPrompt} onFocus={setFocusPrompt}
          pageHint={pageHint} error={error} disabledHint={hasPages ? undefined : "페이지 정보가 없는 자료는 전체를 요약해요."} />
      </div>

      <div className="summary-template-grid">
        {templates.map(t => (
          <Card key={t.key} className="tongkk-hover-lift" style={{ padding: 0, overflow: "hidden" }}>
            <button type="button" disabled={Boolean(error)} onClick={() => onSelect(t.key, { pageRange: hasPages ? pageRange : "", focusPrompt })} className="summary-template-card" style={{
              width: "100%",
              minHeight: 180,
              padding: "var(--ui-panel-padding)",
              border: "none",
              background: "var(--color-card)",
              cursor: error ? "default" : "pointer",
              opacity: error ? 0.6 : 1,
              textAlign: "left",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
              "--accent": t.accent,
            } as CSSProperties}>
              <div>
                <div className="summary-template-icon" style={{
                  width: 44, height: 44, borderRadius: 12,
                  display: "flex", alignItems: "center", justifyContent: "center",
                  background: "var(--color-muted-surface)",
                  color: t.accent,
                  marginBottom: 16, transition: "background 0.15s",
                }}>{summaryTypeIcon(t.key)}</div>
                <h3 style={{ margin: "0 0 8px", fontSize: 18, fontWeight: 800, color: "var(--color-text-strong)" }}>{t.name}</h3>
                <p style={{ margin: 0, fontSize: 14, lineHeight: 1.6, color: "var(--color-text-secondary)" }}>{t.desc}</p>
              </div>
              <div style={{ marginTop: 20, display: "flex", justifyContent: "flex-end" }}>
                <span className="summary-template-arrow" style={{
                  width: 30, height: 30, borderRadius: "50%",
                  border: "1px solid var(--color-border)",
                  display: "flex", alignItems: "center", justifyContent: "center",
                  color: "var(--color-text-secondary)",
                  transition: "background 0.15s, color 0.15s, border-color 0.15s",
                }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
                </span>
              </div>
            </button>
          </Card>
        ))}
      </div>
    </div>
  );
};
