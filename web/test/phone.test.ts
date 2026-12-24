// The phone screen: which devices get it, and what it offers to operate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickView } from "../src/phone/view.ts";
import { enlargeable, operable, touchHints } from "../src/phone/operable.ts";

const phone = { coarse: true, width: 412, height: 915 };
const tablet = { coarse: true, width: 820, height: 1180 };
const laptop = { coarse: false, width: 1366, height: 768 };

test("a phone gets the phone screen, held either way; tablets and PCs do not", () => {
  assert.equal(pickView("", null, phone), "phone");
  assert.equal(pickView("", null, { coarse: true, width: 915, height: 412 }), "phone");
  assert.equal(pickView("", null, tablet), "pc");
  assert.equal(pickView("", null, laptop), "pc");
  assert.equal(pickView("", null, { coarse: false, width: 500, height: 400 }), "pc");
});

test("the address beats the remembered choice, which beats the device", () => {
  assert.equal(pickView("?view=pc", "phone", phone), "pc");
  assert.equal(pickView("", "pc", phone), "pc");
  assert.equal(pickView("?lang=en&view=phone", null, laptop), "phone");
  assert.equal(pickView("?view=nonsense", null, phone), "phone");
});

const control = (hint: string) => ({ hint, start: () => ({}) });
const defs = {
  btn: { category: "input", pressable: "button" },
  keys: { category: "input", pressable: "panel" },
  knob: { category: "input", controls: { knob: control("Turn it. The mouse wheel works too.") } },
  lcd: { category: "display" },
  resistor: { category: "basic" },
  board: { category: "board" },
} as const;
const parts = (["board", "lcd", "resistor", "btn", "knob", "keys"] as const).map((kind) => ({ id: kind, kind, x: 0, y: 0, props: {} }));

test("buttons, enlarged parts and screens are told apart", () => {
  const o = operable(parts, defs);
  assert.deepEqual(o.buttons.map((p) => p.id), ["btn"]);
  assert.deepEqual(o.panels.map((p) => p.id), ["knob", "keys"]);
  assert.deepEqual(o.screens.map((p) => p.id), ["lcd"]);
  assert.deepEqual(parts.filter((p) => enlargeable(p, defs)).map((p) => p.id), ["lcd", "btn", "knob", "keys"]);
});

test("hints leave out the mouse wheel, unless nothing else is said", () => {
  assert.deepEqual(touchHints(defs.knob), ["Turn it."]);
  assert.deepEqual(touchHints({ controls: { a: control("Drag or use the wheel.") } }), ["Drag or use the wheel."]);
  assert.deepEqual(touchHints(defs.lcd as object), []);
});
