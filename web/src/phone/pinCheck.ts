// The pins the code uses against the pins the parts are on (kit.h code: its
// pins have the names printed on the board).
import { maskC } from "../code/cscan";
import { t } from "../i18n";
import type { Device } from "./snippets";

export interface PinIssue {
  key: string;
  say: string;
  /** The pin's name, wherever the code has it. */
  fix?: { from: string; to: string; /** And the other way round. */ swap?: boolean };
}

type Role = "out" | "in" | "analog";
/** One wire to the board decides these: the pin, and what the calls on it are. */
const SIGNAL: Record<string, [pin: string | null, role: Role]> = {
  "led-5mm": ["A", "out"],
  "buzzer-passive": ["+", "out"],
  servo: ["SIG", "out"],
  relay: ["IN", "out"],
  "tact-switch": [null, "in"],
  "touch-ttp223": [null, "in"],
  pir: [null, "in"],
  "ir-obstacle": [null, "in"],
  dht: ["DATA", "in"],
  potentiometer: ["W", "analog"],
  ldr: [null, "analog"],
  "temp-sensor": ["OUT", "analog"],
  "soil-moisture": ["AO", "analog"],
};
/** The drivers of kit.h with pins of their own. */
const FIXED: Record<string, [calls: RegExp, pins: Record<string, string>]> = {
  "neopixel-ring": [/\bpixels?_\w+\s*\(/, { DIN: "D5" }],
  "oled-ssd1306": [/\boled_\w+\s*\(/, { SCL: "D15", SDA: "D14" }],
  "lcd-i2c": [/\blcd_\w+\s*\(/, { SCL: "D15", SDA: "D14" }],
};
// (Its pin, or the name the program gives it.)
const CALLS: [RegExp, Role][] = [
  [/\b(?:pin_out|pin_write|pin_toggle|pwm_init|pwm_write|servo_init|servo_write|tone|beep)\s*\(\s*(\w+)/g, "out"],
  [/\b(?:pin_in|pin_in_pullup|pin_read|on_edge|dht22_read)\s*\(\s*(\w+)/g, "in"],
  [/\bButton\s+\w+(?:\s*\[\s*\w*\s*\])?\s*=\s*\{[^;]*?\b([AD]\d+)\b/g, "in"],
  [/\b(?:adc_read|adc_volts)\s*\(\s*(\w+)/g, "analog"],
];
const NAMED = /#\s*define\s+(\w+)\s+([AD]\d+)\b|\bPin\s+(\w+)\s*=\s*([AD]\d+)\b/g;

export function pinCheck(text: string, devices: Device[]): PinIssue[] {
  if (!/#\s*include\s+"kit\.h"/.test(text)) return [];
  const code = maskC(text, { preprocessor: false });
  const used = new Set([...code.matchAll(/\b[AD]\d+\b/g)].map((m) => m[0]));
  const wired = new Set(devices.flatMap((d) => Object.values(d.pins)));
  const out: PinIssue[] = [];
  /** Pins the code works with that nothing is on. */
  const lost = new Map<string, Role>();
  /** What the code does with each pin. */
  const does = new Map<string, Set<Role>>();
  const names = new Map([...code.matchAll(NAMED)].map((m) => [m[1] ?? m[3], m[2] ?? m[4]]));
  for (const [re, role] of CALLS)
    for (const m of code.matchAll(re)) {
      const pin = names.get(m[1]) ?? m[1];
      if (!/^[AD]\d+$/.test(pin)) continue;
      does.set(pin, (does.get(pin) ?? new Set()).add(role));
      // (D13 is the board's own LED.)
      if (!wired.has(pin) && !(pin === "D13" && role === "out")) lost.set(pin, role);
    }
  // A program that works out its pins, or talks to any I2C part, may use what it does not name.
  const computes = /\(\s*Pin\s*\)/.test(code);
  const anyI2c = /\bi2c_\w+\s*\(/.test(code);
  /** On a pin the code uses the other way: an output read, an input driven. */
  const crossed: { d: Device; pin: string; out: boolean }[] = [];
  for (const d of devices) {
    const fixed = FIXED[d.kind];
    if (fixed) {
      const wrong = Object.entries(fixed[1]).filter(([p, at]) => d.pins[p] !== at);
      if (wrong.length) out.push({ key: `fixed.${d.part}`, say: t("{name}: {pins}에 이어야 합니다. kit.h는 이 부품에 다른 핀을 쓰지 못합니다.", { name: d.name, pins: wrong.map(([p, at]) => `${p} → ${at}`).join(", ") }) });
      else if (!fixed[0].test(code) && !(anyI2c && "SDA" in fixed[1])) out.push({ key: `none.${d.part}`, say: t("{name|을/를} 쓰는 코드가 없습니다. ＋ 조각에서 넣으세요.", { name: d.name }) });
      continue;
    }
    const s = SIGNAL[d.kind];
    if (!s) continue;
    const pin = s[0] ? d.pins[s[0]] : Object.values(d.pins)[0];
    if (!pin) continue;
    if (s[1] === "analog" && !/^A[0-5]$/.test(pin)) {
      out.push({ key: `analog.${d.part}`, say: t("{name|은/는} 전압을 재는 핀(A0–A5)에 이어야 합니다. 지금은 {pin}입니다.", { name: d.name, pin }) });
      continue;
    }
    if (used.has(pin)) {
      const is = does.get(pin);
      if (is && (s[1] === "out") !== is.has("out")) crossed.push({ d, pin, out: s[1] === "out" });
      continue;
    }
    const from = [...lost].find(([, role]) => role === s[1])?.[0];
    if (from) {
      lost.delete(from);
      out.push({ key: `pin.${d.part}`, say: t("{name|은/는} {pin}에 이어져 있는데 코드는 {from|을/를} 씁니다.", { name: d.name, pin, from }), fix: { from, to: pin } });
    } else if (!computes) out.push({ key: `none.${d.part}`, say: t("{pin}에 이은 {name|을/를} 쓰는 코드가 없습니다. ＋ 조각에서 넣으세요.", { name: d.name, pin }) });
  }
  while (crossed.length) {
    const a = crossed.shift()!;
    const i = crossed.findIndex((b) => b.out !== a.out);
    if (i >= 0) {
      const [b] = crossed.splice(i, 1);
      out.push({ key: `swap.${a.d.part}`, say: t("{a|와/과} {b}의 핀이 코드와 서로 바뀌었습니다 ({p}, {q}).", { a: a.d.name, b: b.d.name, p: a.pin, q: b.pin }), fix: { from: a.pin, to: b.pin, swap: true } });
    } else
      out.push({
        key: `use.${a.d.part}`,
        say: a.out ? t("{pin}에는 {name|이/가} 있는데 코드는 그 핀을 읽기만 합니다.", { name: a.d.name, pin: a.pin }) : t("{pin}에는 {name|이/가} 있는데 코드는 그 핀으로 신호를 내보냅니다.", { name: a.d.name, pin: a.pin }),
      });
  }
  for (const [pin] of lost) out.push({ key: `lost.${pin}`, say: t("코드가 쓰는 {pin}에 아무 부품도 이어져 있지 않습니다.", { pin }) });
  return out;
}

/** The changes that put one pin's name in place of another's (or exchange the two), comments too. */
export const renamePin = (text: string, { from, to, swap }: { from: string; to: string; swap?: boolean }) =>
  [...text.matchAll(new RegExp(String.raw`\b(?:${swap ? `${from}|${to}` : from})\b`, "g"))].map((m) => ({ from: m.index, to: m.index + m[0].length, insert: m[0] === from ? to : from }));
