// "과제": what a teacher asks of a circuit, sent in a share link with what the
// student starts from, and the results file the student sends back (the one of
// the lessons, so the teacher's views read it). Pure; test/task.test.ts.
import { resultsJson, type LessonProgress, type ResultsFile } from "../lessons/progress.ts";
import { validateLesson } from "../lessons/validate.ts";
import { WIRING_TYPES, type WiringCheck } from "../lessons/types.ts";
import { t } from "../i18n/index.ts";

export interface TaskGoal {
  /** Of phone/challenges.ts. */
  id: string;
  title: string;
  /** As the teacher read it (the student's own circuit words it anew). */
  goal: string;
}
export interface Task {
  id: string;
  title: string;
  note: string;
  goals: TaskGoal[];
  wiring: WiringCheck[];
}
/** A task a student has started. */
export interface TaskWork {
  task: Task;
  startedAt: string;
  /** How often a goal was tried. */
  attempts: number;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** A task from a link, which anyone can have made; undefined: there is none, or it asks nothing. */
export function readTask(raw: unknown, kinds: Set<string>): Task | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Partial<Record<keyof Task, unknown>>;
  if (typeof r.id !== "string" || !ID.test(r.id)) return undefined;
  const goals = (Array.isArray(r.goals) ? r.goals : []).slice(0, 30).flatMap((g: Partial<TaskGoal> | null) => (typeof g?.id === "string" && /^[a-z0-9]{1,20}$/.test(g.id) ? [{ id: g.id, title: text(g.title, 80), goal: text(g.goal, 400) }] : []));
  const wiring = (Array.isArray(r.wiring) ? r.wiring : []).slice(0, 60).filter((c): c is WiringCheck => {
    if (!c || !(WIRING_TYPES as readonly unknown[]).includes(c.type)) return false;
    return !validateLesson({ id: "x", title: "x", level: "x", goal: "x", order: 0, start: "empty", steps: [{ title: "x", text: "x", checks: [c] }] }, kinds).length;
  });
  if (!goals.length && !wiring.length) return undefined;
  return { id: r.id, title: text(r.title, 60) || t("과제"), note: text(r.note, 1000), goals: goals.filter((g, i) => goals.findIndex((x) => x.id === g.id) === i), wiring };
}

export interface TaskCheck {
  label: string;
  pass: boolean;
  hint?: string;
}

/** The results of a task, as of a lesson: the wiring first, then the goals. */
export function taskResults(work: TaskWork, wiring: TaskCheck[], done: string[], student: string, now: string): ResultsFile {
  const { task } = work;
  const steps: [string, TaskCheck[]][] = [];
  if (wiring.length) steps.push([t("배선"), wiring]);
  if (task.goals.length) steps.push([t("목표"), task.goals.map((g) => ({ label: g.title, pass: done.includes(g.id) }))]);
  const all = steps.flatMap(([, checks], step) => checks.map((c, i) => ({ ...c, step, key: `${step}.${i}` })));
  const progress: LessonProgress = {
    id: task.id,
    title: task.title,
    startedAt: work.startedAt,
    attempts: work.attempts,
    ...(all.every((c) => c.pass) ? { completedAt: now } : {}),
    checks: Object.fromEntries(all.map(({ key, step, label, pass, hint }) => [key, { step, label, pass, at: now, ...(hint && !pass ? { hint } : {}) }])),
  };
  return resultsJson({ [task.id]: progress }, student.trim(), now, [], { [task.id]: steps.map(([title]) => title) });
}
