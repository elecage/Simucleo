// Goals a teacher words ("LED가 1초마다 한 번 깜빡임", "온도가 30 °C일 때 …"):
// what is judged, when, and that a link cannot bring in anything else.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { gradeMs, lessonPlan, literal, literalOf, ON, Recording, type FrameLike } from "../src/lessons/behaviour.ts";
import type { BehaviourCheck, Lesson } from "../src/lessons/types.ts";
import { validateLesson } from "../src/lessons/validate.ts";
import { QUANTITIES, SWITCHES, whenError, whenSaid } from "../src/lessons/when.ts";
import type { PinRef, Project } from "../src/editor/model.ts";
import type { Challenge } from "../src/phone/challenges.ts";
import { readTask, type TaskGoal } from "../src/share/task.ts";

const m = await loadAppModel();
const KINDS = new Set(Object.keys(m.PART_BY_KIND));
const circuit = (...kinds: string[]): Project => kinds.reduce((p, k) => m.addWired(p, k)!.project, m.defaultProject());
const devices = (p: Project) => m.devicesOf(m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: PinRef[]) => ({ pins }))));
type Part = FrameLike["parts"][number];
/** The run of a goal, with a program as a function of the time and what the grader does. */
function tried(p: Project, check: BehaviourCheck, program: (t: number, down: Set<string>, props: Record<string, Record<string, number>>) => { parts?: Partial<Part>[]; say?: string }): string | null {
  const [c]: Challenge[] = m.challengesOf([m.ownGoal(check)], devices(p), p.parts);
  assert.ok(c, "can be tried");
  const rec = new Recording();
  const [down, props] = [new Set<string>(), {} as Record<string, Record<string, number>>];
  const acts = [...c.acts].sort((a, b) => a.at - b.at);
  for (let at = 0; at <= c.ms; at += 17) {
    const { parts = [], say = "" } = program(at, down, props);
    rec.add({ timeMs: 5000 + at, stopped: null, pins: [], parts: parts as Part[], circuitWarnings: [], probes: [] }, say);
    while (acts.length && acts[0].at <= at) {
      const a = acts.shift()!;
      if ("set" in a) props[a.set] = { ...props[a.set], ...a.props };
      else if (a.down) down.add(a.press);
      else down.delete(a.press);
    }
  }
  assert.equal(acts.filter((a) => "press" in a).length, 0, "let go at the end");
  return c.judge([], "", rec);
}
const lamp = circuit("tact-switch", "led-5mm");
const led = lamp.parts.find((p) => p.kind === "led-5mm")!.id;
const sw = lamp.parts.find((p) => p.kind === "tact-switch")!.id;
const lit = (brightness: number) => ({ parts: [{ id: led, brightness: [brightness] }] });
const every = (ms: number) => (at: number) => lit(at % ms < ms / 2 ? 0.8 : 0);

test("once a second, and nothing else", () => {
  const goal: BehaviourCheck = { type: "blink", kind: "led-5mm", ms: 1000 };
  assert.equal(tried(lamp, goal, every(1000)), null);
  assert.equal(tried(lamp, goal, every(1050)), null, "about");
  assert.match(tried(lamp, goal, every(500))!, /0\.5초마다/);
  assert.match(tried(lamp, goal, every(2000))!, /2초마다 한 번 켜졌/);
  assert.match(tried(lamp, goal, () => lit(0))!, /한 번도 켜지지/);
  assert.match(tried(lamp, goal, () => lit(1))!, /켜진 채로/);
  assert.match(tried(lamp, goal, (at) => lit([0, 200, 1000, 1100, 2000, 2700, 3000].some((x) => at >= x && at < x + 60) ? 1 : 0))!, /고르지/);
  // Fast and slow ones are told apart as well.
  for (const ms of [200, 5000]) {
    assert.equal(tried(lamp, { ...goal, ms }, every(ms)), null, String(ms));
    assert.notEqual(tried(lamp, { ...goal, ms }, every(ms * 1.3)), null, String(ms));
  }
});

test("on, off, and so bright", () => {
  const on: BehaviourCheck = { type: "level", kind: "led-5mm", min: ON };
  assert.equal(tried(lamp, on, (at) => lit(at > 300 ? 0.5 : 0)), null, "after the start-up");
  assert.match(tried(lamp, on, every(500))!, /켜졌다 꺼졌다/);
  assert.match(tried(lamp, on, () => lit(0))!, /꺼져 있었/);
  assert.equal(tried(lamp, { type: "level", kind: "led-5mm", max: ON }, () => lit(0)), null);
  const half: BehaviourCheck = { type: "level", kind: "led-5mm", min: 0.4, max: 0.6 };
  assert.equal(tried(lamp, half, () => lit(0.55)), null);
  assert.match(tried(lamp, half, () => lit(0.9))!, /90%.*40%–60%/);
  assert.notEqual(tried(lamp, half, every(100)), null, "a blinking one is not half as bright");
});

test("while an input is as said", () => {
  const on: BehaviourCheck = { type: "level", kind: "led-5mm", min: ON, when: { kind: "tact-switch", how: "on" } };
  const off: BehaviourCheck = { type: "level", kind: "led-5mm", max: ON, when: { kind: "tact-switch", how: "off" } };
  const follows = (_: number, down: Set<string>) => lit(down.has(sw) ? 1 : 0);
  assert.equal(tried(lamp, on, follows), null);
  assert.equal(tried(lamp, off, follows), null);
  assert.notEqual(tried(lamp, on, () => lit(0)), null);
  assert.notEqual(tried(lamp, off, () => lit(1)), null);
  // Pressed once: it stays on, or does not.
  const tap: BehaviourCheck = { ...on, when: { kind: "tact-switch", how: "tap" } };
  let kept = false;
  assert.equal(tried(lamp, tap, (_, down) => lit((kept ||= down.has(sw)) ? 1 : 0)), null);
  assert.notEqual(tried(lamp, tap, follows), null);
  // What is printed as it is pressed is of that time; what was printed before is not.
  const says: BehaviourCheck = { type: "console", pattern: literal("눌림?"), when: { kind: "B1", how: "on" } };
  let was = false;
  assert.equal(tried(lamp, says, (_, down) => ({ say: down.has("B1") !== was && (was = !was) ? "눌림?\r\n" : "" })), null);
  assert.notEqual(tried(lamp, says, (at) => ({ say: at < 100 ? "눌림?\r\n" : "" })), null);
  // A sensor at a value, and back where it was.
  const warm = circuit("temp-sensor", "led-5mm");
  const [bulb, sensor] = ["led-5mm", "temp-sensor"].map((k) => warm.parts.find((p) => p.kind === k)!.id);
  const hot: BehaviourCheck = { type: "level", kind: "led-5mm", min: ON, when: { kind: "temp-sensor", prop: "temp", value: 31 } };
  assert.equal(tried(warm, hot, (_, __, props) => ({ parts: [{ id: bulb, brightness: [(props[sensor]?.temp ?? 25) > 30 ? 1 : 0] }] })), null);
  assert.equal(whenSaid(hot.when!), "온도가 31 °C일 때");
});

test("a part that is not wired yet, a colour that is not there", () => {
  const goal = m.ownGoal({ type: "blink", kind: "led-5mm", ms: 1000 });
  assert.equal(m.challengesOf([goal], devices({ ...lamp, wires: [] }), lamp.parts).length, 0);
  assert.equal(m.challengesOf([m.ownGoal({ type: "blink", kind: "led-5mm", color: "blue", ms: 1000 })], devices(lamp), lamp.parts).length, 0);
  assert.equal(m.challengesOf([m.ownGoal({ type: "console", pattern: "a", when: { kind: "pir", how: "on" } })], devices(lamp), lamp.parts).length, 0);
  assert.equal(m.challengesOf([m.ownGoal({ type: "console", pattern: "a", when: { kind: "B1", how: "on" } })], devices(lamp), lamp.parts).length, 1);
});

const lesson = (checks: BehaviourCheck[], more: Partial<Lesson> = {}): Lesson => ({ id: "x", order: 1, title: "x", level: "x", goal: "x", start: "empty", steps: [{ title: "x", text: "x", checks }], ...more });

test("in a lesson each `when` has its own part of the run", () => {
  const base: BehaviourCheck = { type: "console", pattern: "a" };
  const at = (how: "on" | "off" | "tap", min = ON): BehaviourCheck => ({ type: "level", kind: "led-5mm", min, when: { kind: "tact-switch", how } });
  assert.equal(gradeMs(lesson([base])), 2000, "as before without one");
  const checks = [at("tap"), base, at("on"), at("on", 0.5), at("off"), { type: "blink", kind: "led-5mm", ms: 1000, when: { kind: "dht", prop: "temp", value: 40 } } as BehaviourCheck];
  const plan = lessonPlan(lesson(checks), () => 25);
  const spans = checks.map((c) => plan.span(c)!);
  assert.deepEqual(spans[1], [0, 2000]);
  assert.deepEqual(spans[2], spans[3], "asked together");
  const order = [spans[1], spans[4], spans[5], spans[2], spans[0]];
  for (const [i, s] of order.entries()) assert.ok(s[0] < s[1] && (!i || s[0] >= order[i - 1][1]), JSON.stringify(order));
  assert.ok(plan.ms >= order[4][1]);
  assert.deepEqual(plan.stimuli.flatMap((s) => ("set" in s ? [s.set.value] : [])), [40, 25], "and put back");
  // Those of every kind of input are said and planned.
  for (const [kind, s] of Object.entries(SWITCHES)) for (const how of Object.keys(s.said)) assert.ok(!whenError({ kind, how }) && whenSaid({ kind, how: how as "on" }).length > 3);
  for (const [kind, list] of Object.entries(QUANTITIES))
    for (const q of list) {
      assert.equal(whenError({ kind, prop: q.prop, value: q.start }), null);
      const range = m.PART_BY_KIND[kind].ranges[q.prop];
      assert.ok(q.min >= range.min && q.max <= range.max, `${kind} ${q.prop} can be put there`);
      assert.doesNotMatch(whenSaid({ kind, prop: q.prop, value: q.start }), /undefined|NaN|\{/);
    }
});

test("a pattern that is a plain text is said as one", () => {
  for (const text of ["hello", "a.b", "x = (3)", "1/2 [°C] \\ $"]) {
    assert.equal(literalOf(literal(text)), text);
    assert.match(text, new RegExp(`^${literal(text)}$`));
  }
  for (const pattern of ["h.llo", "(a+)+$", "\\d+", "a|b"]) assert.equal(literalOf(pattern), null, pattern);
});

test("a goal from a link is one the form can make, or none", () => {
  const read = (check: unknown) => readTask({ id: "a", title: "x", note: "", goals: [{ id: "own1", title: "t", goal: "", check }], wiring: [] }, KINDS)?.goals[0];
  const good: BehaviourCheck[] = [
    { type: "blink", kind: "led-5mm", ms: 1000 },
    { type: "level", kind: "servo", min: 80, max: 100, when: { kind: "potentiometer", value: 0.5 } },
    { type: "console", pattern: "a\\.b", count: 3 },
    { type: "motion", kind: "servo", field: "angle", minSpread: 45 },
    { type: "display", kind: "lcd-i2c", text: "25" },
  ];
  for (const c of good) assert.deepEqual(read(c)?.check, c, JSON.stringify(c));
  const bad: unknown[] = [
    null, 4, "blink", {}, { type: "running" }, { type: "part", kind: "led-5mm" },
    { type: "blink", kind: "led-5mm", ms: 1 }, { type: "blink", kind: "led-5mm", ms: 1e9 }, { type: "blink", kind: "resistor", ms: 1000 }, { type: "blink", kind: "constructor", ms: 1000 },
    { type: "level", kind: "led-5mm" }, { type: "console", pattern: "(a+)+$" }, { type: "console", pattern: "a".repeat(300) }, { type: "console", pattern: "a", count: 1e9 },
    { type: "console", pattern: "a", when: { kind: "toString", how: "on" } }, { type: "console", pattern: "a", when: { kind: "tact-switch", how: "constructor" } }, { type: "console", pattern: "a", when: { kind: "ldr", value: "9" } }, { type: "console", pattern: "a", when: { kind: "ldr", value: 1e9 } },
  ];
  for (const c of bad) assert.equal(read(c), undefined, JSON.stringify(c));
  const goal: TaskGoal = m.ownGoal(good[0]);
  assert.match(goal.id, /^[a-z0-9]{1,20}$/);
  assert.equal(goal.title, "LED가 1초마다 한 번 깜빡임");
  assert.ok(validateLesson(lesson([{ type: "blink", kind: "led-5mm" } as BehaviourCheck]), KINDS).length, "said to a lesson's author too");
});
