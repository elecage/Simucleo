// "CubeIDE 프로젝트로 내보내기" of code that builds on the shared template
// (hal-common, with kit.h or FreeRTOS; or on nothing): the student's files, the template's
// sources, which the browser links prebuilt, and the driver bundle, as a
// project STM32CubeIDE opens. Pure; test/ide-export.test.ts builds it with gcc.
import type { PackFile } from "../cube/tree.ts";
import { dotCproject, dotProject, safeProjectName } from "../cube/tree.ts";
import type { CodeProject } from "./project.ts";
import { bootScript } from "./sdk.ts";

const RTOS = "Middlewares/Third_Party/FreeRTOS/Source";
const FATFS = "Middlewares/Third_Party/FatFs/src";

/** Where the template's files (paths under firmware/, as in examples/sources.json) go in this project. */
export function templateFiles(p: CodeProject, sources: string[]): Map<string, string> {
  const text = p.files.map((f) => f.text).join("\n");
  const uses = (header: string) => new RegExp(String.raw`#\s*include\s+["<]${header}\.h[">]`).test(text);
  const [kit, fat, rtos] = [uses("kit"), uses("ff"), p.template === "rtos"];
  const out = new Map<string, string>();
  if (p.template === "bare") return out;
  for (const s of sources) {
    const name = s.slice(s.lastIndexOf("/") + 1);
    const core = name.endsWith(".h") ? `Core/Inc/${name}` : `Core/Src/${name}`;
    if (s.startsWith("hal-common/")) {
      if (name.startsWith("kit") ? kit : name === "font5x7.c" ? kit || /font5x7/.test(text) : !(rtos && name === "stm32f4xx_it.c")) out.set(s, core);
    } else if (rtos && s.startsWith("freertos-common/")) out.set(s, core);
    else if (rtos && (s.startsWith("vendor/freertos/") || s.startsWith("vendor/CMSIS/RTOS2/Include/"))) {
      out.set(s, s.startsWith("vendor/freertos/") ? `${RTOS}/${s.slice("vendor/freertos/".length)}` : `${RTOS}/CMSIS_RTOS_V2/${name}`);
    } else if (fat && /^(vendor\/fatfs\/.*|hal-spi-sd-logger\/ffconf\.h)$/.test(s)) out.set(s, `${FATFS}/${name}`);
  }
  return out;
}

/** Every file of the project, under `<name>/`. `get`: a file of `sources`. */
export async function templateEntries(
  p: CodeProject,
  title: string,
  pack: PackFile[],
  sources: string[],
  get: (path: string) => Promise<string>,
): Promise<{ path: string; data: Uint8Array | string }[]> {
  const name = safeProjectName(title);
  const files = new Map<string, Uint8Array | string>(p.files.map((f) => [f.path, f.text]));
  const from = templateFiles(p, sources);
  const texts = await Promise.all([...from.keys()].map(get));
  // The student's own come first (a main.h that replaces the template's).
  [...from.values()].forEach((to, i) => files.has(to) || files.set(to, texts[i]));
  const bare = p.template === "bare";
  for (const f of pack) {
    if (files.has(f.path) || (bare && !f.path.endsWith(".ld"))) continue;
    files.set(f.path, p.template === "boot" && f.path.endsWith(".ld") ? bootScript(typeof f.data === "string" ? f.data : new TextDecoder().decode(f.data)) : f.data);
  }
  const dirs = [...new Set([...files.keys()].filter((f) => f.startsWith("Middlewares/") && f.endsWith(".h")).map((f) => f.slice(0, f.lastIndexOf("/"))))];
  files.set(".project", dotProject(name));
  // (No drivers in a project without them.)
  files.set(".cproject", bare ? dotCproject(name, dirs).replace(/\s*<entry [^>]*name="Drivers"[^>]*>/g, "") : dotCproject(name, dirs));
  return [...files].map(([path, data]) => ({ path: `${name}/${path}`, data }));
}
