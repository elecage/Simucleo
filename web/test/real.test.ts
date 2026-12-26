// "실물 보드로 만들기" (src/phone/real): what is said of building a circuit is
// what its data says, for every bundled circuit; and the file for the board.
import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain JS helpers shared with scripts/
import { loadAppModel } from "../scripts/appmodel.mjs";
// @ts-expect-error plain JS helpers shared with scripts/
import { allCircuits } from "../scripts/circuits.mjs";
import type { Project } from "../src/editor/model.ts";
import { readAct, actsFor, saidStimulus, workedPart } from "../src/lessons/stimuli.ts";
import { validateLesson } from "../src/lessons/validate.ts";
import type { Look, Need, Step } from "../src/phone/real/build.ts";
import { binOf } from "../src/phone/real/bin.ts";
import type { Symptom } from "../src/phone/real/trouble.ts";

const m = await loadAppModel();
const full = (p: Project): Project => ({ parts: p.parts.map((x) => ({ ...x, props: { ...m.PART_BY_KIND[x.kind]?.props, ...x.props } })), wires: p.wires ?? [] }) as Project;
const circuits: [string, Project][] = allCircuits().map(([name, , p]: [string, string, { project?: Project } & Project]) => [name, full(p.project ?? p)]);
const steps = (p: Project): Step[] => m.stepsOf(p);
const looks = (p: Project): Look[] => m.beforePower(p);
const base = (k: string) => k === "nucleo-f401re" || k.startsWith("breadboard");

test("every part has something said of its real self", () => {
  for (const kind of Object.keys(m.PART_BY_KIND)) if (!base(kind)) assert.ok(m.REAL[kind], kind);
  for (const kind of Object.keys(m.REAL)) assert.ok(m.PART_BY_KIND[kind], kind);
});

test("every part and wire of every circuit is plugged in once, the board's power last", () => {
  assert.ok(circuits.length > 100);
  for (const [name, p] of circuits) {
    const all = steps(p);
    assert.equal(new Set(all.map((s) => s.key)).size, all.length, name);
    const parts = all.flatMap((s) => (s.kind === "wire" ? [] : [s.part.id])).sort();
    assert.deepEqual(parts, p.parts.filter((x) => !base(x.kind)).map((x) => x.id).sort(), name);
    const wires = all.flatMap((s) => (s.kind === "wire" ? [s] : []));
    assert.deepEqual(wires.map((s) => s.wire.id).sort(), p.wires.map((w) => w.id).sort(), name);
    // Parts before wires; nothing after the first supply wire but supply wires.
    assert.ok(all.findIndex((s) => s.kind === "wire") >= parts.length || !wires.length, name);
    const first = wires.findIndex((s) => s.power);
    if (first >= 0) assert.ok(wires.slice(first).every((s) => s.power), name);
    const jumpers = (m.needsOf(p) as Need[]).filter((n) => n.key.startsWith("jumper:")).reduce((sum, n) => sum + n.n, 0);
    assert.equal(jumpers, p.wires.length, name);
  }
});

test("the places said are where the wire's ends are", () => {
  for (const [name, p] of circuits) {
    for (const s of steps(p)) {
      if (s.kind !== "wire") continue;
      const said = [s.from, s.to];
      for (const end of [s.wire.a, s.wire.b]) {
        const kind = p.parts.find((x) => x.id === end.part)!.kind;
        const morpho = /^(CN\d+)_(\d+)$/.exec(end.pin);
        const word = kind !== "nucleo-f401re" ? (kind.startsWith("breadboard") ? "브레드보드" : ` · ${end.pin}`) : morpho ? `${morpho[1]}의 ${Number(morpho[2])}번` : end.pin.replace(/_.*/, "");
        assert.ok(said.some((x) => x.includes(word)), `${name}: ${s.wire.id} ${word} in ${said}`);
      }
      assert.ok(s.color, `${name}: ${s.wire.color}`);
    }
  }
});

test("a supply wire is never called anything else, and no bundled circuit is found dangerous", () => {
  for (const [name, p] of circuits) assert.deepEqual(looks(p).filter((l) => l.ok === false).map((l) => l.say), [], name);
});

const part = (id: string, kind: string, props = {}) => ({ id, kind, x: 0, y: 0, props });
let n = 0;
const wire = (a: string, b: string) => ({ id: `w${n++}`, a: { part: a.split(".")[0], pin: a.split(".")[1] }, b: { part: b.split(".")[0], pin: b.split(".")[1] }, color: "#212121" });
/** Far apart: parts on the same spot would be plugged into each other. */
const circuit = (parts: ReturnType<typeof part>[], wires: ReturnType<typeof wire>[]) => full({ parts: parts.map((p, i) => ({ ...p, x: i * 200 })), wires } as unknown as Project);
const wrong = (p: Project) => looks(p).filter((l) => l.ok === false).map((l) => l.key.split(":")[0]);

test("what must not be powered is said", () => {
  const board = part("mcu", "nucleo-f401re");
  assert.deepEqual(wrong(circuit([board], [wire("mcu.3V3", "mcu.GND_D")])), ["short"]);
  assert.deepEqual(wrong(circuit([board], [wire("mcu.3V3", "mcu.5V")])), ["supplies"]);
  assert.deepEqual(wrong(circuit([board, part("l", "led-5mm")], [wire("l.A", "mcu.D7"), wire("l.K", "mcu.GND_D")])), ["led"]);
  assert.deepEqual(wrong(circuit([board, part("l", "led-5mm"), part("r", "resistor")], [wire("l.A", "r.1"), wire("r.2", "mcu.D7"), wire("l.K", "mcu.GND_D")])), []);
  assert.deepEqual(wrong(circuit([board, part("r", "rfid-rc522")], [wire("r.3V3", "mcu.5V")])), ["5v"]);
  assert.deepEqual(wrong(circuit([board, part("b", "battery")], [wire("b.+", "b.-")])).includes("short"), true);
  assert.deepEqual(wrong(circuit([board, part("b", "battery"), part("d", "a4988")], [wire("b.+", "d.VMOT"), wire("b.-", "d.GND")])), ["ground"]);
});

test("a second wire at one pin is told to go elsewhere", () => {
  const p = circuit([part("mcu", "nucleo-f401re"), part("a", "relay"), part("b", "relay")], [wire("a.VCC", "mcu.5V"), wire("b.VCC", "mcu.5V")]);
  assert.deepEqual(steps(p).flatMap((s) => (s.kind === "wire" ? [!!s.full] : [])), [false, true]);
});

test("a changed step is to be done again, the others are not", () => {
  const p = circuits.find(([name]) => name.includes("hal-relay"))![1];
  const moved = { ...p, wires: p.wires.map((w, i) => (i === 0 ? { ...w, a: w.b } : w)) };
  const was = new Set(steps(p).map((s) => s.key));
  assert.equal(steps(moved).filter((s) => !was.has(s.key)).length, 1);
});

test("when it does not work: something to look at for every circuit, with pins the board has", () => {
  for (const [name, p] of circuits) {
    const wired = m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: unknown) => ({ pins })));
    const list: Symptom[] = m.symptomsOf(p.parts, m.devicesOf(wired), m.partNames(p.parts));
    assert.equal(new Set(list.map((s) => s.id)).size, list.length);
    for (const s of list) {
      assert.ok(s.tries.length >= 3, `${name}: ${s.id}`);
      for (const x of s.tries) {
        assert.ok(x.say && !/undefined|\{|–에/.test(x.say), `${name}: ${x.say}`);
        for (const pin of x.pins ?? []) assert.match(pin, /^([AD]\d+|P[A-H]\d+)$/, name);
      }
    }
  }
});

/** The least of an ELF: a header and loaded segments. */
function elf(segments: { paddr: number; data: number[] }[]): Uint8Array {
  const head = 52 + 32 * segments.length;
  const out = new Uint8Array(head + segments.reduce((s, x) => s + x.data.length, 0));
  const v = new DataView(out.buffer);
  out.set([0x7f, 0x45, 0x4c, 0x46, 1, 1, 1]);
  v.setUint16(16, 2, true);
  v.setUint16(18, 40, true);
  v.setUint32(20, 1, true);
  v.setUint32(28, 52, true);
  v.setUint16(42, 32, true);
  v.setUint16(44, segments.length, true);
  let at = head;
  segments.forEach((s, i) => {
    const o = 52 + 32 * i;
    [1, at, 0x2000_0000, s.paddr, s.data.length, s.data.length, 5, 4].forEach((x, j) => v.setUint32(o + 4 * j, x, true));
    out.set(s.data, at);
    at += s.data.length;
  });
  return out;
}

test("the file for the board is the flash from its start, with the gaps blank", () => {
  assert.deepEqual([...binOf(elf([{ paddr: 0x0800_0008, data: [5, 6] }, { paddr: 0x0800_0000, data: [1, 2, 3, 4] }, { paddr: 0x2000_0000, data: [] }]))], [1, 2, 3, 4, 255, 255, 255, 255, 5, 6]);
  // What the board's drive would put in the wrong place is refused.
  assert.throws(() => binOf(elf([{ paddr: 0x0800_8000, data: [1] }])));
  assert.throws(() => binOf(elf([{ paddr: 0x0800_0000, data: [1] }, { paddr: 0x2000_0000, data: [1] }])));
  assert.throws(() => binOf(elf([])));
});

test("the grader works the part that was chosen, or the first of its kind", () => {
  const parts = [{ id: "sw1", kind: "tact-switch" }, { id: "sw2", kind: "tact-switch" }, { id: "l", kind: "ldr" }];
  assert.equal(workedPart(parts, "tact-switch", "sw2")?.id, "sw2");
  assert.equal(workedPart(parts, "tact-switch")?.id, "sw1");
  assert.equal(workedPart(parts, "tact-switch", "gone")?.id, "sw1");
  assert.equal(workedPart(parts, "tact-switch", "l")?.id, "sw1");
  const s = { at: 1000, press: "tact-switch", ms: 200, part: "sw2" };
  assert.equal(readAct(s, actsFor(["tact-switch"], (k) => k))?.part, "sw2");
  assert.equal(saidStimulus(s, (k) => k, (id) => `[${id}]`), "1초: 스위치 누르기 (0.2초 동안) · [sw2]");
  const lesson = { id: "x", title: "x", level: "입문", order: 1, goal: "g", start: "empty", steps: [{ title: "s", text: "b", checks: [{ type: "running" }] }] };
  assert.deepEqual(validateLesson({ ...lesson, grade: { stimuli: [s] } } as never), []);
  assert.equal(validateLesson({ ...lesson, grade: { stimuli: [{ ...s, part: 2 }] } } as never).length, 1);
});
