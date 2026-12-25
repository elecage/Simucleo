// "과제": a task goes through a link unharmed, a forged one is cut down to
// what is known, and what a student sends back is read by the teacher's table.
import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { seal } from "../src/lessons/integrity.ts";
import { entryKey, lessonCell, mergeResults, parseResults } from "../src/lessons/teacher.ts";
import { decodeShare, encodeShare } from "../src/share/link.ts";
import { readTask, taskResults, type Task } from "../src/share/task.ts";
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
    const file = await seal(taskResults(work, w, done, name, at(n)));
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
