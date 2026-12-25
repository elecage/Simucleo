// The zip for STM32CubeIDE of the code in the browser, whichever template it
// is on, with what the site ships for it.
import { packFilesOf } from "../cube/packload.ts";
import { DEFAULT_PACK, packById } from "../cube/packs.ts";
import { exportZip, projectConfig, safeProjectName } from "../cube/tree.ts";
import { writeZipAsync } from "../cube/zipwrite.ts";
import { templateEntries } from "./ideExport.ts";
import type { CodeProject } from "./project.ts";

const fetched = async (url: string) => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
};

export async function ideZip(code: CodeProject, title: string): Promise<{ name: string; data: Uint8Array<ArrayBuffer> }> {
  if (code.template === "cube") {
    const data = await exportZip(code, await packFilesOf(packById(code.drivers).id));
    return { name: `${safeProjectName(projectConfig(code).config.projectName)}.zip`, data: data as Uint8Array<ArrayBuffer> };
  }
  const [pack, sources] = await Promise.all([packFilesOf(DEFAULT_PACK.id), fetched("./examples/sources.json").then((r) => r.json() as Promise<string[]>)]);
  const entries = await templateEntries(code, title, pack, sources, (f) => fetched(`./examples/src/${f}`).then((r) => r.text()));
  return { name: `${safeProjectName(title)}.zip`, data: (await writeZipAsync(entries)) as Uint8Array<ArrayBuffer> };
}
