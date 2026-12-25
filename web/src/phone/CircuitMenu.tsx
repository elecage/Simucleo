// "⋯" of an open circuit: send it, save it as a file, keep it as one's own.
import { useRef } from "react";
import { t } from "../i18n";
import { Back } from "./back";
import { ConfirmButton } from "./ConfirmButton";

interface Props {
  title: string;
  /** A circuit of the user's own: it has a name to change, and can be deleted. */
  own?: { onRename: (name: string) => void; onDelete: () => void };
  onShare: () => void;
  /** Send it as a task ("과제"). */
  onTask?: () => void;
  onSave: () => void;
  onPicture: () => void;
  /** The code as a project for STM32CubeIDE. */
  onIde?: () => void;
  /** The circuit as it was at earlier builds. */
  onHistory?: () => void;
  /** Not offered for one's own. */
  onCopy?: () => void;
  onElf?: (f: File) => void;
  onClose: () => void;
}

export function CircuitMenu({ title, own, onShare, onTask, onSave, onPicture, onIde, onHistory, onCopy, onElf, onClose }: Props) {
  const elf = useRef<HTMLInputElement>(null);
  const then = (f: () => void) => () => {
    onClose();
    f();
  };
  return (
    <div className="overlay" role="dialog" aria-label={t("회로 메뉴")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Back to={onClose} />
      <div className="overlay-box confirm-box circuit-menu">
        {own ? (
          <label>
            {t("이름")}
            <input value={title} maxLength={60} onChange={(e) => own.onRename(e.target.value)} aria-label={t("회로 이름")} />
          </label>
        ) : <b>{title}</b>}
        <button onClick={then(onShare)}>{t("🔗 링크·QR로 공유")}</button>
        {onTask && <button onClick={then(onTask)}>{t("📝 과제로 내기 (선생님)")}</button>}
        <button onClick={then(onSave)}>{t("💾 파일로 저장")}</button>
        <button onClick={then(onPicture)}>{t("🖼 그림으로 저장")}</button>
        {onIde && <button onClick={then(onIde)}>{t("⬇ CubeIDE 프로젝트로 저장")}</button>}
        {onHistory && <button onClick={then(onHistory)}>{t("🕘 이전 상태로 돌아가기")}</button>}
        {onCopy && <button onClick={then(onCopy)}>{t("📋 내 회로로 복사")}</button>}
        {onElf && (
          <>
            <button onClick={() => elf.current?.click()}>{t("펌웨어(ELF) 넣기")}</button>
            <input
              ref={elf}
              type="file"
              hidden
              data-testid="elf-input"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) then(() => onElf(f))();
              }}
            />
          </>
        )}
        {own && <ConfirmButton label={t("회로 지우기")} question={t("'{name}' 회로를 이 폰에서 지울까요?", { name: title })} yes={t("지우기")} onYes={own.onDelete} />}
        <button onClick={onClose}>{t("닫기")}</button>
      </div>
    </div>
  );
}
