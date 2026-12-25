// Work kept on this phone: the wires chosen and the code changed in a lesson
// or an example, for the next time it is opened, and the user's own circuits
// ("내 회로"). IndexedDB, next to the lessons' progress.
import { idbDelete, idbEntries, idbGet, idbUpdate, serialize, type FirmwareRef } from "../editor/project";
import type { Project } from "../editor/model";
import type { TaskWork } from "../share/task";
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
  /** The goals reached with it ("도전"). */
  done?: string[];
  /** The task it is for ("과제"). */
  task?: TaskWork;
}

const key = (id: string) => `phone:${id}`;
export const loadWork = (id: string) => idbGet<Work>(key(id));
export const dropWork = (id: string) => idbDelete(key(id));
export const toWork = (project: Project, rest: Omit<Work, "project">): Work => ({ project: serialize(project), ...rest });

/** What of the kept work another tab may have changed. */
export const mark = (w: Work | undefined) => w && w.project + JSON.stringify(w.picks);
/** The kept work as this tab last read or wrote it (`mark`). */
export interface Known {
  mark?: string;
}
/** Keep it, unless another tab has kept something else meanwhile: false then, and nothing is written. */
export async function saveWork(id: string, work: Work, known: Known): Promise<boolean> {
  let mine = true;
  await idbUpdate<Work>(key(id), (old) => {
    mine = !old || mark(old) === known.mark;
    if (!mine) return undefined;
    known.mark = mark(work);
    return work;
  });
  return mine;
}
/** Another tab has kept something else since. */
export async function changedElsewhere(id: string, known: Known): Promise<boolean> {
  const old = await loadWork(id);
  return !!old && mark(old) !== known.mark;
}

/** The work as it was at a build that succeeded, or when it was left for an earlier one. */
export interface State {
  at: number;
  work: Work;
  /** Not a build: left for an earlier state, or the other one when a backup was put back ("before": what was here). */
  left?: true | "backup" | "before";
}
const STATES = 12;
const statesKey = (id: string) => `phone-states:${id}`;
/** The last is the newest. */
export const loadStates = async (id: string): Promise<State[]> => (await idbGet<State[]>(statesKey(id))) ?? [];
export const dropStates = (id: string) => idbDelete(statesKey(id));
export const addState = (id: string, work: Work, left?: State["left"]) =>
  idbUpdate<State[]>(statesKey(id), (old = []) => {
    const last = old[old.length - 1];
    if (last && last.work.project === work.project) return undefined;
    return [...old, { at: Math.max(Date.now(), (last?.at ?? 0) + 1), work, ...(left ? { left } : {}) }].slice(-STATES);
  });

/** The user's own circuits are kept as `my:<id>`. */
export const MY = "my:";
export interface MyCircuit {
  id: string;
  name: string;
  at: number;
  /** The task it is for, and what was given (`TaskWork.given`). */
  task?: { id: string; given?: string; startedAt: string; note: string };
}
/** The last changed first. */
export const listMine = async (): Promise<MyCircuit[]> =>
  (await idbEntries<Work>(key(MY)))
    .map(([k, w]) => ({ id: k.slice(key(MY).length), name: w.name ?? "", at: w.at ?? 0, ...(w.task ? { task: { id: w.task.task.id, given: w.task.given, startedAt: w.task.startedAt, note: w.task.task.note.trim().split("\n")[0] } } : {}) }))
    .sort((a, b) => b.at - a.at);
export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
