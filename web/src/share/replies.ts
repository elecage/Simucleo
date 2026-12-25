// The replies kept in this browser (IndexedDB): those sent, and those got.
import { idbGet, idbUpdate } from "../editor/project";
import type { Reply } from "./reply";

const KEEP = 500;
const store = (key: string) => ({
  all: async () => (await idbGet<Reply[]>(key)) ?? [],
  /** One added twice is there once. */
  add: (r: Reply) => idbUpdate<Reply[]>(key, (old = []) => [...old.filter((x) => JSON.stringify(x) !== JSON.stringify(r)), r].slice(-KEEP)),
});
/** What a teacher sent from here, and what a student got here. */
export const sent = store("replies-sent");
export const got = store("replies-got");
