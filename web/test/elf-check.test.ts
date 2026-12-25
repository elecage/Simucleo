import assert from "node:assert/strict";
import { test } from "node:test";
import { elfProblem } from "../src/run/elfCheck.ts";

/** An ELF header with one LOAD segment of `n` bytes. */
function elf(n = 16, machine = 40) {
  const b = new Uint8Array(52 + 32 + n);
  b.set([0x7f, 0x45, 0x4c, 0x46, 1, 1]);
  const v = new DataView(b.buffer);
  v.setUint16(18, machine, true);
  v.setUint32(28, 52, true);
  v.setUint16(42, 32, true);
  v.setUint16(44, 1, true);
  v.setUint32(52, 1, true);
  v.setUint32(56, 84, true);
  v.setUint32(68, n, true);
  return b;
}

test("a file given as firmware is looked at before it is taken", () => {
  assert.equal(elfProblem(elf()), null);
  assert.equal(elfProblem(new TextEncoder().encode("not a program at all, but long enough to look like one to a careless reader")), "not-elf");
  assert.equal(elfProblem(new Uint8Array(0)), "not-elf");
  assert.equal(elfProblem(elf(16, 62)), "not-arm");
  assert.equal(elfProblem(elf().slice(0, 90)), "broken");
  assert.equal(elfProblem(elf(0)), "broken");
});
