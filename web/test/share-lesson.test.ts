// Links for a lesson and for a teacher's reply: what comes out of one, and
// where a lesson goes in the list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { placeLesson, stamped } from "../src/lessons/mine.ts";
import type { Lesson } from "../src/lessons/types.ts";
import { decodeShare, encodeShare } from "../src/share/link.ts";
import { about, readReply, type Reply } from "../src/share/reply.ts";

const CATALOG = Object.fromEntries(["nucleo-f401re", "breadboard", "led-5mm", "resistor", "tact-switch"].map((k) => [k, { defaultProps: {} }])) as never;
const project = { parts: [], wires: [] } as never;
const lesson: Lesson = { id: "lesson-abc", order: 200, title: "전등", level: "초급", goal: "켜기", start: "empty", steps: [{ title: "하나", text: "**켜기**", checks: [{ type: "blink", kind: "led-5mm", ms: 1000 }] }] };
const reply: Reply = { to: "task-1", startedAt: "2026-01-02T03:04:05.000Z", title: "전등", student: "김하나", text: "잘했어요", at: "2026-01-03T00:00:00.000Z" };
const through = async (x: object) => decodeShare((await encodeShare({ project, ...x } as never)).fragment, CATALOG);

test("a lesson and a reply come out of a link as they went in", async () => {
  assert.deepEqual((await through({ made: lesson })).made, lesson);
  assert.deepEqual((await through({ reply })).reply, reply);
  const plain = await through({});
  assert.ok(!plain.made && !plain.reply);
});

test("a broken one is refused with a reason", async () => {
  for (const made of [null, 3, {}, { ...lesson, steps: [] }, { ...lesson, id: "../x" }, { ...lesson, id: "a".repeat(200) }, { ...lesson, steps: [{ title: "x", text: "x", checks: [{ type: "part", kind: "constructor" }] }] }])
    await assert.rejects(through({ made: made ?? "none" }), /레슨을 읽지 못했습니다/, JSON.stringify(made));
  for (const bad of [{ ...reply, text: " " }, { ...reply, to: "" }, { ...reply, to: "a b" }, { ...reply, at: "?" }, "x"]) await assert.rejects(through({ reply: bad }), /답장을 읽지 못했습니다/);
  assert.equal(readReply({ ...reply, text: "x".repeat(9999) })!.text.length, 1000);
  assert.equal(readReply({ ...reply, student: { a: 1 } })!.student, "");
});

test("replies of one piece of work, the last first", () => {
  const later = { ...reply, at: "2026-01-04T00:00:00.000Z" };
  assert.deepEqual(about([reply, { ...reply, startedAt: "x" }, later, { ...reply, to: "other" }], reply.to, reply.startedAt), [later, reply]);
});

test("a lesson takes the place of its earlier version, never of another's", () => {
  const free = () => false;
  assert.equal(placeLesson([], lesson, free).is, "new");
  assert.equal(placeLesson([{ ...lesson }], lesson, free).is, "same");
  const renamed = { ...lesson, title: "새 이름" };
  assert.deepEqual(placeLesson([lesson], renamed, free), { lesson: renamed, is: "changed" });
  // The PC's editor numbers its lessons: the same id from two teachers.
  const [a, b] = [{ ...lesson, id: "my-lesson-1" }, { ...lesson, id: "my-lesson-1", title: "다른 것" }];
  const placed = placeLesson([a], b, free);
  assert.ok(placed.is === "new" && placed.lesson.id !== a.id);
  assert.equal(placeLesson([a, placed.lesson], b, free).is, "same");
  assert.equal(placeLesson([a, placed.lesson], { ...b, goal: "고침" }, free).is, "changed");
  // Nor of one that comes with the app.
  // An old link does not go over what was changed since.
  const v1 = stamped([], lesson, "2026-01-01T00:00:00.000Z");
  const v2 = stamped([v1], { ...v1, goal: "더 고침" }, "2026-01-02T00:00:00.000Z");
  assert.equal(placeLesson([v2], v1, free).is, "older");
  assert.equal(placeLesson([v2], lesson, free).is, "older", "made before there were times");
  assert.equal(placeLesson([v1], v2, free).is, "changed");
  assert.equal(placeLesson([v1], { ...v1, changed: "2026-03-01T00:00:00.000Z" }, free).is, "same");
  assert.equal(stamped([v2], { ...v2 }, "2026-04-01T00:00:00.000Z").changed, v2.changed, "saved again as it is");
  assert.notEqual(placeLesson([], lesson, () => true).lesson.id, lesson.id);
});
