// "과제": what a teacher asks of a circuit, sent in a share link with what the
// student starts from, and the results file the student sends back (the one of
// the lessons, so the teacher's views read it). Pure; test/task.test.ts.
import { fnv1a, resultsJson, type LessonProgress, type ResultsFile } from "../lessons/progress.ts";
import { validateLesson } from "../lessons/validate.ts";
import { literalOf } from "../lessons/behaviour.ts";
import { WIRING_TYPES, type BehaviourCheck, type Check, type WiringCheck } from "../lessons/types.ts";
import type { Project } from "../editor/model.ts";
import { t } from "../i18n/index.ts";

export interface TaskGoal {
  /** Of phone/challenges.ts; `own…`: worded by the teacher. */
  id: string;
  title: string;
  /** As the teacher read it (the student's own circuit words it anew). */
  goal: string;
  /** What the teacher's own goal looks at (phone/ownGoals.ts). */
  check?: BehaviourCheck;
}
/** The kinds of check a teacher's own goal can be. */
export const GOAL_TYPES = ["blink", "level", "console", "motion", "display"] as const;
const PATTERNS = { console: "pattern", display: "text" } as const;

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
  /** The project as it was given (`stateOf`): tells a changed task from the same one. */
  given?: string;
  /** The project as it was when a goal was reached, by goal; "": it was not reached when tried again. */
  reached?: Record<string, string>;
}

/** The circuit and the code, without what a hand on a knob changes (values of settings are text). */
export const stateOf = (p: Pick<Project, "parts" | "wires" | "code">): string =>
  fnv1a(JSON.stringify([p.parts.map(({ id, kind, props }) => [id, kind, Object.entries(props).filter(([, v]) => typeof v === "string").sort(([a], [b]) => (a < b ? -1 : 1))]), p.wires.map(({ a, b }) => [a.part, a.pin, b.part, b.pin]), p.code?.files.map(({ path, text }) => [path, text]) ?? []]));

/** Goals reached with another circuit or code than now. `offered`: those the circuit as it is wired can be tried for. */
export function changedSince(work: TaskWork, done: string[], project: Pick<Project, "parts" | "wires" | "code">, offered: string[]): string[] {
  const now = stateOf(project);
  // (A part put elsewhere may have come off its wires: then its goal is not offered.)
  return done.filter((id) => !offered.includes(id) || (work.reached?.[id] !== undefined && work.reached[id] !== now));
}

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** Is it one a goal can be? Texts looked for are plain ones: no pattern of a stranger is run. */
function goalCheck(raw: unknown, kinds: Set<string>): BehaviourCheck | null {
  const c = raw as (BehaviourCheck & Record<string, unknown>) | null;
  if (!c || !(GOAL_TYPES as readonly unknown[]).includes(c.type) || !sound(c, kinds)) return null;
  // (A goal is tried alone: there is no run whose clock it could go by.)
  if (c.when?.kind === "time") return null;
  const pattern = c.type in PATTERNS ? c[PATTERNS[c.type as keyof typeof PATTERNS]] : undefined;
  if (typeof pattern === "string" && (pattern.length > 200 || literalOf(pattern) === null)) return null;
  if (typeof c.count === "number" && !(c.count >= 1 && c.count <= 30)) return null;
  return c;
}
const sound = (c: Check, kinds: Set<string>) => !validateLesson({ id: "x", title: "x", level: "x", goal: "x", order: 0, start: "empty", steps: [{ title: "x", text: "x", checks: [c] }] }, kinds).length;

/** A task from a link, which anyone can have made; undefined: there is none, or it asks nothing. */
export function readTask(raw: unknown, kinds: Set<string>): Task | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Partial<Record<keyof Task, unknown>>;
  if (typeof r.id !== "string" || !ID.test(r.id)) return undefined;
  const goals = (Array.isArray(r.goals) ? r.goals : []).slice(0, 30).flatMap((g: Partial<TaskGoal> | null) => (typeof g?.id === "string" && /^[a-z0-9]{1,20}$/.test(g.id) ? [{ id: g.id, title: text(g.title, 120), goal: text(g.goal, 400), ...(g.check !== undefined ? { check: g.check } : {}) }] : []))
    .flatMap((g) => {
      const check = g.check === undefined ? undefined : goalCheck(g.check, kinds);
      return check === null ? [] : [{ ...g, ...(check ? { check } : {}) }];
    });
  const wiring = (Array.isArray(r.wiring) ? r.wiring : []).slice(0, 60).filter((c): c is WiringCheck => {
    if (!c || !(WIRING_TYPES as readonly unknown[]).includes(c.type)) return false;
    return sound(c, kinds);
  });
  if (!goals.length && !wiring.length) return undefined;
  return { id: r.id, title: text(r.title, 60) || t("과제"), note: text(r.note, 1000), goals: goals.filter((g, i) => goals.findIndex((x) => x.id === g.id) === i), wiring };
}

export interface TaskCheck {
  label: string;
  pass: boolean;
  hint?: string;
  changed?: boolean;
}

/** The results of a task, as of a lesson: the wiring first, then the goals. */
export function taskResults(work: TaskWork, wiring: TaskCheck[], done: string[], changed: string[], student: string, now: string): ResultsFile {
  const { task } = work;
  const steps: [string, TaskCheck[]][] = [];
  if (wiring.length) steps.push([t("배선"), wiring]);
  if (task.goals.length) steps.push([t("목표"), task.goals.map((g) => ({ label: g.title, pass: done.includes(g.id), ...(done.includes(g.id) && changed.includes(g.id) ? { changed: true } : {}) }))]);
  const all = steps.flatMap(([, checks], step) => checks.map((c, i) => ({ ...c, step, key: `${step}.${i}` })));
  const progress: LessonProgress = {
    id: task.id,
    title: task.title,
    startedAt: work.startedAt,
    attempts: work.attempts,
    ...(all.every((c) => c.pass) ? { completedAt: now } : {}),
    checks: Object.fromEntries(all.map(({ key, step, label, pass, hint, changed }) => [key, { step, label, pass, at: now, ...(hint && !pass ? { hint } : {}), ...(changed ? { changed: true as const } : {}) }])),
  };
  return resultsJson({ [task.id]: progress }, student.trim(), now, [], { [task.id]: steps.map(([title]) => title) });
}
