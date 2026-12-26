// What the grader does to the circuit during a run ("채점 중 조작"): what can
// be chosen for a circuit, and how it is said. Pure; test/stimuli.test.ts.
import { t } from "../i18n/index.ts";
import type { Stimulus } from "./types.ts";
import { QUANTITIES, SWITCHES, type Quantity } from "./when.ts";

/** The part of `kind` that is worked: the one asked for, else the first. */
export const workedPart = <P extends { id: string; kind: string }>(parts: P[], kind: string, id?: string): P | undefined =>
  (id !== undefined && parts.find((p) => p.id === id && p.kind === kind)) || parts.find((p) => p.kind === kind);

/** One thing to do; `needs`: what is asked besides the time. */
export interface Act {
  id: string;
  name: string;
  needs: "hold" | "key" | "number" | "text" | null;
  quantity?: Quantity;
  make(at: number, value: { n: number; text: string }): Stimulus;
}

const sec = (ms: number) => +(ms / 1000).toFixed(2);
const PRESSED: Record<string, () => string> = {
  B1: () => t("파란 버튼 B1 누르기"),
  "tact-switch": () => t("스위치 누르기"),
  "touch-ttp223": () => t("터치 센서에 손 대기"),
};
const STATES: Record<string, { on: () => string; off: () => string }> = {
  pir: { on: () => t("움직임이 있게 하기"), off: () => t("움직임이 없게 하기") },
  joystick: { on: () => t("조이스틱을 오른쪽으로 밀기"), off: () => t("조이스틱을 가운데로 놓기") },
  "reed-switch": { on: () => t("문 열기"), off: () => t("문 닫기") },
};

/** What can be done to a circuit of these kinds of parts. */
export function actsFor(kinds: string[], nameOf: (kind: string) => string): Act[] {
  const out: Act[] = [];
  const there = new Set(["B1", ...kinds]);
  for (const [kind, name] of Object.entries(PRESSED)) if (there.has(kind)) out.push({ id: `press:${kind}`, name: name(), needs: "hold", make: (at, v) => ({ at, press: kind, ms: Math.round(v.n * 1000) }) });
  if (there.has("keypad-4x4")) out.push({ id: "press:keypad-4x4", name: t("키패드의 키 누르기"), needs: "key", make: (at, v) => ({ at, press: `keypad-4x4:${v.text}`, ms: 150 }) });
  for (const [kind, said] of Object.entries(STATES)) {
    if (!there.has(kind)) continue;
    for (const how of ["on", "off"] as const) {
      const [prop, value] = Object.entries(SWITCHES[kind].set![how])[0];
      out.push({ id: `set:${kind}:${how}`, name: said[how](), needs: null, make: (at) => ({ at, set: { kind, prop, value } }) });
    }
  }
  for (const [kind, list] of Object.entries(QUANTITIES)) {
    if (!there.has(kind)) continue;
    for (const q of list)
      out.push({ id: `set:${kind}:${q.prop}`, name: t("{part}: {name} 바꾸기", { part: nameOf(kind), name: q.name }), needs: "number", quantity: q, make: (at, v) => ({ at, set: { kind, prop: q.prop, value: +(v.n / (q.scale ?? 1)).toFixed(4) } }) });
  }
  out.push({ id: "send:console", name: t("콘솔에 글자 보내기"), needs: "text", make: (at, v) => ({ at, send: v.text }) });
  if (there.has("hc05")) {
    out.push({ id: "connect:hc05", name: t("블루투스 연결하기"), needs: null, make: (at) => ({ at, connect: "hc05" }) });
    out.push({ id: "send:hc05", name: t("블루투스로 글자 보내기"), needs: "text", make: (at, v) => ({ at, send: v.text, to: "hc05" }) });
  }
  return out;
}

/** Which of `acts` a stimulus is, and what was filled in; null: one the form cannot show. */
export function readAct(s: Stimulus, acts: Act[]): { act: Act; n: number; text: string; part?: string } | null {
  const part = "part" in s ? s.part : undefined;
  if (part !== undefined) {
    const { part: _, ...rest } = s as Stimulus & { part?: string };
    const read = readAct(rest as Stimulus, acts);
    return read && { ...read, part };
  }
  const [id, n, text] =
    "press" in s ? [`press:${s.press.split(":")[0]}`, (s.ms ?? 100) / 1000, s.press.split(":")[1] ?? ""]
    : "send" in s ? [`send:${s.to ?? "console"}`, 0, s.send]
    : "connect" in s ? [`connect:${s.connect}`, 0, ""]
    : [`set:${s.set.kind}:${s.set.prop}`, Number(s.set.value), ""];
  const act = acts.find((a) => a.id === id) ?? acts.find((a) => a.needs === null && JSON.stringify(a.make(s.at, { n: 0, text: "" })) === JSON.stringify(s));
  if (!act) return null;
  const found = { act, n: act.quantity ? +(n * (act.quantity.scale ?? 1)).toFixed(3) : n, text };
  // (Only what comes out of the form as it went in.)
  return flat(act.make(s.at, found)) === flat(s) ? found : null;
}
const flat = (s: Stimulus) => JSON.stringify(Object.entries({ ...s, ...("press" in s ? { ms: s.ms ?? 100 } : {}), ...("send" in s ? { to: s.to ?? "console" } : {}), ...("set" in s ? { set: [s.set.kind, s.set.prop, Number(s.set.value)] } : {}) }).sort());

/** What is wrong with the values typed; null: nothing. */
export function actError(act: Act, at: number, v: { n: number; text: string }): string | null {
  if (!(at >= 0 && at <= 60_000)) return t("시각은 0에서 60초 사이로 쓰세요.");
  if (act.needs === "hold" && !(v.n >= 0.1 && v.n <= 20)) return t("누르는 시간은 0.1에서 20초 사이로 쓰세요.");
  if (act.needs === "key" && !/^[0-9A-D*#]$/.test(v.text)) return t("키는 0~9, A~D, *, # 가운데 하나입니다.");
  if (act.needs === "text" && !v.text.trim()) return t("보낼 글자를 쓰세요.");
  if (act.quantity) {
    const { min, max, scale = 1 } = act.quantity;
    if (!(v.n >= min * scale && v.n <= max * scale)) return t("{min}에서 {max} 사이의 숫자를 쓰세요.", { min: +(min * scale).toFixed(1), max: +(max * scale).toFixed(1) });
  }
  return null;
}

/** "1초: 스위치를 0.2초 동안 누르기". */
export function saidStimulus(s: Stimulus, nameOf: (kind: string) => string, partName?: (id: string) => string): string {
  if ("part" in s && s.part !== undefined) {
    const { part, ...rest } = s;
    return `${saidStimulus(rest as Stimulus, nameOf)} · ${partName?.(part) ?? part}`;
  }
  const at = sec(s.at);
  if ("press" in s) {
    const [kind, key] = s.press.split(":");
    const what = key !== undefined ? t("{part}의 {key} 키 누르기", { part: nameOf(kind), key }) : (PRESSED[kind]?.() ?? t("{part} 누르기", { part: nameOf(kind) }));
    return t("{at}초: {what} ({s}초 동안)", { at, what, s: sec(s.ms ?? 100) });
  }
  if ("connect" in s) return t("{at}초: {what}", { at, what: t("블루투스 연결하기") });
  if ("send" in s) return s.to && s.to !== "console" ? t("{at}초: 블루투스로 ‘{text}’ 보내기", { at, text: s.send }) : t("{at}초: 콘솔에 ‘{text}’ 보내기", { at, text: s.send });
  const { kind, prop, value } = s.set;
  const state = SWITCHES[kind]?.set;
  const how = state && (["on", "off"] as const).find((h) => state[h][prop] === value);
  if (how && STATES[kind]) return t("{at}초: {what}", { at, what: STATES[kind][how]() });
  const q = QUANTITIES[kind]?.find((x) => x.prop === prop);
  return q
    ? t("{at}초: {part}의 {name|을/를} {value} {unit}로", { at, part: nameOf(kind), name: q.name, value: +(Number(value) * (q.scale ?? 1)).toFixed(1), unit: q.unit })
    : t("{at}초: {part}의 {name|을/를} {value}로", { at, part: nameOf(kind), name: prop, value });
}
