// "언제": the choice of an input's state for a check (when.ts), in the PC's
// lesson editor and in the phone's goal form.
import { t } from "../i18n";
import { nameOf } from "../phone/lessons";
import type { When } from "./types";
import { QUANTITIES, quantityOf, SWITCHES, TIME, whenSaid } from "./when";

interface Props {
  when?: When;
  /** The kinds there are; all when left out. */
  kinds?: string[];
  /** By the clock of the grading run too. */
  timed?: boolean;
  onChange(w: When | undefined): void;
}

const key = ({ value: _, from: __, to: ___, ...w }: When) => JSON.stringify([w.kind, w.how ?? null, w.prop ?? null]);

export function WhenField({ when, kinds, timed, onChange }: Props) {
  const there = (k: string) => !kinds || k === "B1" || kinds.includes(k) || k === when?.kind;
  const states: When[] = [
    ...Object.entries(SWITCHES).flatMap(([kind, s]) => (there(kind) ? (["on", "off", "tap"] as const).flatMap((how) => (s.said[how] ? [{ kind, how }] : [])) : [])),
    ...Object.entries(QUANTITIES).flatMap(([kind, list]) => (there(kind) ? list.map((q) => ({ kind, prop: q.prop, value: q.start })) : [])),
    ...(timed || when?.kind === TIME ? [{ kind: TIME, from: 1000, to: 3000 }] : []),
  ];
  const seconds = (which: "from" | "to", label: string) => (
    <input
      type="number"
      inputMode="decimal"
      step="any"
      min={0}
      defaultValue={when![which]! / 1000}
      onChange={(e) => onChange({ ...when!, [which]: e.target.value === "" ? Number.NaN : Math.round(Number(e.target.value) * 1000) })}
      aria-label={label}
    />
  );
  const q = when && quantityOf(when);
  const scale = q?.scale ?? 1;
  return (
    <span className="when-field">
      <select
        value={when ? key(q ? { ...when, prop: q.prop } : when) : ""}
        aria-label={t("언제")}
        onChange={(e) => onChange(states.find((s) => key(s) === e.target.value))}
      >
        <option value="">{t("언제나")}</option>
        {states.map((s) => (
          <option key={key(s)} value={key(s)}>
            {s.kind === TIME ? t("채점하는 동안 정한 시간에만") : s.how ? whenSaid(s) : t("{part}: {name|이/가} 아래 값일 때", { part: nameOf(s.kind), name: quantityOf(s)!.name })}
          </option>
        ))}
      </select>
      {when?.kind === TIME && (
        <span className="when-time">{seconds("from", t("시작 (초)"))} {t("초에서")} {seconds("to", t("끝 (초)"))} {t("초까지")}</span>
      )}
      {q && (
        <label>
          <input
            type="number"
            inputMode="decimal"
            step="any"
            min={q.min * scale}
            max={q.max * scale}
            defaultValue={+(when!.value! * scale).toFixed(2)}
            key={q.prop + when!.kind}
            onChange={(e) => onChange({ ...when!, value: e.target.value === "" ? Number.NaN : Number(e.target.value) / scale })}
            aria-label={`${q.name} (${q.unit})`}
          />
          {q.unit}
        </label>
      )}
    </span>
  );
}
