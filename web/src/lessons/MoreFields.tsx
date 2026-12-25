// What a lesson can say beside its steps, one item a line; in the PC's lesson
// editor and on the phone. And the idea behind a step.
import { useState } from "react";
import { t } from "../i18n";
import type { Lesson, LessonStep } from "./types";

const joined = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join("\n") : (v ?? ""));
const itemsOf = (text: string) => text.split("\n").map((s) => s.trim()).filter(Boolean);

/** Lines as they are typed (an empty one is not an item yet). */
function Items({ label, hint, value, onChange }: { label: string; hint: string; value?: string[]; onChange: (v: string[] | undefined) => void }) {
  const [text, setText] = useState(joined(value));
  const change = (s: string) => {
    setText(s);
    const items = itemsOf(s);
    onChange(items.length ? items : undefined);
  };
  return (
    <label>
      <span>{label}</span>
      <textarea rows={3} value={text} placeholder={hint} onChange={(e) => change(e.target.value)} aria-label={label} />
    </label>
  );
}

export function MoreFields({ lesson: l, onChange }: { lesson: Lesson; onChange: (x: Partial<Lesson>) => void }) {
  const [minutes, setMinutes] = useState(l.minutes === undefined ? "" : String(l.minutes));
  return (
    <details className="more-fields">
      <summary>{t("더 쓰기: 학습 목표, 흔한 실수, 도전 과제")}</summary>
      <p className="hint">{t("안 써도 됩니다. 목록은 한 줄에 하나씩 쓰세요.")}</p>
      <label>
        <span>{t("걸리는 시간 (분)")}</span>
        <input
          type="number"
          inputMode="numeric"
          min={1}
          value={minutes}
          onChange={(e) => {
            setMinutes(e.target.value);
            onChange({ minutes: Number(e.target.value) > 0 ? Number(e.target.value) : undefined });
          }}
          aria-label={t("걸리는 시간 (분)")}
        />
      </label>
      <Items label={t("학습 목표")} hint={t("예: 풀업 저항이 왜 필요한지 말할 수 있다")} value={l.objectives} onChange={(objectives) => onChange({ objectives })} />
      <label>
        <span>{t("먼저 알아야 할 것")}</span>
        <textarea rows={2} value={joined(l.prereq)} placeholder={t("예: LED 켜기 실습")} onChange={(e) => onChange({ prereq: e.target.value || undefined })} aria-label={t("먼저 알아야 할 것")} />
      </label>
      <Items label={t("흔한 실수")} hint={t("예: LED의 긴 다리와 짧은 다리를 바꿔 꽂는다")} value={l.mistakes} onChange={(mistakes) => onChange({ mistakes })} />
      <Items label={t("도전 과제")} hint={t("예: 두 번 누르면 깜빡이게 해 보세요")} value={l.challenges} onChange={(challenges) => onChange({ challenges })} />
    </details>
  );
}

export const Theory = ({ step, onChange }: { step: LessonStep; onChange: (x: Partial<LessonStep>) => void }) => (
  <textarea rows={2} value={joined(step.theory)} placeholder={t("개념 설명 (안 써도 됩니다)")} onChange={(e) => onChange({ theory: e.target.value || undefined })} aria-label={t("개념 설명")} />
);
