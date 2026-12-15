import { DeleteConfirmDialog } from "./DeleteConfirmDialog";

type MaterialDeleteConfirmModalProps = {
  // 단일 삭제는 materialName, 선택(일괄) 삭제는 materialCount를 넘긴다(materialCount가 있으면 일괄 모드).
  materialName?: string;
  materialCount?: number;
  summaryCount: number;
  busy: boolean;
  error: string;
  onCancel: () => void;
  onConfirm: () => void;
};

// 자료 삭제 확인 모달. 요약 페이지(자료 목록·자료 상세)와 대시보드 강의자료 목록이 공유한다.
// Storage 원본까지 지워져 되돌릴 수 없으므로 토스트 되돌리기 대신 사전 확인을 받는다.
export const MaterialDeleteConfirmModal = ({ materialName, materialCount, summaryCount, busy, error, onCancel, onConfirm }: MaterialDeleteConfirmModalProps) => {
  const isBulk = typeof materialCount === "number";
  const summaryPhrase = summaryCount > 0 ? `요약 ${summaryCount}개, ` : "";
  return (
    <DeleteConfirmDialog title={isBulk ? "선택한 자료를 삭제할까요?" : "자료를 삭제할까요?"}
      busy={busy} error={error} onCancel={onCancel} onConfirm={onConfirm}>
      {isBulk
        ? `선택한 자료 ${materialCount}개와 이 자료들로 만든 ${summaryPhrase}AI 튜터 대화가 함께 삭제됩니다. 퀴즈와 풀이 기록은 남습니다. 삭제 후에는 되돌릴 수 없습니다.`
        : `'${materialName}' 자료와 이 자료로 만든 ${summaryPhrase}AI 튜터 대화가 함께 삭제됩니다. 퀴즈와 풀이 기록은 남습니다. 삭제 후에는 되돌릴 수 없습니다.`}
    </DeleteConfirmDialog>
  );
};
