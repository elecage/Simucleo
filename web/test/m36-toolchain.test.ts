// M36 integration: projects the configuration tool generates build with
// arm-none-eabi-gcc (as STM32CubeIDE would, HAL drivers from the bundled
// STM32CubeF4 sources) and with the in-browser toolchain (clang + ld.lld,
// the "cube" template against the prebuilt HAL), and both ELFs do the same
// thing on the simulator core: LD2 toggles and printf reaches the console,
// a TIM PWM channel gives the configured frequency and duty, the clock tree
// sets the core clock, and every per-peripheral snapshot configuration
// starts without ending in Error_Handler.
//
//   make -C ../firmware/editor-sdk && npm run editor && npm run wasm
//   node --test test/m36-toolchain.test.ts
//
// Skipped when those (or arm-none-eabi-gcc) are missing, except in CI
// (SIMUCLEO_TOOLCHAIN_TEST=1).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildProject, installSdk, type SourceFile } from "../src/code/build.ts";
import { prepare, type ClangModule } from "../src/code/toolchain.ts";
import type { ToolchainManifest } from "../src/code/sdk.ts";
import type { CodeProject } from "../src/code/project.ts";
import { assignPin, nucleoDefaults, type CubeConfig } from "../src/cube/config.ts";
import { applyRegeneration, newCubeProject, projectConfig } from "../src/cube/tree.ts";
import { starterUserCode } from "../src/cube/codegen.ts";
import { setRegion } from "../src/cube/usercode.ts";
import { DEFAULT_PACK } from "../src/cube/packs.ts";
import { loadAppModel } from "../scripts/appmodel.mjs";
import { packFiles } from "../scripts/cube-pack.mjs";
import { snapshotConfigs } from "./m36-configs.ts";

const here = dirname(fileURLToPath(import.meta.url));
const pub = join(here, "..", "public");
const MANIFEST = join(pub, "toolchain", "manifest.json");
const WASM = join(here, "../src/wasm/pkg/simucleo_wasm_bg.wasm");
const FW = join(here, "..", "..", "firmware");
const required = process.env.SIMUCLEO_TOOLCHAIN_TEST === "1";
const hasGcc = spawnSync("arm-none-eabi-gcc", ["--version"]).status === 0;
const skip = required
  ? false
  : (!existsSync(MANIFEST) && "run npm run editor (needs firmware/editor-sdk built)") || (!existsSync(WASM) && "run npm run wasm") || (!hasGcc && "needs arm-none-eabi-gcc");

// ------------------------------------------------------------------ builds

let session: Awaited<ReturnType<typeof setup>> | null = null;
async function setup() {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as ToolchainManifest;
  const mod = (await import(pathToFileURL(join(pub, "toolchain", "clang.js")).href)) as ClangModule;
  const loaded = await prepare(mod, manifest, async (url, onBytes) => {
    const b = new Uint8Array(readFileSync(join(pub, url)));
    onBytes(b.length);
    return b;
  });
  const s = loaded.module.createSession();
  await installSdk(s, loaded.sdk);
  return { s, written: new Set<string>() };
}

/** The in-browser build (as the compiler worker runs it). */
async function wasmBuild(files: SourceFile[], template: "cube" | "hal" = "cube") {
  session ??= await setup();
  const r = await buildProject(session.s, files, session.written, template);
  assert.equal(r.ok, true, r.log);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === "error"), [], r.log);
  return r;
}

/**
 * The project as STM32CubeIDE builds it (Debug: -O0 -g3): every C file of
 * Core/ and the bundle's HAL sources, the start-up file, the linker script.
 */
function gccBuild(p: CodeProject): { elf: Uint8Array; warnings: string } {
  const dir = mkdtempSync(join(tmpdir(), "m36-gcc-"));
  try {
    const files = [...p.files.map((f) => ({ path: f.path, data: new TextEncoder().encode(f.text) })), ...packFiles(FW, p.drivers ?? DEFAULT_PACK.id)];
    for (const f of files) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.data);
    }
    const sources = files.map((f) => f.path).filter((x) => /^(Core|Drivers)\/.*\.(c|s)$/.test(x));
    const args = [
      "-mcpu=cortex-m4", "-mthumb", "-mfpu=fpv4-sp-d16", "-mfloat-abi=hard", "-std=gnu11", "-g3", "-O0", "-Wall",
      "-DDEBUG", "-DUSE_HAL_DRIVER", "-DSTM32F401xE", "-ffunction-sections", "-fdata-sections",
      "-ICore/Inc", "-IDrivers/STM32F4xx_HAL_Driver/Inc", "-IDrivers/STM32F4xx_HAL_Driver/Inc/Legacy", "-IDrivers/CMSIS/Device/ST/STM32F4xx/Include", "-IDrivers/CMSIS/Include",
      ...sources, "-TSTM32F401RETX_FLASH.ld", "--specs=nano.specs", "-Wl,--gc-sections", "-Wl,--start-group", "-lc", "-lm", "-Wl,--end-group", "-o", "app.elf",
    ];
    const r = spawnSync("arm-none-eabi-gcc", args, { cwd: dir, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    // Warnings only from the generated/student files (not ST's drivers).
    const warnings = r.stderr.split("\n").filter((l) => /^Core\/.*warning:/.test(l)).join("\n");
    return { elf: new Uint8Array(readFileSync(join(dir, "app.elf"))), warnings };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ the simulator

async function simulator() {
  const { initSync, Simulator } = await import("../src/wasm/pkg/simucleo_wasm.js");
  initSync({ module: readFileSync(WASM) });
  return new Simulator();
}

/** Run for `ms`; toggles of a pin sampled every `stepMs`, its high share, the console. */
async function run(elf: Uint8Array, ms: number, pin: [string, number] = ["A", 5], stepMs = 1, circuit?: TestProject) {
  const sim = await simulator();
  if (circuit) {
    const model = await loadAppModel();
    sim.setWiring(JSON.stringify(model.toCircuit(circuit)), JSON.stringify(model.busCatalog()), JSON.stringify(model.boardSignals()));
  }
  sim.loadElf(elf);
  let toggles = 0;
  let rising = 0;
  let high = 0;
  let n = 0;
  let last = sim.pin(pin[0], pin[1]);
  for (let t = 0; t < ms; t += stepMs) {
    sim.runForMs(stepMs);
    const now = sim.pin(pin[0], pin[1]);
    if (now !== last) {
      toggles++;
      if (now) rising++;
    }
    if (now) high++;
    n++;
    last = now;
  }
  const where = sim.symbolAt(sim.pc()) ?? "";
  return { toggles, rising, high: high / n, console: sim.takeConsole(), stopped: sim.stopped(), where, clock: sim.clockHz() };
}

/** A project's circuit, handed to the core as the app does. */
interface TestProject {
  parts: { id: string; kind: string; x: number; y: number; props: object }[];
  wires: { id: string; a: { part: string; pin: string }; b: { part: string; pin: string } }[];
}
/** The SD card of examples/hal-sdio-fatfs: without one HAL_SD_Init fails, as on the board. */
const sdCard = () => JSON.parse(readFileSync(join(here, "../examples/hal-sdio-fatfs.simucleo.json"), "utf8")) as TestProject;
/** Jumper wires between header pins of the board. */
const jumpers = (pairs: [string, string][]): TestProject => ({
  parts: [{ id: "nucleo", kind: "nucleo-f401re", x: 0, y: 0, props: {} }],
  wires: pairs.map(([a, b], i) => ({ id: `w${i}`, a: { part: "nucleo", pin: a }, b: { part: "nucleo", pin: b } })),
});

const withUserCode = (p: CodeProject, regions: Record<string, string>): CodeProject => ({
  ...p,
  files: p.files.map((f) => {
    if (f.path !== "Core/Src/main.c") return f;
    let t = f.text;
    for (const [k, v] of Object.entries(regions)) t = setRegion(t, k, v);
    return { ...f, text: t };
  }),
});

// ------------------------------------------------------------------ tests

test("PA5 output + USART2 115200 + user code: LD2 toggles every 100 ms and printf reaches the console (gcc and in-browser build)", { skip, timeout: 300_000 }, async () => {
  const p = withUserCode(newCubeProject(nucleoDefaults("blink")), {
    "2": '\n  printf("start %lu Hz\\r\\n", (unsigned long)HAL_RCC_GetHCLKFreq());\n  ',
    "3": '\n    HAL_GPIO_TogglePin(LD2_GPIO_Port, LD2_Pin);\n    printf("tick %lu\\r\\n", (unsigned long)HAL_GetTick());\n    HAL_Delay(100);\n  }\n  ',
  });
  const gcc = gccBuild(p);
  assert.equal(gcc.warnings, "", "generated code compiles without warnings (-Wall)");
  const wasm = await wasmBuild(p.files);
  for (const [name, elf] of [["gcc", gcc.elf], ["wasm", wasm.elf!]] as const) {
    const r = await run(elf, 1050);
    assert.equal(r.stopped, false, name);
    assert.ok(r.toggles >= 9 && r.toggles <= 12, `${name}: toggles ${r.toggles}`);
    assert.match(r.console, /start 84000000 Hz/, name);
    assert.match(r.console, /tick \d+\r\n/, name);
    assert.ok((r.console.match(/tick/g) ?? []).length >= 9, `${name}: ${r.console}`);
    assert.equal(r.clock, 84_000_000, name);
  }

  // Change the baud rate and regenerate: the user code is kept and the project still builds and blinks.
  const cfg = projectConfig(p).config;
  cfg.usart.USART2!.baud = 9600;
  const q = applyRegeneration(p, cfg);
  const main = q.files.find((f) => f.path === "Core/Src/main.c")!.text;
  assert.match(main, /huart2\.Init\.BaudRate = 9600;/);
  assert.match(main, /HAL_GPIO_TogglePin\(LD2_GPIO_Port, LD2_Pin\);\n    printf\("tick/);
  const again = await run((await wasmBuild(q.files)).elf!, 550);
  assert.ok(again.toggles >= 4 && again.toggles <= 7, `toggles ${again.toggles}`);
});

test("_write() written in main.c takes the place of the one in syscalls.c, as with CubeIDE's weak one", { skip, timeout: 300_000 }, async () => {
  const own = `
int _write(int file, char *ptr, int len)
{
  (void)file;
  HAL_UART_Transmit(&huart2, (uint8_t *)"[own]", 5, HAL_MAX_DELAY);
  HAL_UART_Transmit(&huart2, (uint8_t *)ptr, len, HAL_MAX_DELAY);
  return len;
}
`;
  // A new project: its own syscalls.c. With the starter's __io_putchar() replaced and beside it.
  const starter = newCubeProject(nucleoDefaults("own"));
  const kept = starterUserCode(nucleoDefaults("own"))["0"];
  for (const zero of [own, kept + own]) {
    const p = withUserCode(starter, { "0": zero, "2": '\n  printf("hello\\r\\n");\n  ' });
    for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) assert.match((await run(elf, 50)).console, /\[own\]hello\r\n/, name);
  }
  // An example's project: the prebuilt syscalls.o.
  const main = readFileSync(join(FW, "hal-uart-printf", "main.c"), "utf8").replace(/\nint main\(void\)/, `${own}\nint main(void)`);
  assert.match(main, /_write/);
  assert.match((await run((await wasmBuild([{ path: "Core/Src/main.c", text: main }], "hal")).elf!, 700)).console, /\[own\]/);
  // There too, __io_putchar() takes printf's characters (to SWO, a second UART, ...).
  const put = `\nint __io_putchar(int ch)\n{\n  uint8_t c = ch == 'o' ? '0' : (uint8_t)ch;\n  HAL_UART_Transmit(&huart2, &c, 1, HAL_MAX_DELAY);\n  return ch;\n}\n`;
  const redirected = readFileSync(join(FW, "hal-uart-printf", "main.c"), "utf8").replace(/\nint main\(void\)/, `${put}\nint main(void)`);
  const out = (await run((await wasmBuild([{ path: "Core/Src/main.c", text: redirected }], "hal")).elf!, 700)).console;
  assert.match(out, /0/);
  assert.doesNotMatch(out, /o/);
});

test("TIM2 PWM on PA5 (1 kHz, 25 %) after HAL_TIM_PWM_Start in USER CODE 2: the pin shows that PWM", { skip, timeout: 300_000 }, async () => {
  let c = nucleoDefaults("pwm");
  c = assignPin(c, "PA5", "TIM2_CH1", "LD2");
  c.tim.TIM2 = { ...c.tim.TIM2!, prescaler: 83, period: 999 };
  c.tim.TIM2.channels[0]!.pulse = 250;
  const p = withUserCode(newCubeProject(c), { "2": "\n  HAL_TIM_PWM_Start(&htim2, TIM_CHANNEL_1);\n  " });
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    // 20 ms sampled every 10 µs: 20 periods.
    const r = await run(elf, 20, ["A", 5], 0.01);
    assert.equal(r.stopped, false, name);
    assert.ok(r.rising >= 19 && r.rising <= 21, `${name}: ${r.rising} rising edges in 20 ms`);
    assert.ok(Math.abs(r.high - 0.25) < 0.03, `${name}: high ${r.high}`);
  }
});

test("a timer set up in external clock mode 1 counts the updates of another (TIM3 TRGO → TIM1 ITR2)", { skip, timeout: 300_000 }, async () => {
  const p = withUserCode(newCubeProject(snapshotConfigs().timsync), {
    "2": '\n  HAL_TIM_Base_Start(&htim1);\n  HAL_TIM_PWM_Start(&htim3, TIM_CHANNEL_1);\n  HAL_Delay(100);\n  printf("updates %lu\\r\\n", (unsigned long)__HAL_TIM_GET_COUNTER(&htim1));\n  ',
  });
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    const r = await run(elf, 150);
    assert.equal(r.stopped, false, name);
    // 1 kHz for HAL_Delay(100), which waits 100 to 101 ms.
    assert.match(r.console, /updates 10[01]\b/, `${name}: ${r.console}`);
  }
});

test("an ADC scan started by TIM3's updates lands in memory by DMA, and TIM4 starts injected conversions", { skip, timeout: 300_000 }, async () => {
  const p = withUserCode(newCubeProject(snapshotConfigs().adctrig), {
    PV: "\nstatic uint16_t samples[3];\nstatic volatile uint32_t scans, injected;\n",
    "4": "\nvoid HAL_ADC_ConvCpltCallback(ADC_HandleTypeDef *hadc) { (void)hadc; scans++; }\nvoid HAL_ADCEx_InjectedConvCpltCallback(ADC_HandleTypeDef *hadc) { (void)hadc; injected++; }\n",
    "2": '\n  HAL_ADC_Start_DMA(&hadc1, (uint32_t *)samples, 3);\n  HAL_ADCEx_InjectedStart_IT(&hadc1);\n  HAL_TIM_Base_Start(&htim3);\n  HAL_TIM_Base_Start(&htim4);\n  HAL_Delay(100);\n  printf("scans %lu injected %lu vref %u\\r\\n", (unsigned long)scans, (unsigned long)injected, samples[2]);\n  ',
  });
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    const r = await run(elf, 150);
    const m = /scans (\d+) injected (\d+) vref (\d+)/.exec(r.console);
    assert.ok(m, `${name}: ${r.console}`);
    // 1 kHz and 4 kHz for 100 to 101 ms; VREFINT 1.21 V of 3.3 V.
    assert.ok(Math.abs(Number(m[1]) - 100) <= 2 && Math.abs(Number(m[2]) - 402) <= 6, `${name}: ${r.console}`);
    assert.ok(Math.abs(Number(m[3]) - 1501) < 15, `${name}: ${r.console}`);
  }
});

test("the RTC runs from its initial time, wakes the program every second and the watchdogs are kept fed", { skip, timeout: 300_000 }, async () => {
  const p = withUserCode(newCubeProject(snapshotConfigs().system), {
    PV: "\nstatic volatile uint32_t wakes, alarms;\n",
    "4": "\nvoid HAL_RTCEx_WakeUpTimerEventCallback(RTC_HandleTypeDef *h) { (void)h; wakes++; }\nvoid HAL_RTC_AlarmAEventCallback(RTC_HandleTypeDef *h) { (void)h; alarms++; }\n",
    "2": '\n  uint32_t word = 0x12345678;\n  printf("crc %08lx\\r\\n", (unsigned long)HAL_CRC_Calculate(&hcrc, &word, 1));\n  uint32_t seen = 0;\n  ',
    "3": '\n    HAL_IWDG_Refresh(&hiwdg);\n    HAL_WWDG_Refresh(&hwwdg);\n    if (wakes != seen)\n    {\n      RTC_TimeTypeDef time;\n      RTC_DateTypeDef date;\n      seen = wakes;\n      HAL_RTC_GetTime(&hrtc, &time, RTC_FORMAT_BIN);\n      HAL_RTC_GetDate(&hrtc, &date, RTC_FORMAT_BIN);\n      printf("%02u-%02u-%02u %02u:%02u:%02u alarms %lu\\r\\n", date.Year, date.Month, date.Date, time.Hours, time.Minutes, time.Seconds, (unsigned long)alarms);\n    }\n  }\n  ',
  });
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    const r = await run(elf, 4600, ["A", 5], 50);
    assert.equal(r.stopped, false, name);
    // One start: neither watchdog has reset it.
    assert.equal(r.console.match(/crc/g)?.length, 1, `${name}: ${r.console}`);
    assert.match(r.console, /crc df8a8a2b/, name);
    assert.match(r.console, /27-01-01 00:00:0[01] alarms 1/, `${name}: ${r.console}`);
  }
});

test("I2S: the generated DMA streams run at the sample rate, and both directions pass between I2S2 and I2S3", { skip, timeout: 300_000 }, async () => {
  const speaker = withUserCode(newCubeProject(snapshotConfigs().i2s), {
    PV: "\nstatic int16_t sound[960];\nstatic volatile uint32_t blocks;\n",
    "4": "\nvoid HAL_I2S_TxCpltCallback(I2S_HandleTypeDef *h) { (void)h; blocks++; }\n",
    "2": '\n  HAL_I2S_Transmit_DMA(&hi2s3, (uint16_t *)sound, 960);\n  HAL_Delay(100);\n  printf("blocks %lu\\r\\n", (unsigned long)blocks);\n  ',
  });
  const duplex = withUserCode(newCubeProject(snapshotConfigs().i2sduplex), {
    PV: "\nstatic uint16_t a[16], b[16], fromA[16], fromB[16];\n",
    "2": '\n  for (int i = 0; i < 16; i++)\n  {\n    a[i] = 0xA000 + i;\n    b[i] = 0xB000 + i;\n  }\n  HAL_I2SEx_TransmitReceive_DMA(&hi2s3, b, fromA, 16);\n  HAL_I2SEx_TransmitReceive_DMA(&hi2s2, a, fromB, 16);\n  HAL_Delay(20);\n  printf("%04x %04x %04x %04x\\r\\n", fromA[0], fromA[15], fromB[0], fromB[15]);\n  ',
  });
  // I2S2 (PB12, PB13, PB15, PB14) to I2S3 (PA4, PB3, PB5, PB4).
  const link = jumpers([["CN10_16", "A2"], ["CN10_30", "D3"], ["CN10_26", "D4"], ["CN10_28", "D5"]]);
  for (const [name, build] of [["gcc", async (p: CodeProject) => gccBuild(p).elf], ["wasm", async (p: CodeProject) => (await wasmBuild(p.files)).elf!]] as const) {
    const s = await run(await build(speaker), 150);
    // 480 frames at 48 kHz: 10 ms.
    assert.match(s.console, /blocks (9|10)\r/, `${name}: ${s.console}`);
    const d = await run(await build(duplex), 60, undefined, undefined, link);
    assert.match(d.console, /a000 a00f b000 b00f/, `${name}: ${d.console}`);
  }
});

test("SDIO: the generated code writes and reads a block by DMA on the 4-bit bus", { skip, timeout: 300_000 }, async () => {
  const p = withUserCode(newCubeProject(snapshotConfigs().sdio), {
    PV: "\nstatic uint32_t out[128], in[128];\nstatic volatile int sent, got;\n",
    "4": "\nvoid HAL_SD_TxCpltCallback(SD_HandleTypeDef *h) { (void)h; sent = 1; }\nvoid HAL_SD_RxCpltCallback(SD_HandleTypeDef *h) { (void)h; got = 1; }\n",
    "2": '\n  for (int i = 0; i < 128; i++) out[i] = 0x51000000u + i;\n  HAL_SD_WriteBlocks_DMA(&hsd, (uint8_t *)out, 100, 1);\n  while (!sent || HAL_SD_GetCardState(&hsd) != HAL_SD_CARD_TRANSFER) {}\n  HAL_SD_ReadBlocks_DMA(&hsd, (uint8_t *)in, 100, 1);\n  while (!got) {}\n  printf("%08lx %08lx\\r\\n", (unsigned long)in[0], (unsigned long)in[127]);\n  ',
  });
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    const r = await run(elf, 200, undefined, undefined, sdCard());
    assert.match(r.console, /51000000 5100007f/, `${name}: ${r.console} ${r.where}`);
  }
});

test("a SysTick priority other than 15 is the one the running firmware has, in the in-browser build too", { skip, timeout: 300_000 }, async () => {
  // The in-browser build links a HAL compiled with TICK_INT_PRIORITY 15:
  // HAL_Init() alone would leave SysTick at 15 whatever was configured.
  const c = nucleoDefaults("tickprio");
  c.nvic.SysTick = { enabled: true, preempt: 5, sub: 0 };
  const p = newCubeProject(c);
  for (const [name, elf] of [["gcc", gccBuild(p).elf], ["wasm", (await wasmBuild(p.files)).elf!]] as const) {
    const sim = await simulator();
    sim.loadElf(elf);
    sim.runForMs(20);
    assert.equal(sim.stopped(), false, name);
    // SHPR3[31:24]: SysTick's priority, 4 bits implemented (<< 4).
    assert.equal(sim.readWord(0xe000ed20) >>> 24, 5 << 4, `${name}: SysTick priority`);
  }
});

test("every snapshot configuration builds with gcc (no warnings in Core/) and the in-browser toolchain, and starts without Error_Handler", { skip, timeout: 600_000 }, async () => {
  const failed: string[] = [];
  const configs: Record<string, CubeConfig> = snapshotConfigs();
  for (const [name, c] of Object.entries(configs)) {
    const fresh = newCubeProject(c);
    // The window watchdog has to be refreshed.
    const p = c.wwdg ? withUserCode(fresh, { "3": "\n    HAL_WWDG_Refresh(&hwwdg);\n  }\n  " }) : fresh;
    const gcc = gccBuild(p);
    if (gcc.warnings) failed.push(`${name}: gcc warnings\n${gcc.warnings}`);
    const wasm = await wasmBuild(p.files);
    for (const [kind, elf] of [["gcc", gcc.elf], ["wasm", wasm.elf!]] as const) {
      const r = await run(elf, 200, undefined, undefined, c.sdio && sdCard());
      if (r.stopped || /Error_Handler/.test(r.where)) failed.push(`${name} (${kind}): stopped at ${r.where}`);
      const hclk = name === "clock" ? 42_000_000 : 84_000_000;
      if (r.clock !== hclk) failed.push(`${name} (${kind}): core clock ${r.clock}, expected ${hclk}`);
    }
  }
  assert.deepEqual(failed, []);
});

test("HSE as a crystal (none on the Nucleo): the generated SystemClock_Config ends in Error_Handler, as on the board", { skip, timeout: 300_000 }, async () => {
  const c = nucleoDefaults("xtal");
  c.clock = { ...c.clock, hse: "crystal", pllSource: "HSE", pllM: 8 };
  const p = newCubeProject(c);
  const r = await run((await wasmBuild(p.files)).elf!, 400);
  assert.match(r.where, /Error_Handler/);
});
