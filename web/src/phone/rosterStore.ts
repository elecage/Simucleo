// The classes of this phone (roster.ts).
import { idbGet, idbUpdate } from "../editor/project";
import { readRosters, type Roster } from "./roster";

const ROSTERS = "rosters";
export const loadRosters = async () => readRosters(await idbGet<unknown>(ROSTERS));
export const changeRosters = (f: (all: Roster[]) => Roster[]) => idbUpdate<unknown>(ROSTERS, (old) => f(readRosters(old)));
