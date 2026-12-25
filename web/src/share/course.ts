// "수업 묶음": lessons and tasks in an order, sent as one link or one file.
// What comes in is read like the lessons and tasks it holds: anyone can have
// made it. Pure; test/course.test.ts.
import { t } from "../i18n/index.ts";
import { parseWith, type CatalogEntry, type ProjectFile } from "../editor/projectFormat.ts";
import { forShare } from "../code/project.ts";
import { normalizeLesson, placeLesson } from "../lessons/mine.ts";
import type { Progress } from "../lessons/progress.ts";
import type { Lesson } from "../lessons/types.ts";
import { validateLesson } from "../lessons/validate.ts";
import { readTask, type Task } from "./task.ts";

export type CourseItem =
  /** One of the lessons everybody has, by its id. */
  | { lesson: string }
  /** A lesson its author made. */
  | { made: Lesson }
  /** A task, with what is given for it. */
  | { task: Task; project: ProjectFile };

export interface Course {
  id: string;
  title: string;
  note: string;
  items: CourseItem[];
  /** When it was last changed (ISO). */
  changed: string;
}
export const COURSE_FORMAT = "simucleo-course";
export const MAX_ITEMS = 40;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
export const isCourse = (raw: unknown): boolean => !!raw && typeof raw === "object" && (raw as { format?: unknown }).format === COURSE_FORMAT;
export const courseFile = (c: Course) => JSON.stringify({ format: COURSE_FORMAT, ...c }, null, 1);

/** What a task is given, as it travels: its sources, not what was built from them. */
export const givenFor = (file: ProjectFile): ProjectFile => {
  const { firmware, code, ...rest } = file;
  return { ...rest, ...(code ? { code: forShare(code) } : {}), ...(firmware?.example ? { firmware: { name: firmware.name, example: firmware.example } } : {}) };
};

export function readItem(raw: unknown, catalog: Record<string, CatalogEntry | undefined>): CourseItem | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const kinds = new Set(Object.keys(catalog));
  if (typeof r.lesson === "string") return ID.test(r.lesson) ? { lesson: r.lesson } : null;
  if (r.made) {
    const made = normalizeLesson(r.made);
    return made && ID.test(made.id) && made.steps.length <= 100 && !validateLesson(r.made, kinds).length ? { made } : null;
  }
  const task = readTask(r.task, kinds);
  if (!task || !r.project || typeof r.project !== "object") return null;
  try {
    const project = givenFor(r.project as ProjectFile);
    if (project.firmware && !/^[A-Za-z0-9][A-Za-z0-9._-]*\.elf$/.test(project.firmware.example!)) delete project.firmware;
    parseWith(JSON.stringify(project), catalog);
    return { task, project };
  } catch {
    return null;
  }
}

/** A course from a link, a file or a backup; undefined: none, or nothing in it can be read. */
export function readCourse(raw: unknown, catalog: Record<string, CatalogEntry | undefined>): { course: Course; bad: number } | undefined {
  const r = raw as Partial<Record<keyof Course, unknown>> | null;
  if (!r || typeof r !== "object" || typeof r.id !== "string" || !ID.test(r.id) || !Array.isArray(r.items)) return undefined;
  const all = r.items.slice(0, MAX_ITEMS).map((x) => readItem(x, catalog));
  const items = all.filter((x): x is CourseItem => x !== null);
  if (!items.length && r.items.length) return undefined;
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  return { course: { id: r.id, title: s(r.title, 60), note: s(r.note, 1000), items, changed: s(r.changed, 40) }, bad: r.items.length - items.length };
}

/**
 * A course as it is kept by the one it came to: its own lessons go into
 * "내 레슨", under another id where theirs is taken, and never over a newer one.
 */
export function settleCourse(c: Course, mine: Lesson[], taken: (id: string) => boolean): { course: Course; lessons: Lesson[] } {
  let list = mine;
  const items = c.items.map((x): CourseItem => {
    if (!("made" in x)) return x;
    const { lesson, is } = placeLesson(list, x.made, taken);
    if (is === "older" || is === "same") return { made: list.find((l) => l.id === lesson.id)! };
    list = [...list.filter((l) => l.id !== lesson.id), lesson];
    return { made: lesson };
  });
  return { course: { ...c, items }, lessons: list };
}

export const itemTitle = (x: CourseItem, titleOf: (id: string) => string | undefined) => ("task" in x ? x.task.title : "made" in x ? x.made.title : (titleOf(x.lesson) ?? x.lesson));

/**
 * What tells tasks of one name apart, for each item (null: its name does):
 * the first thing that differs of what is said to the students, the goals
 * and the parts; else which one of them it is.
 */
export function tellApart(items: CourseItem[], partName: (kind: string) => string | undefined): (string | null)[] {
  const says = [
    (x: CourseItem) => ("task" in x ? x.task.note.trim().split("\n")[0].slice(0, 40) : ""),
    (x: CourseItem) => ("task" in x ? x.task.goals.map((g) => g.title).join(", ").slice(0, 60) : ""),
    (x: CourseItem) => ("task" in x ? [...new Set(x.project.parts.flatMap((p) => partName(p.kind) ?? []))].join(", ").slice(0, 60) : ""),
  ];
  return items.map((x) => {
    if (!("task" in x)) return null;
    const same = items.filter((y) => "task" in y && y.task.title === x.task.title);
    if (same.length < 2) return null;
    const say = says.find((f) => new Set(same.map(f)).size === same.length && same.every(f));
    return say ? say(x) : t("{n}번째", { n: same.indexOf(x) + 1 });
  });
}

/** A task that was started, as far as a table of contents asks. */
export interface Started {
  circuit: string;
  task: string;
  done: boolean;
}
export type State = "done" | "started" | "new";
/** How far an item is. */
export function stateOfItem(x: CourseItem, progress: Progress, started: Started[]): State {
  if ("task" in x) {
    const mine = started.filter((s) => s.task === x.task.id);
    return mine.some((s) => s.done) ? "done" : mine.length ? "started" : "new";
  }
  const p = progress["made" in x ? x.made.id : x.lesson];
  return p?.completedAt ? "done" : p ? "started" : "new";
}
