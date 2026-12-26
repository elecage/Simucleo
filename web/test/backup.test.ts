// "백업": out to a file and back, over what is there already, and from a
// file somebody else made.
import { test } from "node:test";
import assert from "node:assert/strict";
import { belongs, counts, merge, readBackup, writeBackup, type Entries } from "../src/share/backup.ts";
import { resultsJson } from "../src/lessons/progress.ts";
import { seal } from "../src/lessons/integrity.ts";

const pins = [{ id: "A" }, { id: "K" }];
const CATALOG = { "nucleo-f401re": { pins }, "led-5mm": { pins } };
const project = (x: number) => JSON.stringify({ format: "simucleo-project", version: 1, parts: [{ id: "led1", kind: "led-5mm", x, y: 0, props: {} }], wires: [] });
const work = (x: number, more = {}) => ({ project: project(x), picks: {}, name: "전등", at: 1000 + x, ...more });
const lesson = (goal: string) => ({ id: "lesson-a", order: 200, title: "켜기", level: "초급", goal, start: "empty", steps: [{ title: "하나", text: "x", checks: [] }] });
const progress = (at: string) => ({ "led-on": { id: "led-on", title: "LED", startedAt: "2026-01-01T00:00:00.000Z", attempts: 1, gradedAt: at, checks: { "0.0": { step: 0, label: "a", pass: true, at } } } });
const result = async (student: string) => ({ link: "s1=abc", result: { source: "링크", kind: "json", integrity: "verified", file: await seal(resultsJson(progress("2026-01-02T00:00:00.000Z") as never, student, "2026-01-03T00:00:00.000Z")) } });
const reply = { to: "led-on", startedAt: "2026-01-01T00:00:00.000Z", title: "LED", student: "가", text: "좋아요", at: "2026-01-04T00:00:00.000Z" };
const all = async (): Promise<Entries> =>
  new Map<string, unknown>([
    ["phone:my:a1", work(1)],
    ["phone:lesson:led-on", { project: project(3), picks: { w1: "PA5" }, def: "abc" }],
    ["phone-real:my:a1", ["have:usb", "wire:bb:a1~mcu:D7"]],
    ["lessons:mine", [lesson("하나")]],
    ["lessons:progress", progress("2026-01-02T00:00:00.000Z")],
    ["lessons:student", "가"],
    ["phone-results", [await result("가")]],
    ["replies-sent", [reply]],
    ["lesson-circuit:lesson-a", "a1"],
  ]);

test("a lesson completed stays so, though begun again later elsewhere", () => {
  const p = (x: object) => new Map<string, unknown>([["lessons:progress", { "led-on": { id: "led-on", title: "", attempts: 1, checks: {}, ...x } }]]);
  const done = p({ startedAt: "2026-12-01T00:00:00.000Z", completedAt: "2026-12-01T01:00:00.000Z" });
  const begun = p({ startedAt: "2026-12-10T00:00:00.000Z" });
  assert.equal(merge(done, begun).put.size, 0);
  assert.deepEqual(merge(begun, done).put.get("lessons:progress"), done.get("lessons:progress"));
});

test("what goes out comes back the same, and nothing else goes out", async () => {
  const from = await all();
  const text = writeBackup(new Map([...from, ["autosave", "x"], ["phone-states:my:a1", []]]), "2026-01-05T00:00:00.000Z");
  assert.ok(!text.includes("autosave") && !text.includes("phone-states"));
  const back = await readBackup(text, CATALOG);
  assert.equal(back.bad, 0);
  assert.deepEqual(Object.fromEntries(back.entries), Object.fromEntries(from));
  assert.deepEqual(counts(back.entries), { circuits: 1, others: 1, lessons: 1, courses: 0, results: 1, rosters: 0 });
  assert.equal(merge(from, back.entries).put.size, 0, "twice is once");
  assert.equal(merge(from, back.entries).states.length, 0);
  assert.equal(merge(new Map(), back.entries).put.size, from.size, "on another phone: all of it");
});

test("what is here is not lost to a backup", async () => {
  const from = await all();
  const here: Entries = new Map<string, unknown>([
    ["phone:my:a1", work(9)],
    ["phone:lesson:led-on", { project: project(4), picks: {} }],
    ["lessons:mine", [lesson("둘")]],
    ["lessons:progress", progress("2026-02-01T00:00:00.000Z")],
    ["lessons:student", "나"],
    ["phone-results", [await result("나")]],
  ]);
  const { put, states } = merge(here, from);
  assert.ok(!put.has("phone:my:a1") && !put.has("phone:lesson:led-on") && !put.has("lessons:progress") && !put.has("lessons:student"));
  assert.deepEqual(states.map(([id]) => id), ["my:a1", "lesson:led-on"]);
  assert.deepEqual((put.get("lessons:mine") as { goal: string }[]).map((l) => l.goal), ["둘", "하나"]);
  assert.equal((put.get("phone-results") as unknown[]).length, 2);
  // The other way round: the later one is opened, the one from here is kept beside.
  const other = merge(from, here);
  assert.equal((other.put.get("phone:my:a1") as { at: number }).at, 1009);
  assert.equal((other.states[0][1].work as { at?: number }).at, 1001);
  assert.ok(other.put.has("lessons:progress"));
});

test("a file from a stranger: only what is known and sound", async () => {
  await assert.rejects(readBackup("{", CATALOG), /백업 파일이 아닙니다/);
  await assert.rejects(readBackup("[]", CATALOG), /백업 파일이 아닙니다/);
  await assert.rejects(readBackup(JSON.stringify({ format: "simucleo-backup", version: 9 }), CATALOG), /지금보다 높은 버전/);
  const r = (await result("가")).result.file;
  const file = {
    format: "simucleo-backup",
    version: 1,
    entries: {
      autosave: "x",
      "phone:my:../../x": work(1),
      "phone:my:bad": { project: "no" },
      "phone:my:ok": { ...work(2), elf: { b64: "AAAA" }, evil: 1, picks: { a: "<b>", b: "PA5" }, firmware: { name: "x", example: "../../x.elf" }, task: { task: { id: "t", goals: [] } } },
      "lessons:mine": [null, { id: "../x" }, lesson("하나")],
      "lessons:progress": { a: 3, "led-on": { startedAt: "2026", checks: { "0.0": { pass: "yes" }, x: 1 } } },
      "phone-results": [3, { link: "javascript:1", result: { integrity: "verified", file: { ...r, student: "바꿈" } } }],
      "replies-got": [reply, { text: 3 }],
    },
  };
  const { entries, bad } = await readBackup(JSON.stringify(file), CATALOG);
  assert.equal(bad, 3);
  assert.deepEqual(entries.get("phone:my:ok"), { ...work(2), picks: { b: "PA5" } });
  assert.equal((entries.get("lessons:mine") as unknown[]).length, 1);
  assert.deepEqual((entries.get("lessons:progress") as Record<string, { checks: object }>)["led-on"].checks, {});
  const [kept] = entries.get("phone-results") as { link?: string; result: { integrity: string } }[];
  assert.equal(kept.link, undefined);
  assert.equal(kept.result.integrity, "tampered", "found out again, not believed");
  assert.equal((entries.get("replies-got") as unknown[]).length, 1);
  assert.ok(!belongs("backup:last"));
});
