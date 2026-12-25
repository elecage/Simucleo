// The tasks sent from this phone, as they were sent: to put into a course, and
// to know what has been set before anyone hands it in.
import { idbGet, idbUpdate } from "../editor/project";
import type { Task } from "../share/task";

export interface SentTask {
  task: Task;
  /** What is given: a project file. */
  project: string;
  /** The work it was made from: what else was sent from it is likely the same task, checked otherwise. */
  from?: string;
  at: number;
}
export const SENT = "tasks-sent";
export const loadSent = async (): Promise<SentTask[]> => (await idbGet<SentTask[]>(SENT)) ?? [];
/** What was sent from the same circuit after a task (another one by its id: other things are checked). */
export function newerOf(id: string, sent: SentTask[]): SentTask | undefined {
  const s = sent.find((x) => x.task.id === id);
  const last = s?.from && sent.find((x) => x.from === s.from);
  return last && last.at > s.at ? last : undefined;
}
/** The one sent last comes first; the same task again takes its place. */
export const addSent = (s: SentTask) => idbUpdate<SentTask[]>(SENT, (old = []) => [s, ...old.filter((x) => x.task.id !== s.task.id)].slice(0, 100));
