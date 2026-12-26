// "백업": everything kept in this browser as one file, and back from one.
// A backup is read like any file from a stranger: only what is known, entry by
// entry, and only what is sound. Putting it back takes nothing away: what is
// here already stays, or is kept next to what comes (`merge`).
// Pure; the storage is in backupStore.ts, tests in test/backup.test.ts.
import { parseWith, type CatalogEntry, type FirmwareRef } from "../editor/projectFormat.ts";
import { canonicalJson } from "../lessons/integrity.ts";
import { normalizeLesson } from "../lessons/mine.ts";
import { fnv1a, type CheckRecord, type LessonProgress, type Progress } from "../lessons/progress.ts";
import { parseResults } from "../lessons/teacher.ts";
import type { Lesson } from "../lessons/types.ts";
import type { Kept } from "../phone/results.ts";
import type { State, Work } from "../phone/work.ts";
import { t } from "../i18n/index.ts";
import { ElfError, readElf } from "./elf.ts";
import { readRosters, type Roster } from "../phone/roster.ts";
import { readCourse, readItem, type Course } from "./course.ts";
import { readReply, type Reply } from "./reply.ts";
import { readTask } from "./task.ts";

export const BACKUP_FORMAT = "simucleo-backup";
/** Most a backup may hold (characters). */
export const MAX_BACKUP = 200 * 1024 * 1024;

/** What is kept, by its key in the store. */
export type Entries = Map<string, unknown>;
export type Catalog = Record<string, CatalogEntry | undefined>;

const WORK = /^phone:(my|ex|lesson):[A-Za-z0-9_-]{1,120}$/;
const DRAFT = /^task-draft:my:[A-Za-z0-9_-]{1,120}$/;
const CIRCUIT = /^lesson-circuit:[A-Za-z0-9_-]{1,120}$/;
/** Steps done with the real board (phone/real/kept.ts). */
const REAL = /^phone-real:(my|ex|lesson):[A-Za-z0-9_-]{1,120}$/;
const LESSONS = "lessons:mine";
const PROGRESS = "lessons:progress";
const STUDENT = "lessons:student";
const RESULTS = "phone-results";
const ROSTERS = "rosters";
const COURSES = "courses";
const SENT = "tasks-sent";
const REPLIES = ["replies-sent", "replies-got"];
/** Is it something a backup has? (Not what is made again: the last builds' states, the editor's autosave.) */
export const belongs = (key: string) => WORK.test(key) || DRAFT.test(key) || CIRCUIT.test(key) || REAL.test(key) || [LESSONS, PROGRESS, STUDENT, RESULTS, ROSTERS, COURSES, SENT, ...REPLIES].includes(key);

const b64 = (bytes: Uint8Array) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

export function writeBackup(entries: Entries, now: string): string {
  const kept = [...entries].filter(([k, v]) => belongs(k) && v !== undefined);
  return JSON.stringify({ format: BACKUP_FORMAT, version: 1, at: now, entries: Object.fromEntries(kept) }, (_, v) => (v instanceof Uint8Array ? { b64: b64(v) } : v));
}
/** Does a file's JSON say it is one? */
export const isBackup = (raw: unknown): boolean => !!raw && typeof raw === "object" && (raw as { format?: unknown }).format === BACKUP_FORMAT;

const fromJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};
type Raw = Record<string, unknown>;
const object = (v: unknown): Raw | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : null);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
const strings = (v: unknown, max: number) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length <= 100).slice(0, max) : []);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function elfOf(v: unknown): Uint8Array | undefined {
  const text = object(v)?.b64;
  if (typeof text !== "string") return undefined;
  try {
    const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
    readElf(bytes);
    return bytes;
  } catch (e) {
    if (e instanceof ElfError || e instanceof DOMException) return undefined;
    throw e;
  }
}

function workOf(v: unknown, catalog: Catalog): Work | null {
  const w = object(v);
  if (typeof w?.project !== "string") return null;
  try {
    parseWith(w.project, catalog as Record<string, CatalogEntry | undefined>);
  } catch {
    return null;
  }
  const f = object(w.firmware);
  const firmware: FirmwareRef | undefined =
    f && typeof f.name === "string" && (typeof f.data === "string" || (typeof f.example === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]*\.elf$/.test(f.example)))
      ? { name: str(f.name, 200), ...(typeof f.data === "string" ? { data: f.data } : { example: f.example as string }) }
      : undefined;
  const t = object(w.task);
  const task = t && readTask(t.task, new Set(Object.keys(catalog)));
  const elf = elfOf(w.elf);
  const done = strings(w.done, 100);
  return {
    project: w.project,
    picks: Object.fromEntries(Object.entries(object(w.picks) ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && /^[\w+-]{1,20}$/.test(e[1]))),
    ...(w.free === true ? { free: true } : {}),
    ...(elf ? { elf } : {}),
    ...(firmware ? { firmware } : {}),
    ...(typeof w.def === "string" ? { def: str(w.def, 40) } : {}),
    ...(typeof w.name === "string" ? { name: str(w.name, 60) } : {}),
    ...(typeof w.at === "number" && Number.isFinite(w.at) ? { at: w.at } : {}),
    ...(done.length ? { done } : {}),
    ...(t && task
      ? {
          task: {
            task,
            startedAt: str(t.startedAt, 40),
            attempts: Number.isInteger(t.attempts) ? (t.attempts as number) : 0,
            ...(typeof t.given === "string" ? { given: str(t.given, 40) } : {}),
            ...(object(t.reached) ? { reached: Object.fromEntries(Object.entries(object(t.reached)!).filter((e): e is [string, string] => typeof e[1] === "string")) } : {}),
          },
        }
      : {}),
  };
}

function progressOf(v: unknown): Progress {
  const out: Progress = {};
  for (const [id, x] of Object.entries(object(v) ?? {})) {
    const p = object(x);
    if (!p || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(id) || typeof p.startedAt !== "string") continue;
    const checks: Record<string, CheckRecord> = {};
    for (const [key, y] of Object.entries(object(p.checks) ?? {})) {
      const c = object(y);
      if (!c || !/^\d{1,3}\.\d{1,3}$/.test(key) || typeof c.pass !== "boolean") continue;
      checks[key] = {
        step: Number(key.split(".")[0]),
        label: str(c.label, 400),
        pass: c.pass,
        at: str(c.at, 40),
        ...(typeof c.hint === "string" ? { hint: str(c.hint, 1000) } : {}),
        ...(typeof c.detail === "string" ? { detail: str(c.detail, 1000) } : {}),
      };
    }
    out[id] = {
      id,
      title: str(p.title, 200),
      startedAt: str(p.startedAt, 40),
      ...(typeof p.completedAt === "string" ? { completedAt: str(p.completedAt, 40) } : {}),
      ...(typeof p.gradedAt === "string" ? { gradedAt: str(p.gradedAt, 40) } : {}),
      attempts: Number.isInteger(p.attempts) ? (p.attempts as number) : 0,
      checks,
      ...(typeof p.def === "string" ? { def: str(p.def, 40) } : {}),
      ...(p.phone === true ? { phone: true } : {}),
    };
  }
  return out;
}

/** (Whether a result was tampered with is found out again, not believed.) */
const resultsOf = async (v: unknown): Promise<Kept[]> =>
  (
    await Promise.all(
      list(v).map(async (x) => {
        const [link, r] = [object(x)?.link, object(object(x)?.result)];
        if (!object(r?.file)) return [];
        const read = await parseResults(str(r!.source, 200), JSON.stringify(r!.file));
        return read.flatMap((result) => (result.file ? [{ ...(typeof link === "string" && /^s\d+=[A-Za-z0-9_-]+$/.test(link) ? { link } : {}), result: { ...result, ...(r!.kind === "csv" ? { kind: "csv" as const } : {}) } } as Kept] : []));
      }),
    )
  ).flat();

/** The sound entries of a backup file. Throws with a message for people. */
export async function readBackup(text: string, catalog: Catalog): Promise<{ at: string; entries: Entries; bad: number }> {
  if (text.length > MAX_BACKUP) throw new Error(t("백업 파일이 너무 큽니다."));
  let raw: Raw | null;
  try {
    raw = object(JSON.parse(text));
  } catch {
    raw = null;
  }
  if (!isBackup(raw)) throw new Error(t("Simucleo 백업 파일이 아닙니다."));
  if (raw!.version !== 1) throw new Error(t("지금보다 높은 버전의 Simucleo에서 만든 백업입니다. 페이지를 새로 고친 뒤 여세요."));
  const out: Entries = new Map();
  let bad = 0;
  for (const [key, v] of Object.entries(object(raw!.entries) ?? {})) {
    let to: unknown = null;
    if (WORK.test(key)) to = workOf(v, catalog);
    else if (CIRCUIT.test(key)) to = typeof v === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(v) ? v : null;
    else if (REAL.test(key)) to = list(v).filter((x) => typeof x === "string" && x.length <= 2000).slice(0, 500);
    else if (DRAFT.test(key)) {
      // (What is in it is read again when the task is made: only its goals run.)
      const d = object(v);
      const goals = d && readTask({ id: "a", goals: d.own, wiring: [] }, new Set(Object.keys(catalog)))?.goals.filter((g) => g.check);
      to = d && {
        title: str(d.title, 60),
        note: str(d.note, 1000),
        start: ["whole", "parts", "empty"].includes(d.start as string) ? d.start : "whole",
        code: d.code === true,
        goals: strings(d.goals, 100),
        ...(goals?.length ? { own: goals } : {}),
        wiring: d.wiring !== false,
      };
    } else if (key === LESSONS) to = list(v).map(normalizeLesson).filter((l): l is Lesson => !!l && /^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/.test(l.id));
    else if (key === PROGRESS) to = progressOf(v);
    else if (key === STUDENT) to = str(v, 60) || null;
    else if (key === RESULTS) to = await resultsOf(v);
    else if (REPLIES.includes(key)) to = list(v).map(readReply).filter((r) => !!r);
    else if (key === ROSTERS) to = readRosters(v);
    else if (key === COURSES) to = list(v).flatMap((x) => {
      const course = readCourse(object(x)?.course, catalog)?.course;
      return course ? [{ course, ...(object(x)!.own === true ? { own: true } : {}) }] : [];
    });
    else if (key === SENT) to = list(v).flatMap((x) => {
      const s = object(x);
      const item = s && typeof s.project === "string" ? readItem({ task: s.task, project: fromJson(s.project) }, catalog) : null;
      return item && "task" in item ? [{ task: item.task, project: JSON.stringify(item.project), at: Number(s!.at) || 0, ...(typeof s!.from === "string" && /^[\w:-]{1,140}$/.test(s!.from) ? { from: s!.from } : {}) }] : [];
    });
    if (to === null) bad++;
    else out.set(key, to);
  }
  return { at: str(raw!.at, 40), entries: out, bad };
}

/** What a backup has, in numbers. */
export function counts(e: Entries) {
  const works = [...e.keys()].filter((k) => WORK.test(k));
  return {
    circuits: works.filter((k) => k.startsWith("phone:my:")).length,
    others: works.filter((k) => !k.startsWith("phone:my:")).length,
    lessons: ((e.get(LESSONS) as Lesson[] | undefined) ?? []).length,
    courses: ((e.get(COURSES) as unknown[] | undefined) ?? []).length,
    results: ((e.get(RESULTS) as Kept[] | undefined) ?? []).length,
    rosters: ((e.get(ROSTERS) as unknown[] | undefined) ?? []).length,
  };
}

const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const sameWork = (a: Work, b: Work) => a.project === b.project && same([a.picks, a.done ?? [], a.name ?? "", a.task ?? null], [b.picks, b.done ?? [], b.name ?? "", b.task ?? null]);
const union = <T>(here: T[], more: T[], id: (x: T) => string) => {
  const have = new Set(here.map(id));
  return [...here, ...more.filter((x) => !have.has(id(x)) && have.add(id(x)))];
};
const last = (p: LessonProgress) => [p.startedAt, p.gradedAt ?? "", p.completedAt ?? "", ...Object.values(p.checks).map((c) => c.at)].sort().at(-1)!;

/** A lesson that was completed counts over one only begun again, however late that was. */
const later = (p: LessonProgress, old: LessonProgress) => (!p.completedAt === !old.completedAt ? last(p) > last(old) : !!p.completedAt);

/**
 * What to write to put a backup back. Of a work that differs here and there
 * the one changed last is opened from now on, and the other is among its
 * earlier states (`states`); of a lesson that differs both are in the list.
 */
export function merge(here: Entries, from: Entries): { put: Entries; states: [string, State][] } {
  const put: Entries = new Map();
  const states: [string, State][] = [];
  for (const [key, v] of from) {
    const old = here.get(key);
    if (WORK.test(key) && old) {
      const [a, b] = [old as Work, v as Work];
      if (sameWork(a, b)) continue;
      const newer = (b.at ?? 0) > (a.at ?? 0);
      const [keep, other] = newer ? [b, a] : [a, b];
      if (newer) put.set(key, keep);
      states.push([key.slice("phone:".length), { at: other.at ?? 0, work: other, left: newer ? "before" : "backup" }]);
    } else if (key === LESSONS && old) {
      const all = [...(old as Lesson[])];
      for (const l of v as Lesson[]) {
        const mine = all.find((x) => x.id === l.id);
        if (!mine) all.push(l);
        else if (!same(mine, l)) {
          const copy = { ...l, id: `${l.id.slice(0, 80)}-${fnv1a(canonicalJson(l))}`, title: t("{title} (백업)", { title: l.title }) };
          if (!all.some((x) => x.id === copy.id)) all.push(copy);
        }
      }
      if (all.length > (old as Lesson[]).length) put.set(key, all);
    } else if (key === PROGRESS && old) {
      const all = { ...(old as Progress) };
      for (const [id, p] of Object.entries(v as Progress)) if (!all[id] || later(p, all[id])) all[id] = p;
      if (!same(all, old)) put.set(key, all);
    } else if (key === RESULTS && old) {
      const all = union(old as Kept[], v as Kept[], (k) => canonicalJson(k.result.file));
      if (all.length > (old as Kept[]).length) put.set(key, all);
    } else if (key === ROSTERS && old) {
      // (The same class with other names in it: both, for a teacher to choose.)
      const [mine, theirs] = [old as Roster[], v as Roster[]];
      const more = theirs.flatMap((r) => {
        const here = mine.find((x) => x.id === r.id);
        if (!here) return [r];
        const copy = { ...r, id: `${r.id.slice(0, 30)}${fnv1a(canonicalJson(r))}`, name: t("{title} (백업)", { title: r.name }) };
        return same(here, r) || mine.some((x) => x.id === copy.id) ? [] : [copy];
      });
      if (more.length) put.set(key, [...mine, ...more]);
    } else if (key === COURSES && old) {
      type K = { course: Course };
      const [mine, theirs] = [old as K[], v as K[]];
      const all = [...mine.map((k) => theirs.find((x) => x.course.id === k.course.id && x.course.changed > k.course.changed) ?? k), ...theirs.filter((k) => !mine.some((x) => x.course.id === k.course.id))];
      if (!same(all, mine)) put.set(key, all);
    } else if (key === SENT && old) {
      const all = union(old as { task: { id: string } }[], v as { task: { id: string } }[], (s) => s.task.id);
      if (all.length > (old as unknown[]).length) put.set(key, all);
    } else if (REPLIES.includes(key) && old) {
      const all = union(old as Reply[], v as Reply[], canonicalJson);
      if (all.length > (old as Reply[]).length) put.set(key, all);
    } else if (!old) put.set(key, v);
  }
  return { put, states };
}
