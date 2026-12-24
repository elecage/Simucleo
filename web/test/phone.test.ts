// The phone screen: which devices get it, and what it offers to operate.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickView } from "../src/phone/view.ts";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { codeNumbers, newNumber, numberAt, stepNumber } from "../src/code/numbers.ts";
import type { Lesson } from "../src/lessons/types.ts";
import type { Ask } from "../src/phone/wires.ts";
import { enlargeable, operable, touchHints } from "../src/phone/operable.ts";
import { nextPin, wireColor } from "../src/phone/pins.ts";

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
  assert.deepEqual(parts.filter((p) => enlargeable(p, defs)).map((p) => p.id), ["lcd", "resistor", "btn", "knob", "keys"]);
});

test("hints leave out the mouse wheel, unless nothing else is said", () => {
  assert.deepEqual(touchHints(defs.knob), ["Turn it."]);
  assert.deepEqual(touchHints({ controls: { a: control("Drag or use the wheel.") } }), ["Drag or use the wheel."]);
  assert.deepEqual(touchHints(defs.lcd as object), []);
});

// ------------------------------------------------------- lessons on a phone

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (path: string) => JSON.parse(readFileSync(join(web, path), "utf8"));
const lessons: Lesson[] = readdirSync(join(web, "lessons"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => json(`lessons/${f}`));
const finished = (l: Lesson) => json(existsSync(join(web, "examples", l.finished!)) ? `examples/${l.finished}` : `e2e/solutions/${l.finished}`);

test("every lesson opens on a phone: right wires pass its checks, any missing or wrong one does not", async () => {
  const m = await loadAppModel();
  for (const l of lessons.filter((x) => !x.pcOnly)) {
    if (!l.finished) {
      // Nothing to wire, or the start circuit's wires are placed by hand.
      const parts = typeof l.start === "object" && "project" in l.start ? l.start.project.parts.length : 0;
      assert.ok(l.code || (typeof l.start === "object" && "example" in l.start) || parts > 1, `${l.id}: a finished circuit, or parts to wire by hand`);
      continue;
    }
    const circuit = finished(l);
    assert.deepEqual(m.failingChecks(l, circuit), [], `${l.id}: the finished circuit passes`);
    const asks: Ask[] = m.lessonAsks(l, circuit);
    assert.ok(asks.length >= 2 && asks.length <= 8, `${l.id}: ${asks.length} wires`);
    const base = m.without(circuit, asks);
    assert.equal(base.wires.length, circuit.wires.length - asks.length);

    if (l.id === "seven-segment") assert.deepEqual(asks.map((a) => a.signal), ["PB12", "PB13", "PB14", "PB15"], "in the lesson's order");

    // Each wire is told from the others by its name.
    const labels: string[] = m.askLabels(asks, base);
    assert.equal(new Set(labels).size, labels.length, `${l.id}: ${labels.join(" | ")}`);

    const right = Object.fromEntries(asks.map((a) => [a.wire.id, a.signal]));
    const failing = (picks: Record<string, string>) => m.failingChecks(l, m.withPicks(base, asks, picks, m.BOARD_PINS)).length;
    assert.equal(failing(right), 0, `${l.id}: the right wires`);
    const offered = new Set(Object.values(m.pinChoices(m.BOARD_PINS, asks) as Record<string, { signal: string }[]>).flatMap((g) => g.map((p) => p.signal)));
    for (const a of asks) assert.ok(offered.has(a.signal), `${l.id}: ${a.signal} can be chosen`);
    // (The DS18B20 lesson judges only what the circuit does.)
    if (l.id === "onewire-ds18b20") continue;
    for (const a of asks) {
      const { [a.wire.id]: _, ...rest } = right;
      assert.ok(failing(rest) > 0, `${l.id}: without the wire to ${a.signal}`);
      assert.ok(failing({ ...rest, [a.wire.id]: "PC1" }) > 0, `${l.id}: ${a.signal} on another pin`);
    }
  }
});

test("a wrong pin draws a straight wire to the Arduino header; the right one keeps its bends", async () => {
  const m = await loadAppModel();
  const l = lessons.find((x) => x.id === "led-on")!;
  const circuit = finished(l);
  const asks: Ask[] = m.lessonAsks(l, circuit);
  const led = asks.find((a) => a.signal === "PA8")!;
  const base = m.without(circuit, asks);
  const wire = (signal: string) => m.withPicks(base, asks, { [led.wire.id]: signal }, m.BOARD_PINS).wires.at(-1);
  assert.deepEqual(wire("PA8"), led.wire);
  assert.deepEqual([wire("PA5").a, wire("PA5").b].find((p) => p.part === led.board.part), { part: led.board.part, pin: "D13" });
  assert.deepEqual(wire("PA5").points, []);
});

// ------------------------------------------------------------- free wiring

test("the arrows go to the next pin that way, over gaps and past pins on the same point", () => {
  const pins = [
    { part: "bb", pin: "a1", x: 0, y: 0 },
    { part: "r", pin: "1", x: 0, y: 0 },
    { part: "bb", pin: "a2", x: 1, y: 0 },
    { part: "bb", pin: "b1", x: 0, y: 1 },
    { part: "bb", pin: "f1", x: 0, y: 4 },
    { part: "board", pin: "D7", x: 9, y: 3 },
  ];
  const step = (pin: string, x: number, y: number) => nextPin(pins, pins.find((p) => p.pin === pin)!, { x, y })?.pin;
  assert.equal(step("a1", 1, 0), "a2");
  assert.equal(step("1", 0, 1), "b1");
  assert.equal(step("b1", 0, 1), "f1");
  assert.equal(step("a2", 1, 0), "D7");
  assert.equal(step("a1", 0, -1), undefined);
  assert.equal(nextPin(pins, { part: "gone", pin: "1" }, { x: 1, y: 0 }), null);
});

test("a new wire is black to ground, red to a supply, and of the next colour otherwise", () => {
  assert.equal(wireColor(["PA8", "GND"], 0, ["a", "b"]), "#212121");
  assert.equal(wireColor(["3V3"], 0, ["a", "b"]), "#e53935");
  assert.deepEqual([0, 1, 2].map((n) => wireColor(["PA8"], n, ["a", "b"])), ["a", "b", "a"]);
});

// --------------------------------------------------------- numbers in code

const SRC = `#define STEP_MS 100 /* per LED */
#define WANTED 12.0f // cm
#define PIN GPIO_PIN_5
#define MASK (0x1F)
static const uint8_t N = 4;
// HAL_Delay(1);
int main(void) { HAL_Delay(500); printf("HAL_Delay(7)"); x = a[3] * 2; }
`;

test("the numbers worth changing are found, with their names", () => {
  assert.deepEqual(
    codeNumbers(SRC).map((n) => [n.name, n.text, n.line, n.note]),
    [["STEP_MS", "100", 1, "per LED"], ["WANTED", "12.0", 2, "cm"], ["MASK", "0x1F", 4, undefined], ["N", "4", 5, undefined], ["HAL_Delay", "500", 7, undefined]],
  );
  for (const n of codeNumbers(SRC)) assert.equal(SRC.slice(n.from, n.to), n.text);
});

test("a tap finds a number, but not one inside a name, a comment or a string", () => {
  const at = (s: string, plus = 0) => numberAt(SRC, SRC.indexOf(s) + plus)?.text;
  assert.equal(at("[3]", 1), "3");
  assert.equal(at("12.0f", 2), "12.0");
  assert.equal(at("GPIO_PIN_5", 9), undefined);
  assert.equal(at("uint8_t", 4), undefined);
  assert.equal(at("HAL_Delay(1)", 10), undefined);
  assert.equal(at("HAL_Delay(7)", 10), undefined);
});

test("a new value is written as the old one was", () => {
  assert.equal(newNumber("500", "250"), "250");
  assert.equal(newNumber("500", "2.5"), null);
  assert.equal(newNumber("500", "010"), "10"); // Not octal.
  assert.equal(newNumber("12.0", "13"), "13.0");
  assert.equal(newNumber("12.0", "1,5"), "1.5");
  assert.equal(newNumber("0x1F", "0x2a"), "0x2a");
  for (const bad of ["", "-", "abc", "1;2"]) assert.equal(newNumber("5", bad), null);
  assert.deepEqual(["500", "1000", "12", "12.5", "0.5", "0", "0x1F"].map((n) => stepNumber(n, 1)), ["550", "1500", "13", "13.5", "0.6", "1", "0x20"]);
  assert.deepEqual(["500", "0", "0.0"].map((n) => stepNumber(n, -1)), ["450", "0", "0.0"]);
});
