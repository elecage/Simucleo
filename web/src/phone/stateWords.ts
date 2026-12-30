// What a part shows, in words: for a screen reader, and for eyes the drawing
// is too small for. Pure; test/state-words.test.ts.
import { t } from "../i18n/index.ts";
import { digitsText, LAMPS, lcdText, LEVELS, levelOf, litPixels, ON } from "../lessons/behaviour.ts";
import { TAGS } from "../parts/rfidTags.ts";
import type { VisualState } from "../parts/types.ts";

type Ranges = Record<string, { label: string; unit: string }>;

const pct = (x: number) => Math.round(Math.min(1, x) * 100);

/** On or off; null: a part that is neither. */
export const isOn = (kind: string, v: VisualState | undefined): boolean | null =>
  kind === "nucleo-f401re" ? (v?.brightness ?? 0) > ON : LEVELS.has(kind) && kind !== "servo" ? levelOf(kind, v && { ...v, brightness: v.channels ?? [v.brightness ?? 0] }) > ON : null;

/** How often parts go on: read once a second, a blinking lamp seems to stay as it is. */
export class Blinks {
  private seen = new Map<string, { on: boolean; rises: number[]; last: number }>();
  /** `t`: simulated ms. */
  add(id: string, on: boolean, t: number) {
    const s = this.seen.get(id);
    // (Started over.)
    if (!s || t < s.last) return void this.seen.set(id, { on, rises: [], last: t });
    if (on && !s.on) s.rises.push(t);
    Object.assign(s, { on, last: t });
    while (s.rises.length > 6) s.rises.shift();
  }
  /** The time from one going on to the next (ms); null: it does not blink now. */
  period(id: string): number | null {
    const s = this.seen.get(id);
    if (!s || s.rises.length < 3) return null;
    const { rises } = s;
    const every = (rises[rises.length - 1] - rises[0]) / (rises.length - 1);
    return s.last - rises[rises.length - 1] < 1.8 * every ? every : null;
  }
}
/** Said to a tenth of a second, so that it does not change with every blink. */
export const blinkWords = (ms: number) => (ms >= 150 ? t("깜빡이는 중, {s}초마다 한 번", { s: +(ms / 1000).toFixed(1) }) : t("아주 빠르게 깜빡이는 중"));

const HC05: Record<string, () => string> = { off: () => t("전원 없음"), at: () => t("AT 명령 모드"), connected: () => t("폰과 연결됨"), waiting: () => t("연결을 기다리는 중") };
const PIR: Record<string, () => string> = { off: () => t("전원 없음"), high: () => t("움직임을 알리는 중"), warmup: () => t("예열 중"), block: () => t("잠시 쉬는 중"), ready: () => t("움직임을 기다리는 중") };
/** Parts whose `text` is for people as it is. */
const PLAIN = new Set(["rtc-ds3231", "ina219", "ir-receiver", "can-mcp2515"]);
/** What a world part holds now; its property of that name is only where it began. */
const HOLDS: Record<string, { prop: string; say: (n: number) => string }> = {
  "water-tank": { prop: "level", say: (n) => t("지금 수위 {n}%", { n: Math.round(n) }) },
  "plant-pot": { prop: "moisture", say: (n) => t("지금 수분 {n}%", { n: Math.round(n) }) },
  "heat-box": { prop: "temp", say: (n) => t("지금 온도 {n} °C", { n: Math.round(n) }) },
};
/** The digits of a bare 7-segment display (its LEDs a–g and the point, digit by digit). */
const bareDigits = (levels: number[]) =>
  digitsText({ on: true, segments: Array.from({ length: Math.ceil(levels.length / 8) }, (_, d) => levels.slice(d * 8, d * 8 + 7).reduce((bits, x, i) => bits | (x > ON ? 1 << i : 0), 0)) }).trim();
const dots = (rows: number[]) => rows.reduce((n, r) => n + [...r.toString(2)].filter((b) => b === "1").length, 0);

/** `aloud`: without what always changes (the seconds of a clock, a fading lamp). null: nothing to be told of (a resistor, a breadboard). */
export function stateWords(kind: string, v: VisualState | undefined, props: Record<string, string | number>, ranges?: Ranges, blinks: number | null = null, aloud = false): string | null {
  const out: string[] = [];
  if (kind === "nucleo-f401re") return blinks !== null ? t("초록 LED(LD2) {how}", { how: blinkWords(blinks) }) : (v?.brightness ?? 0) > ON ? t("초록 LED(LD2) 켜짐") : t("초록 LED(LD2) 꺼짐");
  if (v?.unpowered) out.push(t("전원이 부족합니다"));
  if (v?.overcurrent) out.push(t("전류가 너무 큽니다"));
  if (blinks !== null) out.push(blinkWords(blinks));
  else if (kind.startsWith("seven-segment")) {
    const text = bareDigits(v?.channels ?? []);
    out.push(text ? t("화면: {text}", { text }) : t("화면이 비어 있음"));
  } else if (v?.matrix) {
    const n = dots(v.matrix.rows);
    out.push(!n ? t("화면이 비어 있음") : aloud ? t("그림이나 글자가 나와 있음") : t("그림이나 글자가 나와 있음 (켜진 점 {n}개)", { n }));
  } else if (kind.startsWith("stepper-") && v?.rpm === undefined && v?.angle !== undefined) out.push(...(aloud ? [] : [t("축의 각도 {n}°", { n: ((Math.round(v.angle) % 360) + 360) % 360 })]));
  else if (kind === "rgb-led") {
    const [r = 0, g = 0, b = 0] = v?.channels ?? [];
    out.push(Math.max(r, g, b) > ON ? aloud ? t("켜짐") : t("켜짐: 빨강 {r}%, 초록 {g}%, 파랑 {b}%", { r: pct(r), g: pct(g), b: pct(b) }) : t("꺼짐"));
  } else if (v?.leds) {
    const n = v.leds.filter((c) => c > 0).length;
    out.push(n ? t("{all}개 가운데 {n}개 켜짐", { n, all: v.leds.length }) : t("모두 꺼짐"));
  } else if (kind === "servo") out.push(t("각도 {n}°", { n: Math.round(v?.angle ?? 0) }));
  else if (kind === "relay") out.push((v?.closed ?? (v?.on ?? 0) > ON) ? t("붙음 (켜짐)") : t("떨어짐 (꺼짐)"));
  else if (kind.startsWith("buzzer") || kind === "i2s-amp") out.push((v?.on ?? 0) > ON ? (v?.freq ? t("울림 {n} Hz", { n: Math.round(v.freq) }) : t("울림")) : t("조용함"));
  else if (LEVELS.has(kind)) {
    const level = levelOf(kind, v && { ...v, brightness: v.channels });
    out.push(level > ON ? (LAMPS.has(kind) && !aloud ? t("켜짐, 밝기 {n}%", { n: pct(level) }) : t("켜짐")) : t("꺼짐"));
  } else if (v?.lcd) {
    const text = lcdText(v.lcd).trim().replace(/\s+/g, " ");
    out.push(text ? t("화면: {text}", { text }) : t("화면이 비어 있음"));
  } else if (v?.digits) {
    const text = digitsText(v.digits).trim();
    out.push(text ? t("화면: {text}", { text }) : t("화면이 비어 있음"));
  } else if (v?.screen !== undefined) out.push(litPixels(v.screen) ? aloud ? t("그림이나 글자가 나와 있음") : t("그림이나 글자가 나와 있음 (켜진 점 {n}개)", { n: litPixels(v.screen) }) : t("화면이 비어 있음"));
  else if (v?.tft) out.push(v.tft.lit ? t("화면 켜짐 (무엇이 그려졌는지는 글로 알려 줄 수 없습니다)") : t("화면 꺼짐"));
  else if (v?.rpm !== undefined) out.push(Math.abs(v.rpm) >= 1 ? aloud ? t("도는 중") : t("회전 {n} rpm", { n: Math.round(v.rpm) }) : t("멈춤"));
  else if (v?.robot && !aloud) out.push(t("앞 물체까지 {cm} cm, 방향 {deg}°", { cm: Math.round(v.robot.range), deg: Math.round(v.robot.heading) }));
  if (kind === "hc05") out.push((HC05[v?.text ?? "off"] ?? HC05.off)());
  else if (kind === "pir") out.push((PIR[v?.text ?? "off"] ?? PIR.off)());
  else if (kind === "rfid-rc522") out.push(TAGS.find((x) => x.n === Number(props.card))?.label ?? t("카드 없음"));
  else if (v?.text && PLAIN.has(kind) && !(aloud && kind === "can-mcp2515")) out.push(aloud && kind === "rtc-ds3231" ? v.text.slice(0, -3) : v.text);
  const holds = HOLDS[kind];
  if (holds) out.push(holds.say(v?.value ?? Number(props[holds.prop] ?? 0)));
  if (kind === "reed-switch") out.push(Number(props.open) ? t("문이 열림") : t("문이 닫힘"));
  else for (const [key, r] of Object.entries(ranges ?? {})) if (props[key] !== undefined && key !== holds?.prop && !(kind === "pir" && key === "motion")) out.push(`${r.label} ${+Number(props[key]).toFixed(2)} ${r.unit}`.trim());
  return out.length ? out.join(", ") : null;
}
