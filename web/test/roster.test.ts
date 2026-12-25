// "우리 반": whose result is whose, whatever a student wrote as the name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import type * as M from "../src/phone/roster.ts";

const out = await build({ entryPoints: [new URL("../src/phone/roster.ts", import.meta.url).pathname], bundle: true, write: false, format: "esm", platform: "node", plugins: [{ name: "storage", setup(b) { b.onResolve({ filter: /editor\/project/ }, () => ({ path: "x", namespace: "s" })); b.onLoad({ filter: /.*/, namespace: "s" }, () => ({ contents: "export const idbGet = 0, idbUpdate = 0" })); } }] });
const m: typeof M = await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
const roster = (...students: string[]): M.Roster => ({ id: "a", name: "2반", students });

test("names out of a pasted list", () => {
  assert.deepEqual(m.namesIn("김하나\n 이두리 \n\n김하나\n"), ["김하나", "이두리"]);
  assert.deepEqual(m.namesIn("김하나, 이두리,박세모"), ["김하나", "이두리", "박세모"]);
  assert.deepEqual(m.namesIn("번호\t이름\n1\t김하나\n2\t이두리"), ["번호 이름", "1 김하나", "2 이두리"]);
  assert.deepEqual(m.namesIn("12\n34"), []);
});

test("a result finds its student", () => {
  const r = roster("1 김하나", "2 이두리", "3 김민수", "14 김민수", "Kim Lee");
  for (const [name, who] of [
    ["김하나", "1 김하나"], ["3학년 2반 1번 김하나", "1 김하나"], ["30201 이두리", undefined], ["이 두리", "2 이두리"], ["2반 이두리", "2 이두리"],
    ["김민수", undefined], ["3번 김민수", "3 김민수"], ["2학년 14 김민수", "14 김민수"], ["김하나리", undefined], ["kim  lee", "Kim Lee"], ["", undefined], ["7", undefined], ["9번 김하나", undefined],
  ] as const) assert.equal(m.whose(name, r), who, name);
  assert.equal(m.whose("3학년 2반 12번 김하나", roster("김하나")), "김하나", "no number in the list");
  assert.equal(m.whose("별명", { ...r, as: { 별명: "2 이두리" } }), "2 이두리");
  assert.equal(m.whose("김하나", { ...r, as: { 김하나: "" } }), undefined, "said to be nobody of the class");
});

test("the class and those who are not in it", () => {
  const s = m.sortOut(["김하나", "3번 김하나", "손님", "선생님"], { ...roster("김하나", "이두리"), as: { 선생님: "" } });
  assert.deepEqual([...s.of], [["김하나", ["김하나", "3번 김하나"]], ["이두리", []]]);
  assert.deepEqual(s.others, ["손님"]);
});

test("a broken list from a backup", () => {
  assert.deepEqual(m.readRosters([null, { id: "../" }, { id: "a", students: ["가", 3, "가", " "], as: { x: "나", y: "가", z: 1 } }]), [{ id: "a", name: "우리 반", students: ["가"], as: { y: "가" } }]);
  assert.deepEqual(m.readRosters("x"), []);
});
