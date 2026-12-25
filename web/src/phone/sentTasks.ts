// The tasks sent from this phone, as they were sent: to put into a course, and
// to know what has been set before anyone hands it in.
import { idbGet, idbUpdate } from "../editor/project";
import type { Task } from "../share/task";

export interface SentTask {
  task: Task;
  /** What is given: a project file. */
  project: string;
  at: number;
}
export const SENT = "tasks-sent";
export const loadSent = async (): Promise<SentTask[]> => (await idbGet<SentTask[]>(SENT)) ?? [];
/** The one sent last comes first; the same task again takes its place. */
export const addSent = (s: SentTask) => idbUpdate<SentTask[]>(SENT, (old = []) => [s, ...old.filter((x) => x.task.id !== s.task.id)].slice(0, 100));
