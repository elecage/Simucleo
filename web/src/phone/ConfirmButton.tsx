// A button that asks first, on the page itself: some browsers (those inside
// other apps, or once the user has ticked "no more dialogs") answer
// `window.confirm` with "no" without showing it, and the button seemed dead.
import { useState } from "react";
import { t } from "../i18n";
import { Back } from "./back";

export function ConfirmBox({ label, question, yes, onYes, onNo }: { label?: string; question: string; yes: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="overlay" role="alertdialog" aria-modal="true" aria-label={label ?? question}>
      <Back to={onNo} />
      <div className="overlay-box confirm-box">
        <p>{question}</p>
        <button className="primary" onClick={onYes}>{yes}</button>{" "}
        <button onClick={onNo}>{t("취소")}</button>
      </div>
    </div>
  );
}

export function ConfirmButton({ label, question, yes, onYes, disabled }: { label: string; question: string; yes: string; onYes: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button onClick={() => setAsking(true)} disabled={disabled}>{label}</button>
      {asking && (
        <ConfirmBox
          label={label}
          question={question}
          yes={yes}
          onYes={() => {
            setAsking(false);
            onYes();
          }}
          onNo={() => setAsking(false)}
        />
      )}
    </>
  );
}
