// Undo of circuit edits: what goes back and what stays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { keepLive } from "../src/editor/history.ts";

const part = (id: string, props: Record<string, string | number>, x = 0) => ({ id, kind: "potentiometer", x, y: 0, props });

test("undo puts parts and settings back but leaves the knobs where they are", () => {
  const back = [part("pot1", { value: 0.5, model: "10k" }), part("gone", { value: 0.2 })];
  const now = [part("pot1", { value: 0.9, model: "5k" }, 7), part("r1", { value: 1 })];
  assert.deepEqual(keepLive(back, now), [part("pot1", { value: 0.9, model: "10k" }), part("gone", { value: 0.2 })]);
});
