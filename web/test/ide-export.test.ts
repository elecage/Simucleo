// The project "CubeIDE 프로젝트로 내보내기" makes of a kit.h, a HAL, a FatFs
// and a FreeRTOS program builds with arm-none-eabi-gcc as its .cproject says,
// and does what the example does.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { templateEntries, templateFiles } from "../src/code/ideExport.ts";
import type { CodeProject } from "../src/code/project.ts";
import type { Template } from "../src/code/sdk.ts";
import { DEFAULT_PACK } from "../src/cube/packs.ts";
import { packFiles } from "../scripts/cube-pack.mjs";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");
const FW = join(web, "..", "firmware");
const LIST = join(web, "public", "examples", "sources.json");
const WASM = join(web, "src/wasm/pkg/simucleo_wasm_bg.wasm");
const required = process.env.SIMUCLEO_TOOLCHAIN_TEST === "1";
const hasGcc = spawnSync("arm-none-eabi-gcc", ["--version"]).status === 0;
const skip = required ? false : (!existsSync(LIST) && "run npm run examples") || (!existsSync(WASM) && "run npm run wasm") || (!hasGcc && "needs arm-none-eabi-gcc");

const project = (name: string, template: Template = "hal"): CodeProject => ({
  template,
  files: readdirSync(join(FW, name))
    .filter((f) => /\.[ch]$/.test(f) && f !== "ffconf.h")
    .map((f) => ({ path: `Core/${f.endsWith(".h") ? "Inc" : "Src"}/${f}`, text: readFileSync(join(FW, name, f), "utf8") })),
});

test("only what the program needs goes in", () => {
  const all = ["hal-common/Inc/kit.h", "hal-common/Inc/main.h", "hal-common/Src/kit_core.c", "hal-common/Src/stm32f4xx_it.c", "freertos-common/Src/stm32f4xx_it.c", "vendor/freertos/tasks.c", "vendor/fatfs/ff.c", "hal-blinky/main.c"];
  const to = (text: string, template: "hal" | "rtos" = "hal") => [...templateFiles({ template, files: [{ path: "Core/Src/main.c", text }] }, all).entries()].map((e) => e.join(" > "));
  assert.deepEqual(to('#include "main.h"'), ["hal-common/Inc/main.h > Core/Inc/main.h", "hal-common/Src/stm32f4xx_it.c > Core/Src/stm32f4xx_it.c"]);
  assert.ok(to('#include "kit.h"').includes("hal-common/Src/kit_core.c > Core/Src/kit_core.c"));
  assert.ok(to('#include "ff.h"').some((x) => x.includes("FatFs")));
  const rtos = to('#include "cmsis_os2.h"', "rtos");
  assert.ok(rtos.includes("freertos-common/Src/stm32f4xx_it.c > Core/Src/stm32f4xx_it.c") && !rtos.some((x) => x.startsWith("hal-common/Src/stm32f4xx_it.c")));
});

async function exported(p: CodeProject, title: string): Promise<Uint8Array> {
  const entries = await templateEntries(p, title, packFiles(FW, DEFAULT_PACK.id), JSON.parse(readFileSync(LIST, "utf8")), async (f) => readFileSync(join(FW, f), "utf8"));
  const dir = mkdtempSync(join(tmpdir(), "ide-"));
  try {
    for (const f of entries) {
      mkdirSync(dirname(join(dir, f.path)), { recursive: true });
      writeFileSync(join(dir, f.path), f.data);
    }
    const root = join(dir, entries[0].path.split("/")[0]);
    // The folders to build and to look for headers in are the .cproject's own.
    const cproject = readFileSync(join(root, ".cproject"), "utf8");
    const folders = [...cproject.matchAll(/kind="sourcePath" name="(\w+)"/g)].map((m) => m[1]);
    const includes = [...cproject.matchAll(/value="\.\.\/([^"]+)"/g)].map((m) => `-I${m[1]}`);
    const paths = entries.map((e) => e.path.slice(e.path.indexOf("/") + 1));
    const sources = paths.filter((x) => folders.includes(x.split("/")[0]) && /\.(c|s)$/.test(x));
    const r = spawnSync("arm-none-eabi-gcc", [
      "-mcpu=cortex-m4", "-mthumb", "-mfpu=fpv4-sp-d16", "-mfloat-abi=hard", "-std=gnu11", "-g3", "-O0", "-DDEBUG", "-DUSE_HAL_DRIVER", "-DSTM32F401xE", "-ffunction-sections", "-fdata-sections",
      ...includes, ...sources, "-TSTM32F401RETX_FLASH.ld", "--specs=nosys.specs", "--specs=nano.specs", "-Wl,--gc-sections", "-Wl,--start-group", "-lc", "-lm", "-Wl,--end-group", "-o", "app.elf",
    ], { cwd: root, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return new Uint8Array(readFileSync(join(root, "app.elf")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function consoleOf(elf: Uint8Array): Promise<string> {
  const { initSync, Simulator } = await import("../src/wasm/pkg/simucleo_wasm.js");
  initSync({ module: readFileSync(WASM) });
  const sim = new Simulator();
  sim.loadElf(elf);
  sim.runForMs(1500);
  return sim.takeConsole();
}

for (const [name, template] of [["app-plant-watering"], ["hal-uart-printf"], ["hal-spi-sd-logger"], ["freertos-two-tasks", "rtos"], ["hal-bootloader", "boot"]] as [string, Template?][])
  test(`${name} as a CubeIDE project`, { skip, timeout: 120_000 }, async () => {
    const [here, there] = [await consoleOf(await exported(project(name, template), "내 project 1")), await consoleOf(new Uint8Array(readFileSync(join(FW, name, "build", `${name}.elf`))))];
    const first = (s: string) => s.replace(/\d+/g, "#").split("\n").slice(0, 2).join("\n");
    assert.ok(there.length > 5, "the example prints");
    assert.equal(first(here), first(there));
  });

test("bare-blinky as a CubeIDE project: its own start-up, no drivers", { skip, timeout: 60_000 }, async () => {
  const elf = await exported(project("bare-blinky", "bare"), "bare");
  const { initSync, Simulator } = await import("../src/wasm/pkg/simucleo_wasm.js");
  initSync({ module: readFileSync(WASM) });
  const sim = new Simulator();
  sim.loadElf(elf);
  let toggles = 0;
  for (let i = 0, last = sim.pin("A", 5); i < 1200; i++) {
    sim.runForMs(1);
    if (sim.pin("A", 5) !== last) toggles++;
    last = sim.pin("A", 5);
  }
  assert.ok(toggles > 2, `toggles ${toggles}`);
});
