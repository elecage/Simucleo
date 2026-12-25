// "우리 반": whose result is whose, whatever a student wrote as the name.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as m from "../src/phone/roster.ts";

const roster = (...students: string[]): m.Roster => ({ id: "a", name: "2반", students });

test("names out of a pasted list", () => {
  assert.deepEqual(m.namesIn("김하나\n 이두리 \n\n김하나\n"), ["김하나", "이두리"]);
  assert.deepEqual(m.namesIn("김하나, 이두리,박세모"), ["김하나", "이두리", "박세모"]);
  assert.deepEqual(m.namesIn("번호\t이름\n1\t김하나\n2\t이두리"), ["1 김하나", "2 이두리"]);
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

test("several classes: another class's student of the same name", () => {
  const [two, three] = [{ id: "b2", name: "2학년 2반", students: ["김하나", "최영"] }, { id: "b3", name: "2학년 3반", students: ["김하나", "이두리"] }];
  assert.equal(m.whose("2반 1번 김하나", three), undefined);
  assert.equal(m.whose("2반 1번 김하나", two), "김하나");
  assert.equal(m.whose("1학년 3반 김하나", three), undefined);
  assert.equal(m.whose("김하나", three), "김하나");
  assert.equal(m.whose("2반 김하나", { id: "c", name: "2반", students: ["1 김하나"] }), "1 김하나", "the class is no number of a student");
  for (const n of ["2-1 김하나", "20201 김하나", "1-3-4 김하나"]) assert.equal(m.whose(n, three), undefined, n);
  for (const n of ["3-1 김하나", "2-3 김하나", "2-3-1 김하나", "20301 김하나", "2301 김하나"]) assert.equal(m.whose(n, three), "김하나", n);
  for (const name of ["2026 로봇반", "2026년 1학기", "3-4교시", "20301", "2026학년도 로봇반"]) assert.equal(m.whose("2반 1번 김하나", { ...three, name }), "김하나", name);
  assert.equal(m.whose("2-1 김하나", { ...three, name: "2-3" }), undefined);
  const year = { ...three, name: "2026학년도 2학년 3반" };
  for (const n of ["2학년 3반 1번 김하나", "2-3-1 김하나"]) assert.equal(m.whose(n, year), "김하나", n);
  assert.equal(m.whose("2학년 4반 김하나", year), undefined);
  const numbered = { ...three, students: ["20301 김하나", "20302 김하나"] };
  for (const n of ["2-3-1 김하나", "2학년 3반 1번 김하나", "20301 김하나"]) assert.equal(m.whose(n, numbered), "20301 김하나", n);
  assert.equal(m.whose("20401 김하나", numbered), undefined);
  const mixed = { id: "m", name: "화요일 수업", students: ["2반 1번 김하나"] };
  assert.equal(m.whose("3반 1번 김하나", mixed), undefined);
  assert.equal(m.whose("2반 1번 김하나", mixed), "2반 1번 김하나");
  assert.deepEqual(m.namesIn("순번 성명 비고\n1 김하나"), ["1 김하나"]);
  assert.deepEqual(m.namesIn("학번,이름,성별\n1,김하나,여"), ["1 김하나 여"]);
  const s = m.sortOut(["2반 김하나", "최영", "손님", "이두리"], three, [two, three]);
  assert.deepEqual([s.others, s.elsewhere], [["손님"], ["2반 김하나", "최영"]]);
});

test("a broken list from a backup", () => {
  assert.deepEqual(m.readRosters([null, { id: "../" }, { id: "a", students: ["가", 3, "가", " "], as: { x: "나", y: "가", z: 1 } }]), [{ id: "a", name: "우리 반", students: ["가"], as: { y: "가" } }]);
  assert.deepEqual(m.readRosters("x"), []);
});
