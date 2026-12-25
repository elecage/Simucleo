// A backup out of this browser's storage, and back into it.
import { idbEntries, idbGet, idbSet } from "../editor/project";
import { addState } from "../phone/work";
import { belongs, merge, type Entries } from "./backup";

export const gather = async (): Promise<Entries> => new Map((await idbEntries<unknown>("")).filter(([k]) => belongs(k)));

/** Put a backup back; how much of it was new here. */
export async function putBack(from: Entries): Promise<number> {
  const { put, states } = merge(await gather(), from);
  for (const [id, s] of states) await addState(id, s.work, true);
  for (const [key, v] of put) await idbSet(key, v);
  // (Written or not: a full or a closed storage says nothing by itself.)
  for (const key of put.keys()) if ((await idbGet(key)) === undefined) throw new Error("storage");
  return put.size + states.length;
}

const LAST = "backup:last";
export const lastBackup = () => idbGet<number>(LAST);
export const backedUp = () => idbSet(LAST, Date.now());
