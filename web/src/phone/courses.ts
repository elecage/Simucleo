// "수업 묶음" on the phone: those kept here, and how far their tasks are.
import { idbEntries, idbGet, idbUpdate, parse } from "../editor/project";
import { canonicalJson } from "../lessons/integrity";
import type { Lesson } from "../lessons/types";
import { evaluateWiring } from "../lessons/wiring";
import type { Course, Started } from "../share/course";
import { context } from "./lessons";
import type { SentTask } from "./sentTasks";
import { MY, type Work } from "./work";

export interface KeptCourse {
  course: Course;
  /** Made here: it can be changed and sent. */
  own?: true;
}
export const COURSES = "courses";
export const loadCourses = async (): Promise<KeptCourse[]> => (await idbGet<KeptCourse[]>(COURSES)) ?? [];
/** Over the one of its id, or as the first. */
export const keepCourse = (k: KeptCourse) =>
  idbUpdate<KeptCourse[]>(COURSES, (old = []) => (old.some((x) => x.course.id === k.course.id) ? old.map((x) => (x.course.id === k.course.id ? { ...k, ...(x.own ? { own: true as const } : {}) } : x)) : [k, ...old]));
export const dropCourse = (id: string) => idbUpdate<KeptCourse[]>(COURSES, (old = []) => old.filter((x) => x.course.id !== id));

/** The tasks begun on this phone, the last changed first. */
export async function loadStarted(): Promise<Started[]> {
  const all = await idbEntries<Work>(`phone:${MY}`);
  return all
    .filter(([, w]) => w.task)
    .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
    .map(([key, w]) => {
      const { task } = w.task!;
      const reached = task.goals.every((g) => w.done?.includes(g.id));
      return { circuit: key.slice(`phone:${MY}`.length), task: task.id, done: reached && (!task.wiring.length || wired(w)) };
    });
}
function wired(w: Work): boolean {
  try {
    const ctx = context(parse(w.project).project);
    return w.task!.task.wiring.every((c) => evaluateWiring(c, ctx).pass);
  } catch {
    return false;
  }
}

/** With the lessons of "내 레슨" as they are now, and the tasks as they were sent last; then it is a newer one, for those who have it. */
export function refreshed(c: Course, mine: Lesson[], sent: SentTask[]): Course {
  const items = c.items.map((x) => {
    if ("made" in x) return { made: mine.find((l) => l.id === x.made.id) ?? x.made };
    const s = "task" in x && sent.find((s) => s.task.id === x.task.id);
    return s ? { task: s.task, project: JSON.parse(s.project) } : x;
  });
  return canonicalJson(items) === canonicalJson(c.items) ? c : { ...c, items, changed: new Date().toISOString() };
}
