// "목표 만들기": what an output of the circuit is to do, put together by
// choosing; only numbers and texts are typed. For a task's goals and for the
// steps of a lesson.
import { useState } from "react";
import { COLOR_NAME } from "../editor/PropField";
import { t } from "../i18n";
import { cannotShow, LAMPS, LEVELS, levelAsks, literal, literalOf, ON } from "../lessons/behaviour";
import type { BehaviourCheck } from "../lessons/types";
import { WhenField } from "../lessons/WhenField";
import { TIME, whenError, whenRange } from "../lessons/when";
import { Back } from "./back";
import { nameOf } from "./lessons";
import { lcdInCode, sayGoal, watched } from "./ownGoals";
import type { Project } from "../editor/model";

type Part = Pick<Project["parts"][number], "id" | "kind" | "props">;
type Way = "on" | "off" | "blink" | "bright" | "angle" | "turn" | "text" | "shows";

const DISPLAYS = ["lcd-i2c", "tm1637", "oled-ssd1306", "oled-ssd1306-spi"];
const CONSOLE = "console";
const WAYS: Record<Way, () => string> = {
  on: () => t("켜져 있다"),
  off: () => t("꺼져 있다"),
  blink: () => t("몇 초마다 한 번 켜진다 (깜빡인다)"),
  bright: () => t("이만큼 밝다"),
  angle: () => t("이 각도를 가리킨다"),
  turn: () => t("이만큼 넘게 움직인다"),
  text: () => t("이 글자가 나온다"),
  shows: () => t("무엇이든 나온다"),
};
const waysOf = (kind: string): Way[] =>
  kind === CONSOLE ? ["text"] : kind === "servo" ? ["angle", "turn"] : DISPLAYS.includes(kind) ? (kind.startsWith("oled") ? ["shows"] : ["text", "shows"]) : LAMPS.has(kind) ? ["on", "off", "blink", "bright"] : ["on", "off", "blink"];
/** How far off a brightness or an angle may be. */
const ABOUT = { bright: 0.1, angle: 10 };

/** The outputs a goal can be about: `led-5mm`, or `led-5mm:red` where there are several colours. */
export function targetsOf(parts: Part[]): { id: string; name: string }[] {
  const out = new Map<string, string>();
  for (const p of parts) {
    if (!LEVELS.has(p.kind) && !DISPLAYS.includes(p.kind)) continue;
    const colors = p.kind === "led-5mm" ? new Set(parts.filter((q) => q.kind === p.kind).map((q) => String(q.props.color))) : null;
    const color = colors && colors.size > 1 ? String(p.props.color) : "";
    out.set(color ? `${p.kind}:${color}` : p.kind, color ? `${nameOf(p.kind)} ${COLOR_NAME[color] ?? color}` : nameOf(p.kind));
  }
  return [...[...out].map(([id, name]) => ({ id, name })), { id: CONSOLE, name: t("콘솔 (printf)") }];
}

function wayOf(c: BehaviourCheck): Way | null {
  switch (c.type) {
    case "blink":
      return "blink";
    case "level":
      return levelAsks(c) ?? (c.min === undefined || c.max === undefined ? null : c.kind === "servo" ? "angle" : "bright");
    case "motion":
      return c.kind === "servo" && c.field === "angle" ? "turn" : null;
    case "console":
      return literalOf(c.pattern) === null || c.flags ? null : "text";
    case "display":
      return !DISPLAYS.includes(c.kind) || c.minPixels !== undefined ? null : c.text === undefined ? "shows" : literalOf(c.text) === null ? null : "text";
    default:
      return null;
  }
}
/** Can the form show it as it is? (A lesson of the PC has checks it cannot.) */
export const formFits = (c: BehaviourCheck) => wayOf(c) !== null;

function make(target: string, way: Way, value: string, count: string, was?: BehaviourCheck): BehaviourCheck {
  const [kind, color] = target.split(":");
  const of = { kind, ...(color ? { color } : {}) };
  const n = value.trim() === "" ? Number.NaN : Number(value);
  const more = { ...(was?.when ? { when: was.when } : {}), ...(was?.label ? { label: was.label } : {}), ...(was?.hint ? { hint: was.hint } : {}) };
  const about = (mid: number, by: number, max: number) => ({ min: +Math.max(0, mid - by).toFixed(3), max: +Math.min(max, mid + by).toFixed(3) });
  switch (way) {
    case "on":
      return { type: "level", ...of, min: ON, ...more };
    case "off":
      return { type: "level", ...of, max: ON, ...more };
    case "blink":
      return { type: "blink", ...of, ms: Math.round(n * 1000), ...more };
    case "bright":
      return { type: "level", ...of, ...about(n / 100, ABOUT.bright, 1), ...more };
    case "angle":
      return { type: "level", ...of, ...about(n, ABOUT.angle, 180), ...more };
    case "turn":
      return { type: "motion", kind, field: "angle", minSpread: n, ...more };
    case "shows":
      return { type: "display", kind, ...more };
    case "text":
      if (kind !== CONSOLE) return { type: "display", kind, text: literal(value), ...more };
      return { type: "console", pattern: literal(value), ...(Number(count) > 1 ? { count: Math.round(Number(count)) } : {}), ...more };
  }
}
const START: Partial<Record<Way, string>> = { blink: "1", bright: "50", angle: "90", turn: "45" };
const LIMITS: Partial<Record<Way, [min: number, max: number]>> = { blink: [0.1, 20], bright: [5, 100], angle: [0, 180], turn: [5, 180] };
/** The number or text that was typed for a check. */
function valueOf(c: BehaviourCheck): string {
  const way = wayOf(c);
  if (c.type === "blink") return String(c.ms / 1000);
  // (At an end of the scale the range is cut on one side.)
  if (c.type === "level" && way === "bright") return String(Math.round((c.max! >= 1 ? c.min! + ABOUT.bright : c.max! - ABOUT.bright) * 100));
  if (c.type === "level" && way === "angle") return String(Math.round(c.max! >= 180 ? c.min! + ABOUT.angle : c.max! - ABOUT.angle));
  if (c.type === "motion") return String(c.minSpread);
  if (c.type === "console") return literalOf(c.pattern) ?? "";
  if (c.type === "display") return literalOf(c.text ?? "") ?? "";
  return "";
}

interface Props {
  /** What is changed; none: a new one. */
  check?: BehaviourCheck;
  /** The parts in use. */
  parts: Part[];
  /** It can go by the clock of the grading run. */
  timed?: boolean;
  onDone: (c: BehaviourCheck) => void;
  onCancel: () => void;
}

export function GoalForm({ check, parts, timed, onDone, onCancel }: Props) {
  const targets = targetsOf(parts);
  const asked = check && (check.type === "console" ? CONSOLE : "kind" in check ? `${check.kind}${"color" in check && check.color ? `:${check.color}` : ""}` : "");
  const [target, setTarget] = useState(asked || targets[0].id);
  const [way, setWay] = useState<Way>((check && wayOf(check)) ?? waysOf(target)[0]);
  const [value, setValue] = useState(check ? valueOf(check) : (START[way] ?? ""));
  const [count, setCount] = useState(check?.type === "console" ? String(check.count ?? 1) : "1");
  const [when, setWhen] = useState(check?.when);
  const to = (w: Way) => {
    setWay(w);
    setValue(START[w] ?? "");
  };
  const limits = LIMITS[way];
  const n = Number(value);
  const wrong =
    limits && (value.trim() === "" || !(n >= limits[0] && n <= limits[1])) ? t("{min}에서 {max} 사이의 숫자를 쓰세요.", { min: limits[0], max: limits[1] })
    : way === "text" && !value.trim() ? t("나와야 할 글자를 쓰세요.")
    : way === "text" && target === CONSOLE && !(Number(count) >= 1 && Number(count) <= 30) ? t("횟수는 1에서 30 사이로 쓰세요.")
    : way === "text" && cannotShow(target, value) ? cannotShow(target, value)
    : when && whenError(when) ? [when.kind === TIME ? t("‘언제’의 시간을 확인하세요.") : t("‘언제’에 쓴 값이 그 부품의 범위를 벗어났습니다."), whenRange(when)].join(" ")
    : when?.kind === TIME && way === "blink" && when.to! - when.from! < 2500 * n ? t("이 깜빡임을 확인하려면 {s}초 넘게 봐야 합니다. 시간을 늘리세요.", { s: +(2.5 * n).toFixed(1) })
    : null;
  const made = make(target, way, value, count, { ...check, when } as BehaviourCheck);
  const [kind, color] = target.split(":");
  const same = LEVELS.has(kind) && kind !== "servo" ? parts.filter((p) => p.kind === kind && (!color || p.props.color === color)).length : 1;
  const notes = [
    watched(made),
    same > 1 ? (way === "off" ? t("같은 부품이 {n}개라 모두 꺼져 있어야 합니다.", { n: same }) : t("같은 부품이 {n}개라 그중 하나만 맞아도 통과입니다.", { n: same })) : "",
    way === "text" ? lcdInCode(target, value) : "",
  ].filter(Boolean);
  const unit = way === "blink" ? t("초마다 한 번") : way === "bright" ? t("%쯤 (±10)") : way === "angle" ? t("°쯤 (±10)") : "°";
  return (
    <div className="goal-form" data-testid="goal-form">
      <Back to={onCancel} />
      <label>
        <span>{t("무엇이")}</span>
        <select
          value={target}
          onChange={(e) => {
            setTarget(e.target.value);
            const ways = waysOf(e.target.value.split(":")[0]);
            if (!ways.includes(way)) to(ways[0]);
          }}
        >
          {(targets.some((x) => x.id === target) ? targets : [{ id: target, name: nameOf(target.split(":")[0]) }, ...targets]).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
      </label>
      <label>
        <span>{t("어떻게")}</span>
        <select value={way} onChange={(e) => to(e.target.value as Way)}>
          {waysOf(target.split(":")[0]).map((w) => <option key={w} value={w}>{WAYS[w]()}</option>)}
        </select>
      </label>
      {limits && (
        <label>
          <span>{t("얼마")}</span>
          <span className="goal-value">
            <input type="number" inputMode="decimal" step="any" value={value} onChange={(e) => setValue(e.target.value)} aria-label={t("얼마")} /> {unit}
          </span>
        </label>
      )}
      {way === "text" && (
        <label>
          <span>{t("글자")}</span>
          <input value={value} maxLength={80} onChange={(e) => setValue(e.target.value)} autoCapitalize="off" autoCorrect="off" placeholder={target === CONSOLE ? "Hello" : "25"} />
        </label>
      )}
      {way === "text" && target === CONSOLE && (
        <label>
          <span>{t("횟수")}</span>
          <span className="goal-value">
            <input type="number" inputMode="numeric" min={1} max={30} value={count} onChange={(e) => setCount(e.target.value)} aria-label={t("횟수")} /> {t("번 이상")}
          </span>
        </label>
      )}
      <label>
        <span>{t("언제")}</span>
        <WhenField when={when} kinds={[...new Set(parts.map((p) => p.kind))]} timed={timed} onChange={setWhen} />
      </label>
      <p className={wrong ? "goal-say no" : "goal-made"} role="status">{wrong ?? sayGoal({ ...made, label: undefined })}</p>
      {!wrong && notes.map((n) => <p key={n} className="touch-hint">{n}</p>)}
      <div className="goal-do">
        <button className="primary" disabled={!!wrong} onClick={() => onDone(made)}>{check ? t("이대로 바꾸기") : t("목표 넣기")}</button>
        <button onClick={onCancel}>{t("취소")}</button>
      </div>
    </div>
  );
}
