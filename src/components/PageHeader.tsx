import type { ReactNode } from "react";
import { SidebarIcon } from "../common";
import type { TutorialKey } from "../tutorialContent";
import BrandLogo from "./BrandLogo";
import { TutorialHelpButton } from "./TutorialHelpButton";

type PageHeaderProps = {
  label: string;
  sidebar: boolean;
  onOpenSidebar: () => void;
  onHome: () => void;
  tutorialKey?: TutorialKey;
  extra?: ReactNode;
};

export function PageHeader({ label, sidebar, onOpenSidebar, onHome, tutorialKey, extra }: PageHeaderProps) {
  return (
    <header className="page-header">
      <button type="button" className="page-menu tongkk-hover-dim" onClick={onOpenSidebar}
        aria-label={sidebar ? "메뉴 닫기" : "메뉴 열기"} aria-expanded={sidebar}>
        <SidebarIcon />
      </button>
      <button type="button" className="brand-home tongkk-hover-fade" aria-label="대시보드로 이동" onClick={onHome}>
        <BrandLogo />
      </button>
      <span className="page-header-label" title={label}>/ {label}</span>
      {extra}
      {tutorialKey && <TutorialHelpButton tutorialKey={tutorialKey} />}
    </header>
  );
}
