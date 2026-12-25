// Students' results gathered on this phone: they come one link at a time, so
// they are kept (IndexedDB), each with the link its circuit is in.
import { idbGet, idbUpdate } from "../editor/project.ts";
import type { ResultsFile } from "../lessons/progress.ts";
import { normStudent, type LoadedResult } from "../lessons/teacher.ts";

export interface Kept {
  /** `s1=…`; none: from a file. */
  link?: string;
  result: LoadedResult & { file: ResultsFile };
}
/** One lesson or task that was handed in once. */
export interface Handed extends Kept {
  lesson: string;
  /** Told apart from another of that name. */
  student: string;
  /** Someone else goes by the same name, or it was started anew. */
  twin: boolean;
  /** What it was taken from. */
  from: Kept;
}
const KEY = "phone-results";
export const loadResults = async (): Promise<Kept[]> => (await idbGet<Kept[]>(KEY)) ?? [];
const text = (k: Kept) => JSON.stringify(k.result.file);
/** One opened twice is there once. */
export const addResults = (more: Kept[]) =>
  idbUpdate<Kept[]>(KEY, (old = []) => {
    const have = new Set(old.map(text));
    return [...old, ...more.filter((m) => !have.has(text(m)) && have.add(text(m)))];
  });
/** Take away what was handed in. */
export const dropResults = (gone: Handed[]) =>
  idbUpdate<Kept[]>(KEY, (old = []) =>
    old.flatMap((k) => {
      const ids = gone.filter((g) => text(g.from) === text(k)).map((g) => g.lesson);
      if (!ids.length) return [k];
      const lessons = k.result.file.lessons.filter((l) => !ids.includes(l.id));
      return lessons.length ? [{ ...k, result: { ...k.result, file: { ...k.result.file, lessons } } }] : [];
    }),
  );

/**
 * What there is, lesson by lesson. Two results of one name that were not
 * started at the same moment are not one student's work going on: they stay
 * apart (`김하나`, `김하나 (2)`), so that neither hides the other.
 */
export function handedIn(all: Kept[]): Handed[] {
  const starts = new Map<string, string[]>();
  const each = all.flatMap((from) =>
    from.result.file.lessons.map((l) => {
      const name = normStudent(from.result.file.student);
      const key = `${name}\n${l.id}`;
      const have = starts.get(key) ?? [];
      const at = String(l.startedAt ?? "");
      if (!have.includes(at)) have.push(at);
      starts.set(key, have);
      return { from, l, name, key, n: have.indexOf(at) };
    }),
  );
  return each.map(({ from, l, name, key, n }) => {
    const student = n ? `${name} (${n + 1})` : name;
    return { ...from, from, lesson: l.id, student, twin: starts.get(key)!.length > 1, result: { ...from.result, file: { ...from.result.file, student, lessons: [l] } } };
  });
}
/** A student's, the last one first. */
export const ofStudent = (all: Handed[], lesson: string, student: string) =>
  all
    .filter((h) => h.lesson === lesson && h.student === student)
    .reverse()
    .sort((a, b) => (b.result.file.exportedAt ?? "").localeCompare(a.result.file.exportedAt ?? ""));
