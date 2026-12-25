// Work kept on this phone: the wires chosen and the code changed in a lesson
// or an example, for the next time it is opened, and the user's own circuits
// ("내 회로"). IndexedDB, next to the lessons' progress.
import { idbDelete, idbEntries, idbGet, idbSet, serialize, type FirmwareRef } from "../editor/project";
import type { Project } from "../editor/model";
import type { Picks } from "./wires";

export interface Work {
  /** A project file (without the wires asked for in a lesson). */
  project: string;
  picks: Picks;
  /** A lesson wired by hand: the project has every wire. */
  free?: boolean;
  /** Firmware built from the project's code. */
  elf?: Uint8Array;
  /** Firmware that is neither an example's own nor built here. */
  firmware?: FirmwareRef;
  /** The lesson it belongs to, as it was then (`lessonFingerprint`). */
  def?: string;
  /** Of a circuit of the user's own: its name, and when it was changed (ms). */
  name?: string;
  at?: number;
}

const key = (id: string) => `phone:${id}`;
export const loadWork = (id: string) => idbGet<Work>(key(id));
export const dropWork = (id: string) => idbDelete(key(id));
export const saveWork = (id: string, project: Project, rest: Omit<Work, "project">) => idbSet(key(id), { project: serialize(project), ...rest } satisfies Work);

/** The user's own circuits are kept as `my:<id>`. */
export const MY = "my:";
export interface MyCircuit {
  id: string;
  name: string;
  at: number;
}
/** The last changed first. */
export const listMine = async (): Promise<MyCircuit[]> =>
  (await idbEntries<Work>(key(MY)))
    .map(([k, w]) => ({ id: k.slice(key(MY).length), name: w.name ?? "", at: w.at ?? 0 }))
    .sort((a, b) => b.at - a.at);
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
