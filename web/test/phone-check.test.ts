// The phone's check, speed and words for parts; and what the grader does
// during a run, with checks that look only at a time of it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateBehaviour, gradeMs, lessonPlan, Recording, type FrameLike } from "../src/lessons/behaviour.ts";
import { actError, actsFor, readAct, saidStimulus } from "../src/lessons/stimuli.ts";
import type { BehaviourCheck, Lesson, Stimulus } from "../src/lessons/types.ts";
import { validateLesson } from "../src/lessons/validate.ts";
import { whenError, whenSaid } from "../src/lessons/when.ts";
import { checkText, ITEMS } from "../src/phone/checkText.ts";
import { behindBy } from "../src/phone/speed.ts";
import { Blinks, isOn, stateWords } from "../src/phone/stateWords.ts";
import { nearestSize } from "../src/phone/textSize.ts";

const nameOf = (k: string) => ({ "led-5mm": "LED", dht: "DHT", "keypad-4x4": "키패드" })[k] ?? k;
const lesson = (checks: BehaviourCheck[], grade?: Lesson["grade"]): Lesson => ({ id: "x", title: "x", level: "입문", order: 1, goal: "g", start: "empty", steps: [{ title: "s", text: "b", checks }], ...(grade ? { grade } : {}) });

test("what the grader does comes out of the form as it went in, and is said", () => {
  const acts = actsFor(["tact-switch", "keypad-4x4", "dht", "potentiometer", "pir", "hc05"], nameOf);
  assert.equal(new Set(acts.map((a) => a.id)).size, acts.length);
  const v = { n: 0.4, text: "5" };
  for (const a of acts) {
    const n = a.quantity ? a.quantity.start * (a.quantity.scale ?? 1) : v.n;
    assert.equal(actError(a, 1000, { n, text: "5" }), null, a.id);
    const s = a.make(1000, { n, text: "5" });
    const back = readAct(s, acts);
    assert.equal(back?.act.id, a.id);
    assert.deepEqual(back!.act.make(1000, back!), s, a.id);
    assert.ok(saidStimulus(s, nameOf).startsWith("1초: "), saidStimulus(s, nameOf));
    assert.deepEqual(validateLesson(lesson([{ type: "running" }], { stimuli: [s] })), [], a.id);
  }
  assert.equal(saidStimulus({ at: 1500, press: "tact-switch", ms: 200 }, nameOf), "1.5초: 스위치 누르기 (0.2초 동안)");
  // What the form cannot show stays as it is.
  assert.equal(readAct({ at: 1, press: "keypad-4x4:5", ms: 900 }, acts), null);
  assert.equal(readAct({ at: 1, set: { kind: "robot-car", prop: "x", value: 3 } } as Stimulus, acts), null);
  const knob = acts.find((a) => a.id === "set:potentiometer:position")!;
  assert.deepEqual(knob.make(0, { n: 90, text: "" }), { at: 0, set: { kind: "potentiometer", prop: "position", value: 0.9 } });
  assert.match(actError(knob, 0, { n: 101, text: "" })!, /0에서 100/);
  assert.match(actError(acts[0], 61_000, v)!, /60초/);
  assert.match(actError(acts[0], Number.NaN, v)!, /60초/);
});

test("a check looks only at its time of the run", () => {
  const level = (from: number, to: number, max?: number): BehaviourCheck => ({ type: "level", kind: "led-5mm", ...(max === undefined ? { min: 0.05 } : { max }), when: { kind: "time", from, to } }) as BehaviourCheck;
  const [off, on] = [level(0, 900, 0.04), level(1200, 2500)];
  const l = lesson([off, on], { ms: 1000, stimuli: [{ at: 1000, press: "tact-switch" }] });
  assert.deepEqual(validateLesson(l), []);
  const plan = lessonPlan(l);
  assert.ok(plan.ms >= 2500 && gradeMs(l) >= 2500, "the run lasts until the end of it");
  assert.deepEqual(plan.span(on), [1200, 2500]);
  const run = (lit: (t: number) => boolean) => {
    const rec = new Recording();
    for (let at = 0; at <= plan.ms; at += 17) rec.add({ timeMs: 100 + at, stopped: null, pins: [], parts: [{ id: "a", brightness: [lit(at) ? 0.8 : 0] }] as FrameLike["parts"], circuitWarnings: [], probes: [] }, "");
    return [off, on].map((c) => evaluateBehaviour(c, rec.part(plan.span(c)!), (k: string) => (k === "led-5mm" ? ["a"] : []), nameOf).pass);
  };
  assert.deepEqual(run((t) => t > 1000), [true, true]);
  assert.deepEqual(run(() => true), [false, true]);
  assert.deepEqual(run(() => false), [true, false]);
  assert.equal(whenSaid(on.when!), "채점 1.2초에서 2.5초 사이에");
  for (const w of [{ from: 1 }, { from: 5, to: 50 }, { from: -1, to: 900 }, { from: 0, to: 60_001 }, { from: Number.NaN, to: 900 }]) assert.ok(whenError({ kind: "time", ...w }), JSON.stringify(w));
});

test("words on a display count at a set time only if they stay until it ends", () => {
  const on: BehaviourCheck = { type: "display", kind: "lcd-i2c", text: "ON", when: { kind: "time", from: 1000, to: 3000 } };
  const run = (text: (t: number) => string) => {
    const rec = new Recording();
    for (let at = 0; at <= 3200; at += 17) rec.add({ timeMs: at, stopped: null, pins: [], parts: [{ id: "a", lcd: { rows: [[...text(at)].map((c) => c.charCodeAt(0))] } }] as FrameLike["parts"], circuitWarnings: [], probes: [] }, "");
    return evaluateBehaviour(on, rec.part([1000, 3000]), () => ["a"], nameOf);
  };
  assert.equal(run((t) => (t > 1200 ? "ON" : "OFF")).pass, true);
  assert.equal(run((t) => (t < 1200 ? "ON" : "OFF")).pass, false, "what stood there before");
  assert.match(run((t) => (t > 1200 && t < 1400 ? "ON" : "OFF")).hint!, /끝날 때는 없었습니다.*OFF/, "only while it is pressed");
  assert.equal(run((t) => (t > 2980 ? "" : "ON")).pass, true, "being written anew");
});

test("parts in words", () => {
  assert.equal(stateWords("led-5mm", { brightness: 0.8, channels: [0.8] }, {}), "켜짐, 밝기 80%");
  assert.equal(stateWords("led-5mm", { brightness: 0, channels: [0] }, {}), "꺼짐");
  assert.equal(stateWords("servo", { angle: 44.6 }, {}), "각도 45°");
  assert.equal(stateWords("nucleo-f401re", { brightness: 1 }, {}), "초록 LED(LD2) 켜짐");
  assert.equal(stateWords("lcd-i2c", { lcd: { rows: [[72, 105, 32], [32]], cgram: [], backlight: true, blink: false } }, {}), "화면: Hi");
  // What is there now, not what it began with; and no codes of the simulator's own.
  const range = { level: { label: "처음 수위", unit: "%" } };
  assert.equal(stateWords("water-tank", { value: 64.7 }, { level: 20 }, range), "지금 수위 65%");
  assert.equal(stateWords("seven-segment", { channels: [1, 1, 1, 1, 1, 1, 0, 0] }, {}), "화면: 0");
  assert.equal(stateWords("max7219", { matrix: { rows: [3, 0, 255], intensity: [1] } }, {}), "그림이나 글자가 나와 있음 (켜진 점 10개)");
  assert.equal(stateWords("hc05", { text: "waiting" }, {}), "연결을 기다리는 중");
  assert.equal(stateWords("rfid-rc522", { text: "none" }, { card: 0 }), "카드 없음");
  assert.equal(stateWords("bldc-hall", { text: "101" }, {}), null);
  assert.equal(stateWords("stepper-nema17", { angle: 40, rpm: 194 }, {}), "회전 194 rpm");
  assert.equal(stateWords("stepper-nema17", { angle: 40, rpm: 0 }, {}, undefined, null, true), "멈춤");
  // Read aloud, what changes all the time is left out.
  const clock = (s: string) => stateWords("rtc-ds3231", { text: `2026-12-25 12:00:${s}` }, {}, undefined, null, true);
  assert.equal(clock("01"), clock("02"));
  assert.equal(stateWords("dht", {}, { temp: 25 }, { temp: { label: "온도", unit: "°C" } }), "온도 25 °C");
  // Read once a second, one that blinks once a second is always "on".
  const b = new Blinks();
  const lit = (t: number) => t % 1000 < 500;
  for (let at = 0; at <= 4000; at += 100) b.add("a", isOn("led-5mm", { brightness: lit(at) ? 1 : 0, channels: [lit(at) ? 1 : 0] })!, at);
  assert.equal(stateWords("led-5mm", { brightness: 1, channels: [1] }, {}, undefined, b.period("a")), "깜빡이는 중, 1초마다 한 번");
  for (let at = 4100; at <= 7000; at += 100) b.add("a", true, at);
  assert.equal(b.period("a"), null, "it stays on");
  assert.equal(stateWords("resistor", undefined, { ohms: 220 }), null);
});

test("the check's text, the speed and the size of the words", () => {
  const text = checkText({ speed: { ok: true, say: "넉넉합니다" }, mic: { ok: false, say: "허용 안 됨" }, tilt: { ok: null, say: "지금 1°" } }, { agent: "Browser/1", screen: "412×915", text: 1.2 });
  const lines = text.split("\n");
  assert.equal(lines.length, ITEMS.length + 3);
  assert.equal(lines[1], "✔ 시뮬레이션 속도: 넉넉합니다");
  assert.ok(lines.includes("✘ 마이크: 허용 안 됨") && lines.includes("– 카메라: 해 보지 않음") && lines.includes("– 기울이기: 지금 1°"));
  assert.match(text, /글자 크기 120%/);
  assert.equal(behindBy({ ratio: null, busy: 1 }), null);
  assert.equal(behindBy({ ratio: 0.98, busy: 0.9 }), null);
  assert.equal(behindBy({ ratio: 0.5, busy: 0.8 }), "drawing");
  assert.equal(behindBy({ ratio: 0.5, busy: 0.1 }), "computing");
  assert.deepEqual([0.9, 1.08, 1.12, 1.29, 1.31, 3].map(nearestSize), [1, 1, 1.2, 1.2, 1.4, 1.4]);
});
