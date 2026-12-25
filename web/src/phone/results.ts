// Students' results gathered on this phone: they come one link at a time, so
// they are kept (IndexedDB), each with the link its circuit is in.
import { idbGet, idbUpdate } from "../editor/project";
import type { ResultsFile } from "../lessons/progress";
import { normStudent, type LoadedResult, type Merged, type Entry } from "../lessons/teacher";

export interface Kept {
  /** `#s1=…` without the #; none: from a file. */
  link?: string;
  result: LoadedResult & { file: ResultsFile };
}
const KEY = "phone-results";
export const loadResults = async (): Promise<Kept[]> => (await idbGet<Kept[]>(KEY)) ?? [];
const same = (a: Kept, b: Kept) => JSON.stringify(a.result.file) === JSON.stringify(b.result.file);
/** One opened twice is there once. */
export const addResults = (more: Kept[]) =>
  idbUpdate<Kept[]>(KEY, (old = []) => [...old, ...more.filter((m, i) => !old.some((o) => same(o, m)) && more.findIndex((x) => same(x, m)) === i)]);
/** What a student handed in for a lesson or task, or all of the lesson. */
export const dropResults = (lesson: string, student?: string) =>
  idbUpdate<Kept[]>(KEY, (old = []) =>
    old.flatMap((k) => {
      if (student !== undefined && normStudent(k.result.file.student) !== student) return [k];
      const lessons = k.result.file.lessons.filter((l) => l.id !== lesson);
      if (lessons.length === k.result.file.lessons.length) return [k];
      return lessons.length ? [{ ...k, result: { ...k.result, file: { ...k.result.file, lessons } } }] : [];
    }),
  );
/** The link an entry of the table came with. */
export const linkOf = (all: Kept[], e: Entry) =>
  [...all].reverse().find((k) => k.link && normStudent(k.result.file.student) === e.student && (k.result.file.exportedAt ?? "") === e.exportedAt && k.result.file.lessons.some((l) => l.id === e.lesson.id))?.link;
/** How often a student has handed it in. */
export const timesSent = (m: Merged, student: string, lesson: string) => 1 + m.duplicates.filter((d) => d.student === student && d.lessonId === lesson).length;
