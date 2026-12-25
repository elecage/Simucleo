// "도전 과제": every goal can be reached (its answer is built with the shipped
// compiler and judged as on the phone) and is not reached by the program one
// starts from. And the help for one who is stuck: messages and pins.
import { before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { buildProject, installSdk, type BuildResult } from "../src/code/build.ts";
import { errorHelp, helpAll } from "../src/code/errorHelp.ts";
import { prepare, type ClangModule } from "../src/code/toolchain.ts";
import type { PinRef, Project } from "../src/editor/model.ts";
import type { Challenge, Sample } from "../src/phone/challenges.ts";
import type { PinIssue } from "../src/phone/pinCheck.ts";

const m = await loadAppModel();
const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const circuit = (...kinds: string[]): Project => kinds.reduce((p, k) => m.addWired(p, k)!.project, m.defaultProject());
const devices = (p: Project) => m.devicesOf(m.wiredPinsOf(p.parts, m.projectNets(p).map((pins: PinRef[]) => ({ pins }))));
const program = (p: Project): string => m.starterCode(devices(p), "test");
const change = (text: string, edits: [string | RegExp, string][]) =>
  edits.reduce((s, [a, b]) => {
    const out = s.replace(a, () => b);
    assert.notEqual(out, s, `${a} is in the program`);
    return out;
  }, text);

const KINDS = Object.keys(m.RECIPES);
/** Any two parts that can be in one circuit. */
const PAIRS = KINDS.flatMap((a) => KINDS.map((b) => [a, b])).filter(([a, b]) => a !== b || m.RECIPES[a].max > 1);

test("goals fit the parts; none for parts there are not", () => {
  const ids = (...kinds: string[]) => m.challengesFor(devices(circuit(...kinds))).map((c: Challenge) => c.id);
  assert.deepEqual(ids(), []);
  assert.deepEqual(ids("led-5mm"), ["b1"]);
  assert.deepEqual(ids("tact-switch", "led-5mm"), ["calm", "b1", "invert", "blink", "hold", "toggle"]);
  assert.deepEqual(ids("servo", "potentiometer"), ["calm", "reverse", "gate"]);
  assert.ok(ids("hc-sr04", "buzzer-passive", "tact-switch").includes("mute"));
  // Whatever two parts: every goal says all it has to.
  for (const [a, b] of PAIRS)
      for (const c of m.challengesFor(devices(circuit(a, b))) as Challenge[]) {
        assert.doesNotMatch(c.title + c.goal + c.hint, /undefined|\{\w+[|}]/, `${a} ${b} ${c.id}`);
        assert.ok(c.acts.every((x) => x.at < c.ms));
        assert.equal(typeof c.judge([], ""), "string", `${c.id}: nothing seen is not done`);
      }
});

test("the program one starts from uses every part where it is", () => {
  for (const [a, b] of PAIRS) {
    const p = circuit(a, b);
    const got: PinIssue[] = m.pinCheck(program(p), devices(p));
    assert.deepEqual(got, [], `${a} ${b}`);
  }
});

test("a pin that differs is found, and put right by name", () => {
  const p = circuit("tact-switch", "led-5mm", "potentiometer");
  const d = devices(p);
  const text = program(p);
  const wrong = text.replace(/\bD7\b/g, "D6").replace("{D4}", "{D2}");
  const issues: PinIssue[] = m.pinCheck(wrong, d);
  assert.deepEqual(issues.map((i) => i.fix), [{ from: "D6", to: "D7" }, { from: "D2", to: "D4" }].filter((f) => issues.some((i) => i.fix?.from === f.from)).sort((a, b) => issues.findIndex((i) => i.fix?.from === a.from) - issues.findIndex((i) => i.fix?.from === b.from)));
  assert.equal(issues.length, 2);
  let fixed = wrong;
  for (const i of issues) for (const c of [...m.renamePin(fixed, i.fix)].reverse()) fixed = fixed.slice(0, c.from) + c.insert + fixed.slice(c.to);
  assert.equal(fixed, text);
  // No other pin of the kind in the code: only said. And a pin with nothing on it.
  assert.deepEqual(m.pinCheck(text.replace(/\bD7\b/g, "LED"), d).map((i: PinIssue) => !!i.fix), [false]);
  assert.match(m.pinCheck(text.replace("pin_out(D7);", "pin_out(D7);\n  pin_out(D9);"), d)[0].say, /D9/);
  // A name given to the pin is followed.
  const by = m.pinCheck(wrong.replace(/pin_(out|write)\(D6/g, "pin_$1(LAMP").replace('#include "kit.h"', '#include "kit.h"\n#define LAMP D6'), d);
  assert.deepEqual(by.find((i: PinIssue) => i.fix?.to === "D7")?.fix, { from: "D6", to: "D7" });
  // Exchanged: said, and both put right at once.
  const crossed = text.replace(/\bD7\b|\bD4\b/g, (x) => (x === "D7" ? "D4" : "D7"));
  const [swap, ...more]: PinIssue[] = m.pinCheck(crossed, d);
  assert.ok(swap.fix?.swap && !more.length);
  let back = crossed;
  for (const c of [...m.renamePin(back, swap.fix)].reverse()) back = back.slice(0, c.from) + c.insert + back.slice(c.to);
  assert.equal(back, text);
  // The board's own LED needs no part.
  assert.deepEqual(m.pinCheck(text.replace("pin_out(D7);", "pin_out(D7);\n  pin_out(D13);"), d), []);
  // Not a kit.h program: nothing to say.
  assert.deepEqual(m.pinCheck('#include "main.h"\n', d), []);
});

test("messages: what is not known is left alone; a slip of the pen is found", () => {
  const help = (message: string, line: number | null = null, column: number | null = null, text = "") => errorHelp({ message, line, column }, text);
  assert.equal(help("something nobody has seen"), null);
  assert.equal(help("use of undeclared identifier 'xyzzyx'", 1, 1, "xyzzyx;")!.fix, undefined);
  assert.match(help("undefined symbol: main")!.say, /main\(\)/);
  assert.match(help("undefined symbol: blink_it")!.say, /blink_it/);
});

const pub = join(web, "public");
const MANIFEST = join(pub, "toolchain", "manifest.json");
const WASM = join(web, "src/wasm/pkg/simucleo_wasm_bg.wasm");
const skip = process.env.SIMUCLEO_TOOLCHAIN_TEST === "1" ? false : (!existsSync(MANIFEST) && "run npm run editor") || (!existsSync(WASM) && "run npm run wasm");

describe("built with the shipped compiler", { skip, timeout: 240_000 }, () => {
  let build: (text: string) => Promise<BuildResult>;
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
    build = (text) => buildProject(s, [{ path: "Core/Src/main.c", text }], written);
    const wasm = await import("../src/wasm/pkg/simucleo_wasm.js");
    wasm.initSync({ module: readFileSync(WASM) });
    Simulator = wasm.Simulator;
  });

  /** As the phone does it, in frames of `step` ms. */
  function attempt(elf: Uint8Array, from: Project, c: Challenge, step: number): string | null {
    const project: Project = structuredClone(from);
    const sim = new Simulator();
    const wire = () => sim.setWiring(JSON.stringify(m.toCircuit(project)), JSON.stringify(m.busCatalog()), JSON.stringify(m.boardSignals()));
    sim.loadElf(elf);
    wire();
    const todo = [...c.acts].sort((a, b) => a.at - b.at);
    const samples: Sample[] = [];
    for (let now = 0; now < c.ms; now += step) {
      while (todo.length && todo[0].at <= now) {
        const a = todo.shift()!;
        if ("press" in a) sim.press(a.press, a.down);
        else {
          Object.assign(project.parts.find((q) => q.id === a.set)!.props, a.props);
          wire();
        }
      }
      sim.runForMs(step);
      const f = JSON.parse(sim.frame());
      samples.push({ t: now + step, parts: f.parts });
    }
    const text = sim.takeConsole();
    sim.free();
    return c.judge(samples, text);
  }

  const ON = /bool on = .*;/;
  const RING = "pixels_fill(hsv(level * 360, 1, 0.3f));"; // the ring as the starter code paints it
  /** Each goal's answer, as its hint says it. */
  const CASES: [kinds: string[], answers: Record<string, [string | RegExp, string][]>][] = [
    [
      ["tact-switch", "led-5mm"],
      {
        calm: [["every(&shown, 300)", "every(&shown, 1000)"]],
        b1: [["bool on = pressed;", "bool on = pressed || !pin_read(BUTTON);"]],
        invert: [["bool on = pressed;", "bool on = !(pressed);"]],
        blink: [["bool on = pressed;", "bool on = pressed && (millis() / 250 % 2);"]],
        hold: [["bool on = pressed;", "static uint32_t last;\n    if (pressed) last = millis();\n    bool on = last && millis() - last < 2000;"]],
        toggle: [["bool on = pressed;", "static bool lamp;\n    if (button_pressed(&button)) lamp = !lamp;\n    bool on = lamp;"]],
      },
    ],
    [
      ["hc-sr04", "buzzer-passive", "tact-switch"],
      {
        faster: [[ON, "int step = cm * 20; if (step < 40) step = 40;\n    bool on = cm > 0 && cm < NEAR_CM && (millis() / step % 2);"]],
        mute: [[ON, "bool near = cm > 0 && cm < NEAR_CM;\n    static bool muted;\n    if (button_pressed(&button)) muted = 1;\n    if (!near) muted = 0;\n    bool on = near && !muted;"]],
      },
    ],
    [
      ["potentiometer", "led-5mm", "servo", "neopixel-ring", "lcd-i2c"],
      {
        reverse: [["level * 180", "(1 - level) * 180"]],
        dim: [["pin_out(D7);", "pwm_init(D7, 1000);"], ["pin_write(D7, on);", "pwm_write(D7, level);"]],
        colour: [["pixels_fill(hsv(level * 360, 1, 0.3f));", "pixels_fill(knob > 2000 ? 0x400000 : 0x000040);"]],
        clock: [['lcd_print(1, "on %d", on);', 'lcd_print(1, "%lu", millis() / 1000);']],
      },
    ],
    [
      ["potentiometer", "neopixel-ring"],
      {
        b1: [[ON, "bool on = knob > KNOB_ON || !pin_read(BUTTON);"], [RING, "pixels_fill(on ? 0x402000 : 0);"]],
        invert: [[ON, "bool on = !(knob > KNOB_ON);"], [RING, "pixels_fill(on ? 0x402000 : 0);"]],
        hold: [[ON, "static uint32_t last;\n    if (knob > KNOB_ON) last = millis();\n    bool on = last && millis() - last < 2000;"], [RING, "pixels_fill(on ? 0x402000 : 0);"]],
      },
    ],
    [
      ["pir", "fan-5v"],
      {
        b1: [[ON, "bool on = moving || !pin_read(BUTTON);"]],
        invert: [[ON, "bool on = !moving;"]],
        hold: [[ON, "static uint32_t last;\n    if (moving) last = millis();\n    bool on = last && millis() - last < 2000;"]],
      },
    ],
    [["pir", "led-5mm"], { blink: [[ON, "bool on = moving && (millis() / 250 % 2);"]] }],
    [["led-5mm", "led-5mm"], { b1: [[ON, "bool on = !pin_read(BUTTON);"]], turns: [["pin_write(D8, on);", "pin_write(D8, !on);"]] }],
    [
      ["touch-ttp223", "led-5mm", "tm1637"],
      {
        toggle: [[ON, "static bool lamp, before;\n    if (touched && !before) lamp = !lamp;\n    before = touched;\n    bool on = lamp;"]],
        clock: [["tm1637_number(touched);", "tm1637_number(millis() / 1000);"]],
      },
    ],
    // Two or three parts together.
    [
      ["ldr", "tact-switch", "led-5mm"],
      { both: [[ON, "bool on = dark > DARK && pressed;"]] },
    ],
    [["tact-switch", "touch-ttp223", "led-5mm"], { both: [[ON, "bool on = pressed && touched;"]] }],
    [["potentiometer", "led-5mm"], { latch: [[ON, "static bool state;\n    if (knob > 3000) state = 1;\n    if (knob < 1000) state = 0;\n    bool on = state;"]] }],
    [["temp-sensor", "fan-5v"], { latch: [[ON, "static bool state;\n    if (temp > 32) state = 1;\n    if (temp < 24) state = 0;\n    bool on = state;"]] }],
    [
      ["hc-sr04", "servo"],
      { gate: [[ON, "static uint32_t last;\n    if (cm > 0 && cm < NEAR_CM) last = millis();\n    bool on = last && millis() - last < 2000;"]] },
    ],
    [["potentiometer", "servo"], { gate: [["level * 180", "gate ? 120 : 0"], [ON, "static uint32_t last;\n    if (knob > KNOB_ON) last = millis();\n    bool gate = last && millis() - last < 2000;\n    bool on = gate;"]] }],
    [
      ["hc-sr04", "led-5mm", "buzzer-passive"],
      { escalate: [[ON, "bool on = cm > 0 && cm < NEAR_CM;\n    static uint32_t since;\n    if (!on) since = millis();"], ["on ? 1000 : 0", "on && millis() - since > 2000 ? 1000 : 0"]] },
    ],
    [["led-5mm", "led-5mm", "led-5mm"], { traffic: [[ON, "int step = millis() / 1000 % 3;\n    bool on = step == 0;"], ["pin_write(D8, on);", "pin_write(D8, step == 1);"], ["pin_write(D2, on);", "pin_write(D2, step == 2);"]] }],
    [["tact-switch", "tm1637"], { count: [[ON, "static int count;\n    if (button_pressed(&button)) count++;\n    bool on = pressed;"], ["tm1637_number(pressed);", "tm1637_number(count);"]] }],
    [["touch-ttp223", "lcd-i2c"], { count: [[ON, "static int count;\n    static bool before;\n    if (touched && !before) count++;\n    before = touched;\n    bool on = touched;"], ['lcd_print(1, "on %d", on);', 'lcd_print(1, "%d", count);']] }],
    [
      ["potentiometer", "oled-ssd1306"],
      {
        alarm: [["oled_show();", "if (on) oled_rect(0, 0, 128, 64, true);\n      oled_show();"]],
        bar: [["oled_show();", "oled_bar(0, 48, 128, 16, adc_read(A0) / 4095.0f);\n      oled_show();"]],
      },
    ],
    [
      ["dht", "led-5mm", "oled-ssd1306"],
      {
        b1: [[ON, "bool on = humidity > HUMID || !pin_read(BUTTON);"]],
        invert: [[ON, "bool on = !(humidity > HUMID);"]],
        blink: [[ON, "bool on = humidity > HUMID && (millis() / 250 % 2);"]],
        alarm: [["oled_show();", "if (on) oled_rect(0, 0, 128, 64, true);\n      oled_show();"]],
      },
    ],
    [["joystick", "led-5mm"], { invert: [[ON, "bool on = !(joy_x > 3000);"]], hold: [[ON, "static uint32_t last;\n    if (joy_x > 3000) last = millis();\n    bool on = last && millis() - last < 2000;"]] }],
    ...["ldr", "temp-sensor", "soil-moisture", "ir-obstacle"].map((k): (typeof CASES)[number] => [[k, "led-5mm"], { blink: [[ON, "bool cond = (" + "COND" + ");\n    bool on = cond && (millis() / 250 % 2);"]] }]),
  ];
  const elfOf = async (text: string) => {
    const r = await build(text);
    assert.ok(r.ok && r.elf, r.log);
    return r.elf;
  };
  for (const [kinds, answers] of CASES)
    test(`${kinds.join(" + ")}: reached by the answers, not by the start`, async () => {
      const p = circuit(...kinds);
      const start = program(p);
      const elf = await elfOf(start);
      const list: Challenge[] = m.challengesFor(devices(p));
      for (const [id, edits] of Object.entries(answers)) {
        const c = list.find((x) => x.id === id);
        assert.ok(c, `${id} is asked`);
        assert.notEqual(attempt(elf, p, c, 20), null, `${id}: not yet`);
        const cond = /bool on = (.*);/.exec(start)![1];
        const done = await elfOf(change(start, edits).replace("COND", cond));
        if (id === "both") for (const one of kinds.map((_, i) => i).slice(0, 2)) assert.notEqual(attempt(await elfOf(change(start, [[ON, `bool on = ${cond.split(" || ")[one]};`]])), p, c, 20), null, "one alone is not enough");
        for (const step of [16, 60]) assert.equal(attempt(done, p, c, step), null, `${id}, ${step} ms a frame`);
      }
      // What is asked and has no answer above still is not done from the start.
      for (const c of list) assert.notEqual(attempt(elf, p, c, 20), null, `${c.id}: not yet`);
    });

  test("the slips of a beginner: said in plain words, and put right with a tap", async () => {
    const p = circuit("tact-switch", "led-5mm");
    const good = program(p);
    const slip = async (edits: [string | RegExp, string][]) => {
      const text = change(good, edits);
      const r = await build(text);
      const d = r.diagnostics.find((x) => x.severity === "error") ?? r.diagnostics[0];
      assert.ok(d, "a message");
      const h = errorHelp(d, text);
      assert.ok(h, `help for: ${d.message}`);
      if (h.fix) {
        const again = await build(text.slice(0, h.fix.from) + h.fix.insert + text.slice(h.fix.to));
        assert.deepEqual(again.diagnostics.map((x) => x.message), [], `after "${h.fix.label}"`);
        assert.ok(again.ok);
      }
      return h;
    };
    assert.ok((await slip([["pin_write(D7, on);", "pin_write(D7, on)"]])).fix, "no ;");
    // (After words in Korean: the column counts bytes.)
    assert.ok((await slip([["pin_write(D7, on);", "/* 켜기 */ pin_write(D7, on)"]])).fix, "no ; after Korean");
    assert.ok((await slip([["pin_write(D7, on);", "pin_wirte(D7, on);"]])).fix, "a call");
    assert.ok((await slip([["pin_write(D7, on);", "/* 켜기 */ pin_write(D7, On);"]])).fix, "a name");
    assert.ok((await slip([["pin_write(D7, on);", "pin_write(D7, on;"]])).fix, "no )");
    assert.ok((await slip([[/\}\s*$/, ""]])).fix, "no } at the end");
    assert.ok((await slip([["bool on = pressed;", "bool on = pressed;\n    if (on = 1) on = 0;"]])).fix, "= for ==");
    assert.match((await slip([["wait_ms(10);", "wait_ms();"]])).say, /1개.*0개|모자/);
    assert.match((await slip([["wait_ms(10);", "wait_ms(10);\n  }\n}\nwait_ms(10);\n{"]])).say, /함수 밖/);
    assert.match((await slip([["bool on = pressed;", "bool on = pressed;\n    bool on = 1;"]])).say, /두 번/);
    assert.match((await slip([['"kit.h"', '"kit2.h"']])).say, /kit2\.h/);
    assert.match((await slip([["wait_ms(10);", "blink_all();"]])).say, /blink_all/);
    const fixes = async (edits: [string | RegExp, string][]) => {
      const text = change(good, edits);
      const r = await build(text);
      assert.ok(!r.ok);
      return helpAll(r.diagnostics, () => text).map((h) => ({ ...h, text }));
    };
    // A variable that was never made is no slip of `int` or `static`.
    for (const v of ["cnt = cnt + 1;", "state = !state;"]) for (const h of await fixes([["wait_ms(10);", v]])) assert.ok(!h.fix && /int (cnt|state) = 0;/.test(h.say!), h.say);
    for (const h of await fixes([["wait_ms(10);", "for (int i = 0, i < 5, i++) pin_write(D7, i);"]])) assert.ok(!h.fix, h.fix?.label);
    assert.match((await fixes([["wait_ms(10);", "for (int i = 0, i < 5, i++) pin_write(D7, i);"]]))[0].say!, /for/);
    // Whatever is offered for the first message builds, or leaves less wrong; nothing else is offered for its line.
    for (const [bad, ok] of [["pin_write(D7, on)；", "pin_write(D7, on);"], ["delay(10);", "wait_ms(10);"], ["pin_write(D7, HIGH);", "pin_write(D7, 1);"], ["pin_write(D7, True);", "pin_write(D7, true);"], ["if (on) wait_ms(1);\n    elseif (!on) wait_ms(2);", "else if (!on) wait_ms(2);"], ["If (on) wait_ms(2);", "if (on) wait_ms(2);"]]) {
      const got = (await fixes([["pin_write(D7, on);", bad]])).filter((h) => h.fix);
      assert.equal(got.length, 1, bad);
      const { fix, text } = got[0];
      const after = text.slice(0, fix!.from) + fix!.insert + text.slice(fix!.to);
      assert.ok(after.includes(ok), bad);
      assert.ok((await build(after)).ok, bad);
    }
    // Never a ; or ) in the middle of a line: that can build and do something else.
    for (const [bad, say] of [["wait_ms 10;", /괄호/], ["pin_write(D7 on);", /쉼표/], ["on = pressed 1;", /빠진 기호|괄호/]] as const) {
      const [h] = await fixes([["pin_write(D7, on);", bad]]);
      assert.ok(!h.fix, bad);
      assert.match(h.say!, say, bad);
    }
    for (const [from, bad, ok] of [["pin_write(D7, on);", "if (on) wait_ms(1);\n    else (!on) { wait_ms(2); }", "else if (!on) {"], ["bool on = pressed;", "bool on = pressed and !pin_read(BUTTON);", "pressed && !pin"], ["pin_write(D7, on);", "if (pressed =< 1) wait_ms(2);", "pressed <= 1"], ["pin_write(D7, on);", "if (pressed { wait_ms(2); }", "pressed ){"]]) {
      const got = (await fixes([[from, bad]])).filter((h) => h.fix);
      assert.equal(got.length, 1, bad);
      const { fix, text } = got[0];
      const after = text.slice(0, fix!.from) + fix!.insert + text.slice(fix!.to);
      assert.ok(after.includes(ok), after.slice(fix!.from - 30, fix!.to + 30));
      assert.ok((await build(after)).ok, bad);
    }
    // An inner } that is missing: its line is named, and none is put at the end.
    for (const bad of ["if (on)\n    {\n      pin_toggle(LED);", "if (on) {\n      pin_toggle(LED);"]) {
      const got = await fixes([["pin_write(D7, on);", `${bad}\n    pin_write(D7, on);`]]);
      assert.ok(got.every((h) => !h.fix), bad);
      const lines = got[0].text.split("\n");
      const line = Number(/(\d+)번째 줄/.exec(got.find((h) => /번째 줄/.test(h.say ?? ""))!.say!)![1]);
      assert.match(lines[line - 1], /\{/);
      assert.match(lines.slice(line - 2, line).join(), /if \(on\)/);
    }
    assert.match((await slip([["pin_write(D7, on);", "if (on); { wait_ms(2); }"]])).say, /;를 지우세요/);
    assert.match((await slip([["pin_write(D7, on);", "Serial.println(1);"]])).say, /printf/);
    assert.ok((await fixes([[/printf\("button[^"]*"/, 'printf("button']])).every((h) => !h.fix), "no } for a \"");
    assert.match((await slip([["bool on = pressed;", "float cm = 5;\n    bool on = millis() / (cm * 20) % 2;"]])).say, /정수/);
    assert.match((await slip([["int main(void)", "int start(void)"]])).say, /main\(\)/);
    assert.match((await slip([['printf("button', "printf(\"button\n"]])).say, /닫는/);
  });
});
