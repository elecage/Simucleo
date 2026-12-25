// "과제": a task goes through a link unharmed, a forged one is cut down to
// what is known, and what a student sends back is read by the teacher's table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { seal } from "../src/lessons/integrity.ts";
import { entryKey, lessonCell, mergeResults, parseResults, tableCsv, tableRows } from "../src/lessons/teacher.ts";
import { decodeShare, encodeShare } from "../src/share/link.ts";
import type { Handed, Kept } from "../src/phone/results.ts";
import { changedSince, readTask, stateOf, taskResults, type Task } from "../src/share/task.ts";
import type { PinRef, Project } from "../src/editor/model.ts";

const m = await loadAppModel();
const KINDS = new Set(Object.keys(m.PART_BY_KIND));
const circuit = (...kinds: string[]): Project => kinds.reduce((p, k) => m.addWired(p, k)!.project, m.defaultProject());
const devices = (p: Project) => m.devicesOf(m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: PinRef[]) => ({ pins }))));
const lamp = circuit("tact-switch", "led-5mm");
const TASK: Task = {
  id: "task-0a1b2c3d",
  title: "버튼 전등",
  note: "두 줄\n설명",
  goals: m.challengesFor(devices(lamp)).slice(0, 2).map(({ id, title, goal }: Task["goals"][number]) => ({ id, title, goal })),
  wiring: m.checksFromWiring(m.context(lamp)),
};

test("a task goes through a link as it is", async () => {
  assert.ok(TASK.goals.length === 2 && TASK.wiring.length > 1);
  const { fragment } = await encodeShare({ project: { ...lamp, wires: [] }, name: TASK.title, strip: "none", task: TASK });
  const got = await decodeShare(fragment, m.PART_BY_KIND);
  assert.deepEqual(got.task, TASK);
  assert.equal(got.loaded.project.wires.length, 0);
  assert.equal((await decodeShare((await encodeShare({ project: lamp, name: "x", strip: "none" })).fragment, m.PART_BY_KIND)).task, undefined);
});

test("the wiring asked for is that of the circuit, and of no circuit without its wires", () => {
  const passing = (p: Project) => TASK.wiring.filter((c) => m.evaluateWiring(c, m.context(p)).pass).length;
  assert.equal(passing(lamp), TASK.wiring.length);
  assert.ok(passing({ ...lamp, wires: [] }) < TASK.wiring.length);
  assert.equal(passing(m.defaultProject()), 0);
});

test("what a link says is not trusted", () => {
  for (const bad of [null, 3, [], {}, { ...TASK, id: "../x" }, { ...TASK, id: 5 }, { ...TASK, goals: [], wiring: [] }, { ...TASK, goals: "a", wiring: { length: 3 } }]) assert.equal(readTask(bad, KINDS), undefined, JSON.stringify(bad));
  const got = readTask(
    {
      id: "a",
      title: "x".repeat(999),
      note: { toString: "no" },
      goals: [null, { id: "b1" }, { id: "b1", title: "twice" }, { id: "<img>" }, { id: "hold", title: 7, goal: "g".repeat(9999) }],
      wiring: [null, 4, { type: "eval" }, { type: "part", kind: "no-such-part" }, { type: "period", ms: 3 }, TASK.wiring[0]],
      more: 1,
    },
    KINDS,
  )!;
  assert.deepEqual(Object.keys(got).sort(), ["goals", "id", "note", "title", "wiring"]);
  assert.equal(got.title.length, 60);
  assert.equal(got.note, "");
  assert.deepEqual(got.goals.map((g) => g.id), ["b1", "hold"]);
  assert.equal(got.goals[1].title, "");
  assert.equal(got.goals[1].goal.length, 400);
  assert.deepEqual(got.wiring, [TASK.wiring[0]]);
});

test("the results are read by the teacher's table", async () => {
  const wiring = TASK.wiring.map((_, i) => ({ label: `선 ${i}`, pass: i > 0, hint: "이으세요" }));
  const at = (n: number) => `2026-12-25T0${n}:00:00.000Z`;
  const work = { task: TASK, startedAt: at(1), attempts: 3 };
  const send = async (name: string, w: typeof wiring, done: string[], n: number) => {
    const file = await seal(taskResults(work, w, done, [], name, at(n)));
    const { fragment } = await encodeShare({ project: lamp, name: "x", strip: "none", result: file });
    return (await decodeShare(fragment, m.PART_BY_KIND)).result!;
  };
  const first = await send(" 김하나 ", wiring, [TASK.goals[0].id], 2);
  const all = wiring.map((c) => ({ ...c, pass: true }));
  const last = await send("김하나", all, TASK.goals.map((g) => g.id), 3);
  const other = await send("이두리", wiring, [], 4);
  assert.deepEqual([first, last, other].map((r) => r.integrity), ["verified", "verified", "verified"]);
  const table = mergeResults([last, first, other]);
  assert.deepEqual(table.students, ["김하나", "이두리"]);
  assert.deepEqual(table.lessons.map((l) => [l.id, l.title, l.steps.map((s) => s.title)]), [[TASK.id, TASK.title, ["배선", "목표"]]]);
  const one = lessonCell(table.entries[entryKey("김하나", TASK.id)]);
  assert.ok(one.completed && one.passed === one.total && one.attempts === 3);
  const two = lessonCell(table.entries[entryKey("이두리", TASK.id)]);
  assert.equal(two.completed, false);
  assert.deepEqual([two.passed, two.total], [TASK.wiring.length - 1, TASK.wiring.length + 2]);
  // Changed by hand: found out.
  const text = JSON.stringify(first.file).replaceAll('"pass":false', '"pass":true');
  assert.equal((await parseResults("x", text))[0].integrity, "tampered");
});

test("a goal reached with other code than now is said to be so", () => {
  const code = (text: string) => ({ template: "hal" as const, files: [{ path: "main.c", text }], active: "main.c" });
  const then = { ...lamp, code: code("a") };
  const work = { task: TASK, startedAt: "", attempts: 1, reached: { [TASK.goals[0].id]: stateOf(then) } };
  const done = [TASK.goals[0].id];
  assert.deepEqual(changedSince(work, done, then, done), []);
  // A knob that is turned or a part that is moved is no change.
  assert.deepEqual(changedSince(work, done, { ...then, parts: then.parts.map((p) => ({ ...p, x: p.x + 1, props: { ...p.props, position: 1 } })) }, done), []);
  assert.deepEqual(changedSince(work, done, { ...then, code: code("b") }, done), done);
  assert.deepEqual(changedSince(work, done, { ...then, wires: then.wires.slice(1) }, done), done);
  // A resistor of another value is; and trying again in vain is told whatever the cause.
  assert.deepEqual(changedSince(work, done, { ...then, parts: then.parts.map((p) => (p.kind === "resistor" ? { ...p, props: { ohms: "1000000" } } : p)) }, done), done);
  assert.deepEqual(changedSince({ ...work, reached: { [done[0]]: "" } }, done, then, done), done);
  // A part that has come off its wires.
  assert.deepEqual(changedSince(work, done, then, []), done);
  const goal = taskResults(work, [], done, done, "a", "").lessons[0].checks[0];
  assert.ok(goal.pass && goal.changed);
  const table = mergeResults([{ source: "x", kind: "json", integrity: "verified", file: taskResults(work, [], TASK.goals.map((g) => g.id), done, "a", "") }]);
  assert.match(tableCsv(table, tableRows(table)), /pass \(통과한 뒤 고침\)/);
});

test("two students of one name do not hide each other", () => {
  const hand = (name: string, startedAt: string, done: string[], now: string): Kept => ({ link: now, result: { source: "x", kind: "json", integrity: "verified", file: taskResults({ task: TASK, startedAt, attempts: 1 }, [], done, [], name, now) } });
  const all = TASK.goals.map((g) => g.id);
  const got: Handed[] = m.handedIn([hand("김하나", "1", [], "a"), hand("김하나", "2", [], "b"), hand("김하나 ", "1", all, "c"), hand("김하나", "2", [], "d"), hand("이두리", "3", [], "e")]);
  assert.deepEqual(got.map((h) => [h.student, h.twin]), [["김하나", true], ["김하나 (2)", true], ["김하나", true], ["김하나 (2)", true], ["이두리", false]]);
  assert.deepEqual(m.ofStudent(got, TASK.id, "김하나").map((h: Handed) => h.link), ["c", "a"]);
  const table = mergeResults(got.map((h) => h.result));
  assert.equal(lessonCell(table.entries[entryKey("김하나", TASK.id)]).completed, true);
  assert.equal(lessonCell(table.entries[entryKey("김하나 (2)", TASK.id)]).completed, false);
});

test("pins by the names on the board", () => {
  assert.equal(m.onBoard("PA8 → 저항, PC1 (A4)에, PB13"), "D7 → 저항, A4에, PB13");
});
