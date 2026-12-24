// A button that asks first, on the page itself: some browsers (those inside
// other apps, or once the user has ticked "no more dialogs") answer
// `window.confirm` with "no" without showing it, and the button seemed dead.
import { useState } from "react";
import { t } from "../i18n";

export function ConfirmButton({ label, question, yes, onYes, disabled }: { label: string; question: string; yes: string; onYes: () => void; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button onClick={() => setAsking(true)} disabled={disabled}>{label}</button>
      {asking && (
        <div className="overlay" role="alertdialog" aria-label={label}>
          <div className="overlay-box confirm-box">
            <p>{question}</p>
            <button
              className="primary"
              onClick={() => {
                setAsking(false);
                onYes();
              }}
            >
              {yes}
            </button>{" "}
            <button onClick={() => setAsking(false)}>{t("취소")}</button>
          </div>
        </div>
      )}
    </>
  );
}
