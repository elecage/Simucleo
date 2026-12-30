// "언제": a behaviour check can look while an input is as said — a button
// held, a sensor at a value. Each such "when" gets a part of the grading run
// of its own, after what is judged all the time. Pure; test/own-goals.test.ts.
import { t } from "../i18n/index.ts";
import type { BehaviourCheck, GradeSettings, Stimulus, When } from "./types.ts";

type Props = Record<string, number>;
type How = NonNullable<When["how"]>;

/** Inputs that say yes or no: how they are worked (pressed, or a property set) and what that is called. */
export const SWITCHES: Record<string, { set?: Record<"off" | "on", Props>; said: Partial<Record<How, () => string>> }> = {
  B1: { said: { off: () => t("파란 버튼 B1을 놓았을 때"), on: () => t("파란 버튼 B1을 누르고 있을 때"), tap: () => t("파란 버튼 B1을 한 번 눌렀다 뗀 뒤") } },
  "tact-switch": { said: { off: () => t("스위치를 놓았을 때"), on: () => t("스위치를 누르고 있을 때"), tap: () => t("스위치를 한 번 눌렀다 뗀 뒤") } },
  "touch-ttp223": { said: { off: () => t("손을 뗐을 때"), on: () => t("손을 대고 있을 때"), tap: () => t("터치 센서를 한 번 만졌다 뗀 뒤") } },
  pir: { set: { off: { motion: 0 }, on: { motion: 1 } }, said: { off: () => t("움직임이 없을 때"), on: () => t("움직임이 있을 때") } },
  joystick: { set: { off: { x: 0.5 }, on: { x: 1 } }, said: { off: () => t("조이스틱을 가만히 둘 때"), on: () => t("조이스틱을 오른쪽으로 밀 때") } },
  "reed-switch": { set: { off: { open: 0 }, on: { open: 1 } }, said: { off: () => t("문이 닫혔을 때"), on: () => t("문이 열렸을 때") } },
};

export interface Quantity {
  prop: string;
  name: string;
  unit: string;
  min: number;
  max: number;
  /** What the form starts with. */
  start: number;
  /** Shown as so many times the value (a knob: percent). */
  scale?: number;
}
const temp: Quantity = { prop: "temp", name: t("온도"), unit: "°C", min: -40, max: 80, start: 30 };
const humidity: Quantity = { prop: "humidity", name: t("습도"), unit: "%", min: 0, max: 100, start: 80 };
const lux: Quantity = { prop: "lux", name: t("빛의 밝기"), unit: "lx", min: 1, max: 2000, start: 10 };
/** Inputs that have a value. */
export const QUANTITIES: Record<string, Quantity[]> = {
  potentiometer: [{ prop: "position", name: t("손잡이"), unit: "%", min: 0, max: 1, start: 0.9, scale: 100 }],
  ldr: [lux],
  bh1750: [lux],
  "temp-sensor": [temp],
  thermistor: [temp],
  ds18b20: [temp],
  bmp280: [temp],
  bme280: [temp, humidity],
  dht: [temp, humidity],
  aht20: [temp, humidity],
  "soil-moisture": [{ prop: "moisture", name: t("흙의 수분"), unit: "%", min: 0, max: 100, start: 10 }],
  "ir-obstacle": [{ prop: "distance", name: t("물체까지의 거리"), unit: "cm", min: 1, max: 50, start: 5 }],
  "hc-sr04": [{ prop: "distance", name: t("물체까지의 거리"), unit: "cm", min: 2, max: 450, start: 10 }],
  "gas-mq2": [{ prop: "ppm", name: t("가스"), unit: "ppm", min: 0, max: 5000, start: 3000 }],
  "flame-sensor": [{ prop: "flame", name: t("불꽃"), unit: "%", min: 0, max: 100, start: 80 }],
  "sound-sensor": [{ prop: "level", name: t("소음"), unit: "dB", min: 30, max: 100, start: 90 }],
  "i2s-mic": [
    { prop: "level", name: t("소리 크기"), unit: "dB", min: 30, max: 120, start: 90 },
    { prop: "freq", name: t("음의 주파수"), unit: "Hz", min: 50, max: 6000, start: 1000 },
  ],
  "water-sensor": [{ prop: "level", name: t("물에 잠긴 정도"), unit: "%", min: 0, max: 100, start: 80 }],
  hx711: [{ prop: "grams", name: t("무게"), unit: "g", min: 0, max: 5000, start: 1000 }],
};
export const quantityOf = (w: When) => QUANTITIES[w.kind]?.find((q) => !w.prop || q.prop === w.prop);

/** A part of the grading run, by the clock. */
export const TIME = "time";
export const LONGEST = 60_000;
const timeRange = () => t("0에서 {max}초 사이에서, 끝을 시작보다 0.1초 넘게 뒤로 정하세요.", { max: LONGEST / 1000 });

/** What is wrong with a "when" (of a file or a link). */
export function whenError(raw: unknown): string | null {
  const w = raw as Partial<When> | null;
  if (!w || typeof w !== "object" || typeof w.kind !== "string") return t("'when'에는 'kind'가 있어야 합니다");
  if (w.kind === TIME) return typeof w.from === "number" && typeof w.to === "number" && w.from >= 0 && w.to >= w.from + 100 && w.to <= LONGEST ? null : t("'when.from'과 'when.to'(ms)는 {range}", { range: timeRange() });
  if (Object.hasOwn(SWITCHES, w.kind)) return typeof w.how === "string" && Object.hasOwn(SWITCHES[w.kind].said, w.how) ? null : t("'when.how'는 \"off\", \"on\" 또는 \"tap\"입니다");
  const q = Object.hasOwn(QUANTITIES, w.kind) ? quantityOf(w as When) : undefined;
  if (!q) return t("'when'에 쓸 수 없는 입력 '{kind}'", { kind: w.kind });
  return typeof w.value === "number" && w.value >= q.min && w.value <= q.max ? null : t("'when.value'는 {min}에서 {max} 사이의 숫자여야 합니다", { min: q.min, max: q.max });
}

/** The values one may choose, as they are shown. */
export function whenRange(w: When): string {
  if (w.kind === TIME) return timeRange();
  const q = quantityOf(w);
  return q ? t("{min}에서 {max} 사이의 숫자를 쓰세요.", { min: +(q.min * (q.scale ?? 1)).toFixed(1), max: +(q.max * (q.scale ?? 1)).toFixed(1) }) : "";
}

/** "스위치를 누르고 있을 때", "온도가 30 °C일 때". */
export function whenSaid(w: When): string {
  if (w.kind === TIME) return t("채점 {from}초에서 {to}초 사이에", { from: +(w.from! / 1000).toFixed(2), to: +(w.to! / 1000).toFixed(2) });
  const s = SWITCHES[w.kind]?.said[w.how ?? "on"];
  if (s) return s();
  const q = quantityOf(w);
  return q ? t("{name|이/가} {value} {unit}일 때", { name: q.name, value: +(w.value! * (q.scale ?? 1)).toFixed(1), unit: q.unit }) : "";
}

/** Until the program has seen the change (ms): some sensors are read every two seconds. */
export const settle = (w: When) => (["dht", "aht20", "ds18b20", "bmp280", "bme280", "hx711"].includes(w.kind) ? 2800 : 600);
/** What comes the moment the input changes. */
const events = (c: BehaviourCheck) => c.type === "console" || c.type === "consoleValues" || c.type === "motion" || c.type === "display";
const ORDER = ["off", undefined, "on", "tap"];

export interface GradePlan {
  ms: number;
  stimuli: Stimulus[];
  /** The part of the run a check is judged on; null: all of it. */
  span(c: BehaviourCheck): [from: number, to: number] | null;
}

/**
 * The run that shows all of `checks`. `base`: how long those without a
 * "when" need; `now`: the value a property has before.
 */
export function planGrade(checks: BehaviourCheck[], base: number, windowOf: (c: BehaviourCheck) => number, grade?: GradeSettings, now?: (kind: string, prop: string) => number | string | undefined): GradePlan {
  const groups = new Map<string, BehaviourCheck[]>();
  const timed = (c: BehaviourCheck) => c.when?.kind === TIME;
  const whole = (c: BehaviourCheck): [number, number] | null => (timed(c) ? [c.when!.from!, c.when!.to!] : null);
  base = Math.max(base, ...checks.filter(timed).map((c) => c.when!.to! + 100));
  for (const c of checks) if (c.when && !timed(c)) groups.set(JSON.stringify(c.when), [...(groups.get(JSON.stringify(c.when)) ?? []), c]);
  const stimuli = [...(grade?.stimuli ?? [])];
  if (!groups.size) return { ms: base, stimuli, span: whole };
  const list = [...groups.values()].sort((a, b) => ORDER.indexOf(a[0].when!.how) - ORDER.indexOf(b[0].when!.how));
  const spans = new Map<BehaviourCheck, [number, number]>();
  let at = Math.max(base, 1000);
  if (list.some(([c]) => c.when!.kind === "pir")) {
    // (It warms up first, and holds its output after a movement.)
    for (const [prop, value] of [["motion", 0], ["warmup", 3], ["delay", 3]] as const) stimuli.push({ at: 0, set: { kind: "pir", prop, value } });
    at = Math.max(at, 3500);
  }
  for (const group of list) {
    const w = group[0].when!;
    const seen = at + settle(w);
    const end = seen + Math.max(...group.map(windowOf));
    const sw = SWITCHES[w.kind];
    if (sw && !sw.set) {
      if (w.how !== "off") stimuli.push({ at, press: w.kind, ms: w.how === "tap" ? 150 : end - at });
    } else
      for (const [prop, value] of Object.entries(sw ? sw.set![w.how === "off" ? "off" : "on"] : { [quantityOf(w)!.prop]: w.value! })) {
        stimuli.push({ at, set: { kind: w.kind, prop, value } });
        const old = now?.(w.kind, prop);
        if (old !== undefined) stimuli.push({ at: end, set: { kind: w.kind, prop, value: old } });
      }
    for (const c of group) spans.set(c, [events(c) ? at : seen, end]);
    at = end + 300;
  }
  return { ms: at, stimuli, span: (c) => whole(c) ?? spans.get(c) ?? (c.when ? null : [0, base]) };
}
