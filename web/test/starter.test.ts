// "새 프로젝트" on the phone: parts wired by themselves, the program that
// goes with them, and the snippets put into it. The second half builds them
// with the shipped compiler and runs them (as m33-toolchain.test.ts:
// skipped without it, except with SIMUCLEO_TOOLCHAIN_TEST=1).
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { buildProject, installSdk } from "../src/code/build.ts";
import { prepare, type ClangModule } from "../src/code/toolchain.ts";
import type { PinRef, PlacedPart, Project } from "../src/editor/model.ts";
import type { Insertion, Snippet, SnippetGroup } from "../src/phone/snippets.ts";

const m = await loadAppModel();
const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const wiredOf = (p: Project) => m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: PinRef[]) => ({ pins })));
const circuit = (...kinds: string[]): Project =>
  kinds.reduce((p, k) => {
    const r = m.addWired(p, k);
    assert.ok(r, `${k} is wired`);
    return r.project;
  }, m.defaultProject());
const program = (p: Project): string => m.starterCode(m.devicesOf(wiredOf(p)), "test");
const apply = (text: string, i: Insertion) => [...i.changes].reverse().reduce((s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to), text);
const lineOf = (text: string, needle: string) => text.slice(0, text.indexOf(needle)).split("\n").length;
const KINDS = Object.keys(m.RECIPES);

test("3.3 V and 5 V are taken from the pins with those names, never from AREF", () => {
  const all = [...KINDS.map((k) => [k]), ...KINDS.flatMap((a) => KINDS.map((b) => [a, b])), ["dht", "lcd-i2c"], ["ldr", "led-5mm"], ["hc-sr04", "buzzer-passive", "led-5mm"]];
  let supplied = 0;
  for (const kinds of all) {
    let p = m.defaultProject();
    for (const k of kinds) p = m.addWired(p, k)?.project ?? p;
    const board = p.parts.find((x: { kind: string }) => x.kind === "nucleo-f401re").id;
    const pins = p.wires.flatMap((w: { a: { part: string; pin: string }; b: { part: string; pin: string } }) => [w.a, w.b]).filter((r: { part: string }) => r.part === board).map((r: { pin: string }) => r.pin);
    for (const pin of pins) assert.ok(!/^(AREF|IOREF|CN10_7)$/.test(pin), `${kinds}: ${pin}`);
    supplied += Number(pins.includes("3V3"));
  }
  assert.ok(supplied > 50);
});


/** The board's signals on the net of a part's pin. */
const at = (p: Project, part: string, pin: string) => {
  const net: PinRef[] = m.projectNets(p).find((n: PinRef[]) => n.some((q) => q.part === part && q.pin === pin)) ?? [];
  return [...new Set(net.filter((q) => q.part === "nucleo").map((q) => m.BOARD_PINS.find((b: { id: string }) => b.id === q.pin)?.signal))];
};

test("every recipe wires all of its supply pins, and no two signals together", () => {
  for (const kind of KINDS) {
    const p = circuit(kind);
    const nets: PinRef[][] = m.projectNets(p);
    for (const net of nets) {
      const signals = new Set(net.filter((q) => q.part === "nucleo").map((q) => m.BOARD_PINS.find((b: { id: string }) => b.id === q.pin)?.signal).filter((s) => s !== "NC"));
      assert.ok(signals.size <= 1, `${kind}: ${[...signals]} joined`);
    }
    for (const part of p.parts.slice(2)) {
      const pins: string[] = m.PART_BY_KIND[part.kind].pins.map((q: { id: string }) => q.id);
      for (const pin of pins.filter((x) => /^GND$|^VCC$|^VS$|^V\+$/.test(x))) {
        const got = at(p, part.id, pin);
        assert.equal(got.length, 1, `${kind}: ${part.id}.${pin}`);
        assert.equal(got[0] === "GND", pin === "GND", `${kind}: ${part.id}.${pin} on ${got}`);
      }
    }
    assert.equal(m.addWired({ parts: [], wires: [] }, kind), null, "no board");
  }
});

test("parts that set a timer's frequency do not share one, in whatever order they come", () => {
  const TIMER: Record<string, number> = { D2: 1, D7: 1, D8: 1, D3: 2, D6: 2, D5: 3, D9: 3, D11: 3, D12: 3, D10: 4 };
  const PIN: Record<string, string> = { servo: "SIG", "neopixel-ring": "DIN", "buzzer-passive": "+" };
  const kinds = Object.keys(PIN);
  for (const other of KINDS.filter((k) => !kinds.includes(k)))
    for (const [a, b, c] of kinds.flatMap((x) => kinds.flatMap((y) => kinds.map((z) => [x, y, z]))).filter((o) => new Set(o).size === 3)) {
      const p = circuit(other, a, b, c);
      const timers = m.devicesOf(wiredOf(p)).filter((d) => PIN[d.kind]).map((d) => TIMER[d.pins[PIN[d.kind]]]);
      assert.equal(new Set(timers.filter(Boolean)).size, 3, `${other}, ${a}, ${b}, ${c}: ${timers}`);
    }
});

test("parts stand clear of each other, on the breadboard while it has room", () => {
  const p = circuit("led-5mm", "led-5mm", "led-5mm", "led-5mm", "led-5mm", "tact-switch", "potentiometer", "servo", "hc-sr04", "oled-ssd1306");
  const [, bb, ...parts] = p.parts;
  const box = (q: PlacedPart) => ({ x: q.x, y: q.y, r: q.x + m.PART_BY_KIND[q.kind].w, b: q.y + m.PART_BY_KIND[q.kind].h });
  const inside = (q: PlacedPart) => q.x >= bb.x && q.x < bb.x + m.PART_BY_KIND[bb.kind].w;
  assert.ok(parts.filter((q) => q.kind === "led-5mm").every(inside));
  assert.ok(!inside(parts.find((q) => q.kind === "servo")!));
  parts.forEach((a, i) => parts.slice(i + 1).forEach((b) => {
    const [p1, p2] = [box(a), box(b)];
    assert.ok(p1.r <= p2.x || p2.r <= p1.x || p1.b <= p2.y || p2.b <= p1.y, `${a.id} on ${b.id}`);
  }));
  // Every LED its own pin and colour.
  const leds = m.devicesOf(wiredOf(p)).filter((d: { kind: string }) => d.kind === "led-5mm");
  assert.equal(new Set(leds.map((d: { pins: { A: string } }) => d.pins.A)).size, 5);
  assert.deepEqual(leds.slice(0, 3).map((d: { props: { color: string } }) => d.props.color), ["red", "green", "yellow"]);
});

test("a part goes into a circuit that is there already: free pins, and the rails as they are", () => {
  const p: Project = JSON.parse(readFileSync(join(web, "examples/app-morse.simucleo.json"), "utf8"));
  const before = wiredOf(p);
  const r = m.addWired(p, "led-5mm")!;
  const after = wiredOf(r.project);
  for (const [pin, parts] of Object.entries(before)) if (parts.length) assert.deepEqual(after[pin], parts, pin);
  assert.deepEqual(at(r.project, r.id, "K"), ["GND"]);
  assert.deepEqual(before[m.BOARD_PINS.find((b: { id: string }) => b.id === r.pins[0]).signal] ?? [], []);
  // No pin left: said, not wired somewhere.
  let full = circuit("neopixel-ring");
  assert.equal(m.addWired(full, "neopixel-ring"), null);
  for (let i = 0; i < 6; i++) full = m.addWired(full, "potentiometer")!.project;
  assert.equal(m.addWired(full, "potentiometer"), null);
});

test("a snippet goes to the end of the main loop with what it needs, once", () => {
  const p = circuit("led-5mm", "tact-switch");
  const text = `#include "kit.h"\n\nint main(void)\n{\n  kit_init();\n  while (1)\n  {\n    wait_ms(10); /* } */\n  }\n}\n`;
  const all: Snippet[] = m.snippetGroups(text, wiredOf(p)).flatMap((g: SnippetGroup) => g.snippets);
  const pick = (code: string) => all.find((s) => s.code.includes(code))!;
  const one = m.insertSnippet(text, pick("button_pressed"), null)!;
  const a = apply(text, one);
  assert.equal(
    a,
    `#include "kit.h"\n\nstatic Button button = {D4};\n\nint main(void)\n{\n  kit_init();\n  while (1)\n  {\n    wait_ms(10); /* } */\n    if (button_pressed(&button))\n    {\n      \n    }\n  }\n}\n`,
  );
  // The next one goes between the braces, and sets its pin up once.
  const inside = a.slice(0, one.cursor).split("\n").length;
  const b = apply(a, m.insertSnippet(a, pick("pin_toggle(D7)"), inside)!);
  assert.match(b, /kit_init\(\);\n {2}pin_out\(D7\);\n/);
  assert.match(b, /\{\n {6}pin_toggle\(D7\);\n {6}wait_ms\(500\);\n {4}\}/);
  const c = apply(b, m.insertSnippet(b, pick("pin_write(D7, 1)"), null)!);
  assert.equal(c.match(/pin_out\(D7\)/g)!.length, 1);
  // Every one keeps the braces in order and gets a name of its own.
  let d = c;
  for (const s of [...all, ...all]) d = apply(d, m.insertSnippet(d, s, null)!);
  assert.equal(d.split("{").length, d.replace("/* } */", "").split("}").length);
  assert.match(d, /static uint32_t timer2;/);
});

test("under the line chosen; not outside a function, nor between a head and its brace", () => {
  const text = `#include "main.h"\n#define N 3\n\nint main(void)\n{\n  HAL_Init();\n  while (1)\n  {\n    if (x)\n    {\n      a();\n    }\n  }\n}\n`;
  const under = (needle: string) => m.insertUnder(text, lineOf(text, needle));
  assert.equal(under("#define"), null);
  assert.equal(under("int main"), null);
  assert.equal(under("HAL_Init"), 6);
  assert.equal(under("while"), 8);
  assert.equal(under("if (x)"), 10);
  assert.equal(under("a();"), 11);
  assert.equal(m.insertUnder(text, 14), null, "the end of main");
  assert.equal(m.insertUnder(text, null), null);
  // No loop, no line: nowhere.
  assert.equal(m.insertSnippet("int x;\n", { id: "", label: "", code: "a();" }, null), null);
});

test("HAL code gets the HAL's calls, and its pin set up if it was not", () => {
  const p = circuit("led-5mm");
  const text = readFileSync(join(web, "../firmware/hal-blinky/main.c"), "utf8");
  const groups: SnippetGroup[] = m.snippetGroups(text, wiredOf(p));
  const s = groups.flatMap((g) => g.snippets).find((x) => x.code.includes("GPIO_PIN_SET"))!;
  assert.equal(s.code, "HAL_GPIO_WritePin(GPIOA, GPIO_PIN_8, GPIO_PIN_SET);");
  const out = apply(text, m.insertSnippet(text, s, null)!);
  assert.match(out, /MX_\w+_Init\(\);\n {2}HAL_GPIO_Init\(GPIOA, &\(GPIO_InitTypeDef\)\{\.Pin = GPIO_PIN_8/);
  assert.ok(!groups.some((g) => g.snippets.some((x) => /pin_write|wait_ms/.test(x.code))));
  assert.ok(groups.some((g) => g.snippets.some((x) => x.code.includes("B1_Pin"))), "the button it uses");
});

// ------------------------------------------------------------- built and run
const pub = join(web, "public");
const MANIFEST = join(pub, "toolchain", "manifest.json");
const WASM = join(web, "src/wasm/pkg/simucleo_wasm_bg.wasm");
const skip = process.env.SIMUCLEO_TOOLCHAIN_TEST === "1" ? false : (!existsSync(MANIFEST) && "run npm run editor") || (!existsSync(WASM) && "run npm run wasm");

describe("built with the shipped compiler", { skip, timeout: 240_000 }, () => {
  let build: (text: string) => Promise<Uint8Array>;
  let Simulator: typeof import("../src/wasm/pkg/simucleo_wasm.js").Simulator;
  before(async () => {
    const mod = (await import(pathToFileURL(join(pub, "toolchain", "clang.js")).href)) as ClangModule;
    const loaded = await prepare(mod, JSON.parse(readFileSync(MANIFEST, "utf8")), async (url, onBytes) => {
      const b = new Uint8Array(readFileSync(join(pub, url)));
      onBytes(b.length);
      return b;
    });
    const s = loaded.module.createSession();
    await installSdk(s, loaded.sdk);
    const written = new Set<string>();
    build = async (text) => {
      const r = await buildProject(s, [{ path: "Core/Src/main.c", text }], written);
      assert.deepEqual(r.diagnostics.map((d) => `${text.split("\n")[(d.line ?? 1) - 1]}: ${d.message}`), []);
      assert.ok(r.ok && r.elf, r.log);
      return r.elf;
    };
    const wasm = await import("../src/wasm/pkg/simucleo_wasm.js");
    wasm.initSync({ module: readFileSync(WASM) });
    Simulator = wasm.Simulator;
  });

  const run = (elf: Uint8Array, project: Project) => {
    const sim = new Simulator();
    sim.loadElf(elf);
    const wire = () => sim.setWiring(JSON.stringify(m.toCircuit(project)), JSON.stringify(m.busCatalog()), JSON.stringify(m.boardSignals()));
    wire();
    // (Brightness and sound are means since the last frame: it is read once.)
    let f = JSON.parse(sim.frame());
    return {
      sim,
      set(id: string, props: Record<string, number>) {
        Object.assign(project.parts.find((q) => q.id === id)!.props, props);
        wire();
      },
      /** The console of the next `ms`. */
      after(ms: number): string {
        sim.takeConsole();
        for (let t = 0; t < ms; t += 50) assert.equal(sim.runForMs(50), "");
        f = JSON.parse(sim.frame());
        assert.deepEqual([...f.circuitWarnings, ...f.warnings], [], project.parts.map((q) => q.kind).join());
        return sim.takeConsole();
      },
      visual: (id: string) => f.parts.find((v: { id: string }) => v.id === id),
    };
  };

  // What makes each input say "on", and what does not.
  const INPUT: Record<string, [off: Record<string, number>, on: Record<string, number>]> = {
    potentiometer: [{ position: 0.1 }, { position: 0.9 }],
    ldr: [{ lux: 5000 }, { lux: 5 }],
    "temp-sensor": [{ temp: 20 }, { temp: 35 }],
    "soil-moisture": [{ moisture: 90 }, { moisture: 0 }],
    "ir-obstacle": [{ distance: 30 }, { distance: 5 }],
    "hc-sr04": [{ distance: 100 }, { distance: 10 }],
    dht: [{ humidity: 40 }, { humidity: 80 }],
    joystick: [{ x: 0.5 }, { x: 1 }],
    "tact-switch": [{}, {}],
    "touch-ttp223": [{}, {}],
    pir: [{ motion: 0 }, { motion: 1, person: 0.7 }],
  };
  test("each input switches an LED on and off", async () => {
    for (const [kind, [off, on]] of Object.entries(INPUT)) {
      const p = circuit(kind, "led-5mm");
      const id = p.parts[2].id;
      const led = p.parts.find((q) => q.kind === "led-5mm")!.id;
      const r = run(await build(program(p)), p);
      r.set(id, off);
      assert.match(r.after(kind === "pir" ? 8000 : 4500), /on 0\r\n$/, kind);
      if (kind === "tact-switch" || kind === "touch-ttp223") r.sim.press(id, true);
      if (kind === "pir") {
        r.set(id, { person: 0.3, motion: 1 });
        r.after(300);
      }
      r.set(id, on);
      assert.match(r.after(2700), /on 1\r\n/, kind);
      r.after(100);
      assert.ok(r.visual(led).brightness[0] > 0.05, `${kind}: the LED is lit`);
      r.sim.free();
    }
  });

  test("each output and display does something", async () => {
    const shows: Record<string, (v: Record<string, never>) => unknown> = {
      servo: (v) => Math.abs(v.angle - 180) < 8,
      "fan-5v": (v) => v.on > 0.9,
      "buzzer-passive": (v) => v.on > 0,
    };
    for (const kind of ["led-5mm", "buzzer-passive", "servo", "neopixel-ring", "fan-5v", "oled-ssd1306", "lcd-i2c", "tm1637"]) {
      const p = circuit("tact-switch", kind);
      const r = run(await build(program(p)), p);
      const part = p.parts.find((q) => q.kind === kind)!.id;
      r.after(1000);
      const idle = JSON.stringify(r.visual(part));
      r.sim.press(p.parts[2].id, true);
      r.after(1500);
      const v = r.visual(part);
      assert.notEqual(JSON.stringify(v), idle, `${kind} changes`);
      if (shows[kind]) assert.ok(shows[kind](v), `${kind}: ${JSON.stringify(v)}`);
      r.sim.free();
    }
  });

  test("all the outputs at once: each still works, whatever came first", async () => {
    const outputs = ["servo", "neopixel-ring", "buzzer-passive", "led-5mm", "tm1637", "lcd-i2c", "fan-5v"];
    for (const kinds of [outputs, [...outputs].reverse()]) {
      const p = circuit("potentiometer", ...kinds);
      const r = run(await build(program(p)), p);
      const id = (kind: string) => p.parts.find((q) => q.kind === kind)!.id;
      const seen: string[][] = [];
      for (const position of [0.1, 0.9]) {
        r.set(id("potentiometer"), { position });
        assert.match(r.after(3000), /on [01]\r\n.*on [01]\r\n/s, "the program goes on");
        r.after(100);
        seen.push(kinds.map((k) => JSON.stringify(r.visual(id(k)))));
      }
      kinds.forEach((k, i) => assert.notEqual(seen[0][i], seen[1][i], `${k} follows the knob`));
      r.sim.free();
    }
  });

  test("every snippet of every part builds, twice over, in kit and HAL code", async () => {
    const hal = readFileSync(join(web, "../firmware/hal-blinky/main.c"), "utf8");
    // (More than the board has pins for: in two halves.)
    const half = Math.ceil(KINDS.length / 2);
    for (const kinds of [KINDS.slice(0, half), [...KINDS.slice(half), "led-5mm"]]) {
      const p = circuit(...kinds);
      for (const start of [program(p), hal]) {
        let text = start;
        const snippets: Snippet[] = m.snippetGroups(text, wiredOf(p)).flatMap((g: SnippetGroup) => g.snippets);
        assert.ok(snippets.length > 5);
        for (const s of [...snippets, ...snippets]) text = apply(text, m.insertSnippet(text, s, null)!);
        await build(text);
      }
    }
  });
});
