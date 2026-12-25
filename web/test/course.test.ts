// "수업 묶음": out and back, from strangers, and into what is here already.
import { test } from "node:test";
import assert from "node:assert/strict";
import { courseFile, givenFor, isCourse, MAX_ITEMS, readCourse, settleCourse, stateOfItem, type Course, tellApart } from "../src/share/course.ts";
import { decodeShare, encodeShare } from "../src/share/link.ts";
import { merge, readBackup, writeBackup, type Entries } from "../src/share/backup.ts";
import type { Lesson } from "../src/lessons/types.ts";
import type { ProjectFile } from "../src/editor/projectFormat.ts";

const pins = [{ id: "A" }, { id: "K" }];
const CATALOG = { "nucleo-f401re": { pins }, "led-5mm": { pins } };
const lesson = (id: string, goal = "켭니다"): Lesson => ({ id, order: 200, title: "켜기", level: "초급", goal, start: "empty", steps: [{ title: "하나", text: "x", checks: [{ type: "part", kind: "led-5mm" }] }], changed: "2026-01-01T00:00:00.000Z" });
const project: ProjectFile = { format: "simucleo-project", version: 1, parts: [{ id: "led1", kind: "led-5mm", x: 1, y: 2, props: {} }], wires: [], firmware: { name: "x", data: "AAAA" }, code: { template: "hal", files: [{ path: "Src/main.c", text: "int main(void) {}" }], built: { key: "k" } as never } };
const task = { id: "task-a", title: "과제", note: "", goals: [{ id: "g1", title: "켜기", goal: "" }], wiring: [] };
const course: Course = { id: "course-a", title: "3주차", note: "천천히", items: [{ lesson: "led-on" }, { made: lesson("lesson-a") }, { task, project: givenFor(project) }], changed: "2026-01-02T00:00:00.000Z" };

test("a course travels by link and by file, without what was built", async () => {
  assert.ok(!JSON.stringify(course).includes("AAAA") && !JSON.stringify(course).includes("built"));
  const { fragment } = await encodeShare({ project: { parts: [], wires: [] }, course });
  assert.deepEqual((await decodeShare(fragment, CATALOG)).course, { course, bad: 0 });
  const raw = JSON.parse(courseFile(course));
  assert.ok(isCourse(raw));
  assert.deepEqual(readCourse(raw, CATALOG)!.course, course);
});

test("a stranger's course: the sound items only", async () => {
  const read = (items: unknown[]) => readCourse({ ...course, items }, CATALOG);
  assert.equal(read([null, { lesson: "../x" }, { made: { id: "x" } }, { task }, { task, project: { parts: 3 } }]), undefined);
  const r = read([{ lesson: "ok" }, { made: { ...lesson("a"), steps: [] } }])!;
  assert.deepEqual([r.course.items, r.bad], [[{ lesson: "ok" }], 1]);
  assert.equal(read(Array(200).fill({ lesson: "ok" }))!.course.items.length, MAX_ITEMS);
  assert.equal(readCourse({ ...course, id: "a b" }, CATALOG), undefined);
  assert.equal(givenFor({ ...project, firmware: { name: "x", example: "hal.elf" } }).firmware!.example, "hal.elf");
  assert.equal("firmware" in (read([{ task, project: { ...project, firmware: { name: "x", example: "../x.elf" } } }])!.course.items[0] as { project: object }).project, false);
  const { fragment } = await encodeShare({ project: { parts: [], wires: [] }, course: { ...course, items: [{ lesson: "../x" }] } });
  await assert.rejects(decodeShare(fragment, CATALOG), /수업 묶음/);
});

test("its lessons go among those that are here", () => {
  const free = (id: string) => id === "led-on";
  const fresh = settleCourse(course, [], free);
  assert.equal(fresh.lessons.length, 1);
  assert.deepEqual(settleCourse(course, fresh.lessons, free).lessons, fresh.lessons);
  const newer = { ...lesson("lesson-a", "고침"), changed: "2026-02-01T00:00:00.000Z" };
  const kept = settleCourse(course, [newer], free);
  assert.deepEqual(kept.lessons, [newer]);
  assert.deepEqual(kept.course.items[1], { made: newer });
  const moved = settleCourse({ ...course, items: [{ made: lesson("led-on") }] }, [], free);
  assert.notEqual(moved.lessons[0].id, "led-on");
  assert.equal((moved.course.items[0] as { made: Lesson }).made.id, moved.lessons[0].id, "it is found under its id here");
});

test("tasks of one name are told apart by what differs", () => {
  const as = (note: string, kinds: string[]) => ({ task: { ...task, note }, project: { ...project, parts: kinds.map((kind, i) => ({ id: `p${i}`, kind, x: 0, y: 0, props: {} })) } });
  const name = (k: string) => (k === "led" ? "LED" : k === "relay" ? "릴레이" : undefined);
  assert.deepEqual(tellApart([as("첫째", []), { lesson: "led-on" }], name), [null, null]);
  assert.deepEqual(tellApart([as("버튼으로\n켜기", []), as("빛으로", [])], name), ["버튼으로", "빛으로"]);
  assert.deepEqual(tellApart([as("", ["led"]), as("", ["led", "relay"])], name), ["LED", "LED, 릴레이"]);
  assert.deepEqual(tellApart([as("", ["led"]), as("", ["led"])], name), ["1번째", "2번째"]);
});

test("how far each is", () => {
  const p = { "led-on": { id: "led-on", title: "", startedAt: "x", completedAt: "y", attempts: 1, checks: {} }, "lesson-a": { id: "lesson-a", title: "", startedAt: "x", attempts: 0, checks: {} } };
  const states = (s: Parameters<typeof stateOfItem>[2]) => course.items.map((x) => stateOfItem(x, p, s));
  assert.deepEqual(states([]), ["done", "started", "new"]);
  assert.deepEqual(states([{ circuit: "a", task: "task-a", done: false }]), ["done", "started", "started"]);
  assert.deepEqual(states([{ circuit: "a", task: "task-a", done: false }, { circuit: "b", task: "task-a", done: true }]), ["done", "started", "done"]);
});

test("classes, courses and sent tasks are in a backup", async () => {
  const from: Entries = new Map<string, unknown>([
    ["rosters", [{ id: "r1", name: "2반", students: ["가", "나"] }]],
    ["courses", [{ course, own: true }]],
    ["tasks-sent", [{ task, project: JSON.stringify(givenFor(project)), at: 5 }]],
  ]);
  const back = await readBackup(writeBackup(from, "2026-01-05T00:00:00.000Z"), CATALOG);
  assert.deepEqual(Object.fromEntries(back.entries), Object.fromEntries(from));
  assert.equal(merge(from, back.entries).put.size, 0);
  const here: Entries = new Map<string, unknown>([
    ["rosters", [{ id: "r1", name: "2반", students: ["다"] }]],
    ["courses", [{ course: { ...course, title: "새것", changed: "2026-03-01T00:00:00.000Z" } }]],
    ["tasks-sent", []],
  ]);
  const { put } = merge(here, back.entries);
  assert.equal((put.get("rosters") as unknown[]).length, 2);
  assert.ok(!put.has("courses"), "the newer one stays");
  assert.equal((put.get("tasks-sent") as unknown[]).length, 1);
});
