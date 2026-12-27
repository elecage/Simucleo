// The core writes its warnings in English; src/sim/warnings.ts has their
// Korean. Every warning in the Rust source must have a pair there.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadAppModel } from "../scripts/appmodel.mjs";
import type { Project } from "../src/editor/model.ts";
import { EN } from "../src/i18n/en/index.ts";
import { koreanLine, PAIRS, warningText } from "../src/sim/warnings.ts";

const crates = join(import.meta.dirname, "../../crates");
const read = (p: string) => readFileSync(join(crates, p), "utf8").split("#[cfg(test)]")[0];
/** A Rust format string with a value in every placeholder. */
const sample = (s: string) => s.replace(/\\"/g, '"').replace(/\{\{/g, "{").replace(/\{[^{}]*\}/g, "1");

test("every pair's English entry is the core's text", () => {
  for (const [en, ko] of PAIRS) assert.equal(EN[ko], en);
});

test("every pair has the same values in both languages", () => {
  const names = (s: string) => [...s.matchAll(/\{(\w+)/g)].map((m) => m[1]).sort();
  for (const [en, ko] of PAIRS) assert.deepEqual(names(ko), names(en), ko);
});

test("every circuit warning of the core has Korean", () => {
  const missing: string[] = [];
  let n = 0;
  for (const f of readdirSync(join(crates, "circuit/src")).filter((x) => x.endsWith(".rs"))) {
    // The text of a warning, wherever it is made: warnings.insert(format!("…")),
    // self.warn(format!("…")), warning = Some(format!("…")) and so on.
    const made = /(?:warnings\s*\.\s*(?:insert|push)|bad_values\.push|\.warn|warning\s*\.\s*get_or_insert(?:_with)?|warning = Some)\s*\(\s*(?:\|\|\s*\{?\s*)?(?:format!\(\s*)?"((?:[^"\\]|\\.)*)"/g;
    for (const m of read(`circuit/src/${f}`).matchAll(made)) {
      n++;
      const s = sample(m[1]);
      // "1: 1" passes on what a device said, which is looked at in its own file.
      if (s === "1: 1") continue;
      // A choice inside the text (high/low, CASET/RASET) is one of its values here.
      const fits = [s, `1: ${s}`].some((x) => [x, x.replace("output 1", "output high"), x.replace("CLK 1", "CLK high"), x.replace(/past the 1 1/, "past the 1 rows"), x.replace("least 1", "least 1 ms (1)")].some((y) => koreanLine(y)));
      if (!fits) missing.push(`${f}: ${m[1]}`);
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(n > 45, `${n} warnings found`);
});

test("every stop reason of the core has Korean", () => {
  const src = read("nucleo/src/diagnose.rs");
  const bits = [...src.matchAll(/"([A-Z_0-9]{4,}: [^"]+)"/g)].map((m) => m[1]);
  assert.ok(bits.length >= 15);
  for (const b of bits) assert.ok(koreanLine(b), b);
});

test("a stop reason is translated line by line", () => {
  assert.equal(
    warningText("stuck in HardFault — faulting instruction at 0x08000123 <main>\n  DIVBYZERO: division by zero with DIV_0_TRP set\n  something new"),
    "HardFault에서 멈췄습니다. 폴트가 발생한 명령어: 0x08000123 <main>\n  DIVBYZERO: DIV_0_TRP가 설정된 상태에서 0으로 나눔\n  something new",
  );
  assert.equal(warningText("led1: 40 mA exceeds the LED's 20 mA — add a series resistor"), "led1: LED에 40 mA가 흐릅니다. 최대 20 mA이니 저항을 직렬로 연결하세요");
});

// ------------------------------------------------------- a button on the table
const WASM = join(import.meta.dirname, "../src/wasm/pkg/simucleo_wasm_bg.wasm");
const ELF = join(import.meta.dirname, "../../firmware/hal-button-exti/build/hal-button-exti.elf");
const skip = (!existsSync(WASM) && "run npm run wasm") || (!existsSync(ELF) && "run make -C firmware/hal-button-exti");

async function button(change: (p: Project) => void) {
  const m = await loadAppModel();
  const wasm = await import("../src/wasm/pkg/simucleo_wasm.js");
  wasm.initSync({ module: readFileSync(WASM) });
  const project = JSON.parse(readFileSync(join(import.meta.dirname, "../examples/hal-button-exti.simucleo.json"), "utf8")) as Project;
  change(project);
  const sim = new wasm.Simulator();
  sim.loadElf(new Uint8Array(readFileSync(ELF)));
  sim.setWiring(JSON.stringify(m.toCircuit(project)), JSON.stringify(m.busCatalog()), JSON.stringify(m.boardSignals()));
  sim.runForMs(100);
  sim.takeConsole();
  for (let i = 0; i < 4; i++) {
    sim.press("sw1", true);
    sim.runForMs(100);
    sim.press("sw1", false);
    sim.runForMs(100);
  }
  return { presses: (sim.takeConsole().match(/D2 pressed/g) ?? []).length, warnings: JSON.parse(sim.frame()).circuitWarnings as string[] };
}

test("one press is one interrupt, several with bounce on", { skip }, async () => {
  assert.deepEqual(await button(() => {}), { presses: 4, warnings: [] });
  const b = await button((p) => (p.parts.find((q) => q.id === "sw1")!.props.bounce = "on"));
  assert.ok(b.presses > 6, `${b.presses} counts for 4 presses`);
  assert.deepEqual(b.warnings, []);
});

test("a button on an input without a pull resistor is warned about", { skip }, async () => {
  const b = await button((p) => (p.wires.find((w) => w.a.pin === "D2")!.a.pin = "D8"));
  assert.equal(b.presses, 0);
  assert.equal(b.warnings.length, 1);
  assert.match(warningText(b.warnings[0]), /^PA9: sw1을 누르지 않았을 때 .*플로팅/);
});
