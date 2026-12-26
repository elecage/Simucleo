// How far one has come with the real circuit: which steps are done and what is
// at hand, by their keys. A step that changed has another key, and is to do again.
import { idbDelete, idbGet, idbUpdate } from "../../editor/project";

const key = (id: string) => `phone-real:${id}`;
export const loadReal = async (id: string): Promise<string[]> => (await idbGet<string[]>(key(id))) ?? [];
export const keepReal = (id: string, done: string[]) => idbUpdate<string[]>(key(id), () => done);
export const dropReal = (id: string) => idbDelete(key(id));
