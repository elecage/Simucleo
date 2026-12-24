// Work kept on this phone: the wires chosen and the code changed in a lesson
// or an example, for the next time it is opened. IndexedDB, next to the
// lessons' progress.
import { idbGet, idbSet, serialize } from "../editor/project";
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
  /** The lesson it belongs to, as it was then (`lessonFingerprint`). */
  def?: string;
}

const key = (id: string) => `phone:${id}`;
export const loadWork = (id: string) => idbGet<Work>(key(id));
export const dropWork = (id: string) => idbSet(key(id), undefined);
export const saveWork = (id: string, project: Project, rest: Omit<Work, "project">) => idbSet(key(id), { project: serialize(project), ...rest } satisfies Work);
