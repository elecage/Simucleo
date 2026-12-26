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
const steps = (p: Project): Step[] => m.stepsOf(m.onTable(p));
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
    const table: Project = m.onTable(p);
    assert.equal(new Set(all.map((s) => s.key)).size, all.length, name);
    const parts = all.flatMap((s) => ("part" in s ? [s.part.id] : [])).sort();
    assert.deepEqual(parts, p.parts.filter((x) => !base(x.kind)).map((x) => x.id).sort(), name);
    const wires = all.flatMap((s) => (s.kind === "wire" ? [s] : []));
    assert.deepEqual(wires.map((s) => s.wire.id).sort(), p.wires.map((w) => w.id).sort(), name);
    // Parts before wires; nothing after the first supply wire but supply wires.
    assert.ok(all.findIndex((s) => s.kind === "wire") >= parts.length || !wires.length, name);
    const first = wires.findIndex((s) => s.power);
    if (first >= 0) assert.ok(wires.slice(first).every((s) => s.power), name);
    // A battery or a supply: its − with the GND, and its + after all has been looked at.
    const cell = (s: Step, pin: string) => s.kind === "wire" && (s.to === `5V 전원의 ${pin}` || [s.wire.a, s.wire.b].some((r) => r.pin === pin && p.parts.find((x) => x.id === r.part)?.kind === "battery"));
    const supply = all.findIndex((s) => s.key === "supply:-");
    assert.equal(supply >= 0, wires.some((s) => s.to === "5V 전원의 +"), name);
    assert.ok(supply < all.findIndex((s) => cell(s, "+")) || supply < 0, name);
    if (supply >= 0) assert.ok(!wires.some((s) => s.to === "보드의 5V"), name);
    const check = all.findIndex((s) => s.kind === "check");
    assert.equal(check >= 0, all.some((s) => cell(s, "+")), name);
    if (check >= 0) assert.ok(all.every((s, i) => (cell(s, "+") ? i > check : i <= check)), name);
    const links = all.reduce((n, s) => n + ("acts" in s ? (s.acts ?? []).filter((a) => a.join).length : 0), 0);
    const jumpers = (m.needsOf(table) as Need[]).filter((n) => n.key.startsWith("jumper:")).reduce((sum, n) => sum + n.n, 0);
    assert.equal(jumpers, p.wires.length + links, name);
  }
});

test("the places said are where the wire's ends are", () => {
  for (const [name, circuit] of circuits) {
    const p: Project = m.onTable(circuit);
    for (const s of steps(p)) {
      if (s.kind !== "wire") continue;
      const said = [s.from, s.to, s.full ?? "", ...(s.acts ?? []).map((a) => a.say)];
      for (const end of [s.wire.a, s.wire.b]) {
        const kind = p.parts.find((x) => x.id === end.part)!.kind;
        const morpho = /^(CN\d+)_(\d+)$/.exec(end.pin);
        const word = kind !== "nucleo-f401re" ? (kind.startsWith("breadboard") ? "브레드보드" : ` · ${m.pinWord(kind, end.pin)}`) : morpho ? `${morpho[1]}의 ${Number(morpho[2])}번` : end.pin.replace(/_.*/, "");
        if (word === "5V" && said.includes("5V 전원의 +")) continue;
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
  // A lamp of any kind, and a battery where it does harm.
  assert.deepEqual(wrong(circuit([board, part("l", "rgb-led")], [wire("l.R", "mcu.D7"), wire("l.COM", "mcu.GND_D")])), ["led"]);
  assert.deepEqual(wrong(circuit([board, part("l", "seven-segment")], [wire("l.a", "mcu.D7"), wire("l.COM2", "mcu.GND_D")])), ["led"]);
  const cell = (volts: number, ...to: string[]) => wrong(circuit([board, part("b", "battery", { voltage: volts }), part("s", "servo"), part("d", "l298n")], [wire("b.-", "mcu.GND_D"), ...to.map((x) => wire("b.+", x))]));
  for (const pin of ["mcu.5V", "mcu.3V3", "mcu.D7", "mcu.A0"]) assert.deepEqual(cell(9, pin), ["battery"], pin);
  assert.deepEqual(cell(24, "mcu.VIN"), ["battery"]);
  assert.deepEqual(cell(9, "mcu.VIN"), []);
  assert.deepEqual(cell(12, "s.V+"), ["volts"]);
  assert.deepEqual(cell(5, "s.V+"), []);
  assert.deepEqual(cell(12, "d.12V"), []);
  const knob = (supply: string) => wrong(circuit([board, part("v", "potentiometer")], [wire("v.1", supply), wire("v.2", "mcu.GND_D"), wire("v.W", "mcu.A0")]));
  assert.deepEqual([knob("mcu.5V"), knob("mcu.3V3")], [["analog"], []]);
  // A lamp at a battery, a load or 5 V at a pin.
  assert.deepEqual(wrong(circuit([board, part("b", "battery", { voltage: 12 }), part("l", "led-5mm")], [wire("b.+", "l.A"), wire("b.-", "l.K"), wire("b.-", "mcu.GND_D")])), ["led"]);
  assert.deepEqual(wrong(circuit([board, part("f", "fan-5v")], [wire("f.+", "mcu.D7"), wire("f.-", "mcu.GND_D")])), ["load"]);
  assert.deepEqual(wrong(circuit([board], [wire("mcu.5V", "mcu.D3")])), ["pin5v"]);
  const light = (supply: string) => wrong(circuit([board, part("l", "ldr"), part("r", "resistor")], [wire("l.1", supply), wire("l.2", "mcu.A0"), wire("r.1", "mcu.A0"), wire("r.2", "mcu.GND_D")]));
  assert.deepEqual([light("mcu.5V"), light("mcu.3V3")], [["analog"], []]);
  const gas = looks(circuit([board, part("g", "gas-mq2")], [wire("g.VCC", "mcu.5V"), wire("g.GND", "mcu.GND_D"), wire("g.AO", "mcu.A0")]));
  assert.equal(gas.find((l) => l.key === "analog")?.ok, null);
  // Said as surely as it is known.
  const says = (kind: string, pin: string, voltage: number) => looks(circuit([board, part("b", "battery", { voltage }), part("x", kind)], [wire("b.-", "mcu.GND_D"), wire("b.+", kind === "nucleo-f401re" ? "mcu.5V" : `x.${pin}`)])).filter((l) => l.ok === false).map((l) => l.say).join();
  assert.match(says("relay", "VCC", 12), /5V용으로 보이는데/);
  assert.equal(says("dc-motor", "VCC", 9), "");
  assert.match(says("servo", "V+", 12), /보통 6 V까지/);
  const five = looks(circuit([board, part("b", "battery", { voltage: 5 })], [wire("b.-", "mcu.GND_D"), wire("b.+", "mcu.5V")])).find((l) => l.ok === false)!.say;
  assert.doesNotMatch(five, /바로 상합니다/);
  assert.deepEqual(wrong(circuit([board, part("b", "battery"), part("d", "a4988")], [wire("b.+", "d.VMOT"), wire("b.-", "d.GND")])), ["ground"]);
});

/** What the circuit joins: the nets by the pins of its parts and the board. */
const joined = (p: Project) => {
  const kind = (id: string) => p.parts.find((x) => x.id === id)!.kind;
  // (A switch by its contacts: which leg of one it is does not matter.)
  const word = (r: { part: string; pin: string }) => `${r.part}.${kind(r.part).startsWith("tact-switch") ? r.pin[0] : r.pin}`;
  return (m.projectNets(p) as { part: string; pin: string }[][])
    .map((net) => [...new Set(net.filter((r) => !kind(r.part).startsWith("breadboard")).map(word))].sort().join(" "))
    .filter((x) => x.includes(" ")).sort();
};

test("the real switch, joined across the channel, makes the circuit that is drawn", () => {
  let switches = 0;
  for (const [name, p] of circuits) {
    const table: Project = m.onTable(p);
    assert.deepEqual(joined(table), joined(p), name);
    for (const s of steps(p)) {
      if (s.kind !== "place" || !s.part.kind.startsWith("tact-switch")) continue;
      switches++;
      assert.equal(s.part.kind, "tact-switch-6mm", name);
      // Two legs above the channel, two holes apart, and two right below them.
      const [a, b, c, d] = s.legs.map((l) => l.at.split(":")[1]);
      const col = Number(a.slice(1));
      assert.deepEqual([a, b, c, d], [`e${col}`, `f${col}`, `e${col + 2}`, `f${col + 2}`], name);
    }
  }
  assert.ok(switches > 40);
});

test("where the real switch does not fit, nothing is made up", () => {
  // Another wire's row is where its right legs would be, whichever way.
  const at = (id: string, kind: string, x: number, y: number) => ({ id, kind, x, y, props: {} });
  const link = (a: string, b: string) => ({ id: `${a}${b}`, a: { part: "bb", pin: a }, b: { part: "bb", pin: b }, color: "#212121" });
  const with_ = (...wires: ReturnType<typeof link>[]) => full({ parts: [at("bb", "breadboard-half", 0, 0), at("s", "tact-switch", 6, 8)], wires } as unknown as Project);
  const kinds = (p: Project) => (m.onTable(p) as Project).parts.map((x) => x.kind);
  assert.deepEqual(kinds(with_(link("a5", "tn1"), link("j5", "bn1"))), ["breadboard-half", "tact-switch-6mm"]);
  assert.deepEqual((m.onTable(with_(link("a5", "tn1"), link("j5", "bn1"))) as Project).wires.map((w) => w.a.pin), ["a5", "j7"]);
  // One row taken: a hole further on.
  assert.deepEqual((m.onTable(with_(link("a5", "tn1"), link("j5", "bn1"), link("a7", "tp1"))) as Project).wires.map((w) => w.a.pin), ["a6", "j8", "a7"]);
  assert.deepEqual(kinds(with_(link("a7", "tp1"), link("a6", "tp2"))), ["breadboard-half", "tact-switch"]);
});

/** The guide followed to the letter, hole by hole: what is joined on the table at the end. */
function follow(name: string, circuit: Project, all: Step[]): number {
  let moved = 0;
  {
    const p: Project = m.onTable(circuit);
    const kind = (id: string) => p.parts.find((x) => x.id === id)?.kind ?? (id === "~extra" ? "breadboard-half" : "");
    const key = (r: { part: string; pin: string }) => `${r.part}:${r.pin}`;
    const pinOf = (k: string) => ({ part: k.slice(0, k.indexOf(":")), pin: k.slice(k.indexOf(":") + 1) });
    const withExtra = [...p.parts, { id: "~extra", kind: "breadboard-half", x: 1e6, y: 0, props: {} }];
    /** What a place is called: the words must name the holes that the data (followed below) has. */
    const called = (k: string): string => m.placeName(pinOf(k), k.startsWith("~extra:") ? withExtra : p.parts, m.partNames(p.parts));
    const says = (say: string, shape: RegExp, ends: readonly string[]) =>
      assert.deepEqual(shape.exec(say)?.slice(1).map((x) => x.replace(/[과와]$/, "")), ends.map(called), `${name}: ${say}`);
    /** Wires by their ends, and which wire is where. (A bare lead or a terminal takes more than one.) */
    const wires: [string, string][] = [];
    const across: [string, string][] = [];
    const at = new Map<string, [string, string]>();
    const plug = (place: string, w: [string, string]) => {
      const pin = place.slice(place.indexOf(":") + 1);
      const long = /^[tb][pn]\d+$/.test(pin);
      const board = kind(place.split(":")[0]);
      const one = board.startsWith("breadboard") || board === "nucleo-f401re" || m.REAL[board]?.end === "plug" || (m.REAL[board]?.end === "pins" && !m.REAL[board].screw?.includes(pin));
      assert.ok(!at.has(place) || !one, `${name}: two things in ${place}${long ? " (rail)" : ""}`);
      at.set(place, w);
    };
    for (const s of all) if (s.kind === "place") for (const l of s.legs) plug(l.at, [l.at, l.at]);
    for (const s of all) {
      for (const a of "acts" in s ? (s.acts ?? []) : []) {
        if (a.move) says(a.say, /^(.+)에 꽂은 .+? 빼서 (.+)에 꽂기$/, a.move);
        if (a.join) says(a.say, new RegExp(`^(?:점퍼)?선 하나로 (.{${called(a.join[0]).length}}[과와]) (.+) 잇기$`), a.join);
        if (a.across) says(a.say, a.say.startsWith("콘덴서") ? /^콘덴서의 긴 다리\(\+\)를 (.+)에, 띠가 있는 다리\(−\)를 (.+)에 꽂기$/ : /^저항의 두 다리를 (.+?[과와]) (.+)에 꽂기$/, a.across);
        if (a.move) {
          const w = at.get(a.move[0])!;
          assert.ok(w, `${name}: nothing at ${a.move[0]}`);
          w[w.indexOf(a.move[0])] = a.move[1];
          at.delete(a.move[0]);
          plug(a.move[1], w);
          moved++;
        }
        for (const [list, ends] of [[wires, a.join], [across, a.across]] as const) if (ends) {
          const w: [string, string] = [...ends];
          list.push(w);
          for (const e of ends) plug(e, w);
        }
      }
      if (s.kind !== "wire") continue;
      const w: [string, string] = [key(s.at[0]), key(s.at[1])];
      assert.deepEqual([s.from, s.to], w.map(called), `${name}: ${s.from} → ${s.to}`);
      wires.push(w);
      for (const e of w) plug(e, w);
      // What the last thing to do says is what the title says.
      const last = s.acts?.at(-1)?.say;
      if (last) assert.ok(last.includes(s.from) && last.includes(s.to), `${name}: ${last}`);
      const drawn = [s.wire.a, s.wire.b].map(key).sort().join() === [...w].sort().join();
      assert.equal(!!s.differs, !drawn || !!s.acts, `${name}: ${s.from} → ${s.to}`);
    }
    // A supply of its own: its − is joined once, to a GND, before any +; and nothing is left at the board's 5V.
    const own = wires.filter((w) => w.includes("~5v:+"));
    const minus = wires.filter((w) => w.includes("~5v:-"));
    assert.equal(minus.length, own.length ? 1 : 0, `${name}: the supply's −`);
    if (own.length) {
      assert.ok(wires.indexOf(minus[0]) < wires.indexOf(own[0]), `${name}: + before −`);
      const rest = wires.filter((w) => !w.some((k) => k.startsWith("~5v:")));
      const nets = m.projectNets({ parts: withExtra, wires: rest.map(([a, b], i) => ({ id: `r${i}`, a: pinOf(a), b: pinOf(b), color: "#212121" })) }) as { part: string; pin: string }[][];
      const far = minus[0].find((k) => k !== "~5v:-")!;
      const mcu = p.parts.find((x) => x.kind === "nucleo-f401re")!.id;
      assert.ok(nets.some((n) => n.some((r) => key(r) === far) && n.some((r) => r.part === mcu && /^GND/.test(r.pin))), `${name}: the supply's − goes to ${far}`);
      assert.ok(!rest.some((w) => w.includes(`${mcu}:5V`)), `${name}: the board's 5V beside the supply's`);
    }
    // As a circuit again: the supply of its own is the board's, and another breadboard is one more.
    const board = p.parts.find((x) => x.kind === "nucleo-f401re");
    const ref = (k: string) => (k === "~5v:+" ? { part: board!.id, pin: "5V" } : k === "~5v:-" ? { part: board!.id, pin: "GND_P1" } : pinOf(k));
    const table = { parts: withExtra, wires: wires.map(([a, b], i) => ({ id: `t${i}`, a: ref(a), b: ref(b), color: "#212121" })) } as unknown as Project;
    assert.deepEqual(joined(table), joined(p), name);
    // The resistor and the capacitor are where they belong.
    const nets = m.projectNets(table) as { part: string; pin: string }[][];
    for (const [x, y] of across) {
      const [of, one, other] = [["ds18b20", "DQ", "VDD"], ["a4988", "VMOT", "GND"]].find(([k]) => p.parts.some((q) => q.kind === k))!;
      const has = (hole: string, pin: string) => nets.some((n) => n.some((r) => key(r) === hole) && n.some((r) => r.pin === pin && kind(r.part) === of));
      assert.ok(has(x, one) && has(y, other), `${name}: ${x} ${y}`);
    }
  }
  return moved;
}

test("done as the steps say, the table has the circuit that is drawn", () => {
  let moved = 0;
  for (const [name, circuit] of circuits) moved += follow(name, circuit, steps(circuit));
  assert.ok(moved > 50);
});

test("one wrong word in the steps is found out", () => {
  const next = (s: string, end: string) => s.replace(new RegExp(`(\\d+)${end}`), (_, n) => `${Number(n) + 1}${end}`);
  const eachAct = (f: (say: string) => string) => (all: Step[]) => all.map((s) => ("acts" in s && s.acts ? { ...s, acts: s.acts.map((a) => ({ ...a, say: f(a.say) })) } : s) as Step);
  const wrong: [string, string, (all: Step[]) => Step[]][] = [
    ["the capacitor one row off", "hal-stepper-a4988", eachAct((s) => next(s, "에, 띠"))],
    ["a wire moved to the wrong hole", "app-robot-arm", eachAct((s) => (s.includes("빼서") ? next(s, "에 꽂기") : s))],
    ["the supply's − at a +", "app-robot-arm", eachAct((s) => (s.includes("5V 전원의 −") ? s.replace("− 줄 잇기", "+ 줄 잇기") : s))],
    ["no −", "app-robot-arm", (all) => all.filter((s) => s.key !== "supply:-")],
    ["one + at the board", "app-robot-arm", (all) => all.map((s) => (s.kind === "wire" && s.to.startsWith("5V 전원") ? { ...s, to: "보드의 5V" } : s))],
    ["another pin of the board", "hal-relay", (all) => all.map((s) => (s.kind === "wire" ? { ...s, to: s.to.replace(/^보드의 D\d+/, "보드의 D99") } : s))],
  ];
  for (const [what, example, change] of wrong) {
    const [name, circuit] = circuits.find(([n]) => n.includes(example))!;
    const all = steps(circuit);
    const changed = change(all);
    assert.notDeepEqual(changed, all, `${what}: nothing was changed`);
    assert.throws(() => follow(name, circuit, changed), assert.AssertionError, what);
  }
});

test("a pin's reason is given once, and a driver's two GNDs are told apart", () => {
  for (const [name, p] of circuits) for (const s of steps(p)) if (s.kind === "wire" && s.full) assert.ok(s.full.split("하나만 꽂을 수").length <= 2, `${name}: ${s.full}`);
  for (const example of ["app-bluetooth-home", "app-conveyor"]) {
    const both = steps(circuits.find(([n]) => n.includes(example))![1]).find((s) => s.kind === "wire" && s.acts?.length === 5);
    assert.match((both as { full: string }).full, /^.+ · .+[과와] .+ · .+에는 이미 선이 있고/, example);
  }
  const cap = steps(circuits.find(([n]) => n.includes("hal-stepper-a4988"))![1]).find((s) => s.key.startsWith("add:")) as { acts: { say: string }[] };
  assert.ok(cap.acts.some((a) => a.say.includes("VMOT 바로 옆 GND")));
});

test("no two things are told to go into one hole, and no pin takes two jumpers", () => {
  for (const [name, p] of circuits) {
    const holes = new Set<string>();
    for (const s of steps(p)) {
      const ends = s.kind === "place" ? s.legs.map((l) => l.hole) : s.kind === "wire" ? [s.from, s.to] : [];
      // (A row's holes have no numbers here.)
      for (const h of ends.filter((h) => /브레드보드 [a-j]\d+$/.test(h))) {
        assert.ok(!holes.has(h), `${name}: ${h}`);
        holes.add(h);
      }
      if (s.kind === "wire" && s.full) assert.doesNotMatch(s.full, /undefined|null/, name);
    }
  }
});

test("what the drawing does without and the table does not is said", () => {
  const says = (name: string) => {
    const p = circuits.find(([n]) => n.includes(name))![1];
    return { needs: (m.needsOf(m.onTable(p)) as Need[]).map((x) => x.key), steps: steps(p) };
  };
  const wire1 = says("hal-onewire-multi");
  assert.ok(wire1.needs.includes("add:ds18b20"));
  assert.deepEqual(wire1.steps.filter((s) => s.key.startsWith("add:")).map((s) => s.kind === "more" && s.acts.length), [1]);
  const driver = says("hal-stepper-a4988");
  assert.ok(driver.needs.includes("extra"));
  assert.deepEqual(driver.steps.flatMap((s) => (s.key.startsWith("add:") && s.kind === "more" ? s.acts.map((a) => Object.keys(a)[1]) : [])), ["join", "join", "across"]);
  assert.ok(says("hal-stepper-a4988").needs.includes("add:a4988"));
  const legs = says("app-quadruped");
  assert.ok(legs.needs.includes("supply"));
  assert.ok(legs.steps.some((s) => s.kind === "wire" && s.to === "5V 전원의 +" && s.note));
  assert.ok(!says("hal-relay").needs.includes("supply"));
  const car = says("app-line-follower").needs;
  assert.ok(car.some((k) => k.startsWith("with:모터용 전지")) && !car.includes("supply"));
  // A breadboard with nothing in it is not to be bought.
  const board = { id: "b", kind: "breadboard-half", x: 0, y: 0, props: {} };
  assert.deepEqual((m.needsOf(m.onTable(full({ parts: [board], wires: [] } as unknown as Project))) as Need[]).map((x) => x.key), []);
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
        assert.ok((x.volts ?? []).every((v) => x.pins!.includes(v)), name);
        for (const pin of x.pins ?? []) assert.match(pin, /^([AD]\d+|P[A-H]\d+)$/, name);
      }
    }
  }
});

test("what is moved or turned is not said to be pressed, and a joystick's axes are voltages", () => {
  const key = (example: string) => {
    const p = circuits.find(([n]) => n.includes(example))![1];
    const list: Symptom[] = m.symptomsOf(p.parts, m.devicesOf(m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: unknown) => ({ pins })))), m.partNames(p.parts));
    return list.find((s) => s.id === "key")!.tries.filter((x) => x.press);
  };
  for (const e of ["app-pan-tilt", "hal-joystick-oled", "lesson-joystick-servos"]) assert.deepEqual(key(e).map((x) => x.volts), [["A0", "A1"]], e);
  for (const e of ["app-pan-tilt", "app-door-alarm"]) assert.match(key(e)[0].say, /움직일 때/);
  assert.match(key("app-kitchen-timer")[0].say, /돌리거나 누르는 동안만/);
  assert.match(key("app-keypad-lock")[0].say, /누르는 동안만/);
  assert.match(key("hal-relay")[0].say, /누를 때/);
  assert.deepEqual(key("hal-relay")[0].volts, []);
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
