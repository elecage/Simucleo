// "우리 반": a class's names, and which result is whose. Students write their
// names as they like ("3학년 2반 12번 김하나", "김하나"), so a result is
// matched by the name in it; what cannot be told is left for the teacher.
// Pure but for the storage; tests in test/roster.test.ts.
import { idbGet, idbUpdate } from "../editor/project.ts";
import { t } from "../i18n/index.ts";

export interface Roster {
  id: string;
  name: string;
  students: string[];
  /** Names on results that the teacher gave to a student ("": to none of them). */
  as?: Record<string, string>;
}
export const ROSTERS = "rosters";
const MAX = { rosters: 50, students: 200, name: 60 };

/** Names from a pasted list: one a line, or a table's cells (a number of its own goes with its name). */
export function namesIn(text: string): string[] {
  const lines = text.includes("\n") ? text.split(/\r?\n/) : text.split(/[,;，、\t]/);
  const names = lines.map((l) => l.replace(/[\t,;，、]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX.name)).filter((l) => /\p{L}/u.test(l));
  return [...new Set(names)].slice(0, MAX.students);
}

/** The words of a name, without the class and the numbers; and the numbers. */
function read(name: string) {
  const s = name.normalize("NFC").toLowerCase().replace(/\(\d+\)$/, "");
  const numbers = (s.match(/\d+/g) ?? []).map(Number);
  // ("하나반", a class with a name, stays: only what a number stands before goes.)
  const words = s.replace(/\d+\s*(학년|반|번|호|grade|class|no\.?)?/g, " ").split(/[^\p{L}]+/u).filter(Boolean);
  return { words: words.join(" "), glued: words.join(""), numbers };
}

/** Whose of the class a result is: undefined if it cannot be told. */
export function whose(name: string, r: Roster): string | undefined {
  const given = r.as?.[name];
  if (given !== undefined) return given && r.students.includes(given) ? given : undefined;
  if (r.students.includes(name)) return name;
  const a = read(name);
  if (!a.glued) return undefined;
  const all = r.students.map((s) => ({ s, ...read(s) }));
  const found = all.filter((b) => b.glued === a.glued);
  if (found.length === 1) {
    // Another number is another one, whom the list does not have.
    const [b] = found;
    const [x, y] = [a.numbers.at(-1), b.numbers.at(-1)];
    return x !== undefined && y !== undefined && x !== y ? undefined : b.s;
  }
  // Two of that name: the number says which.
  const same = found.filter((b) => b.numbers.length && a.numbers.length && b.numbers.at(-1) === a.numbers.at(-1));
  return same.length === 1 ? same[0].s : undefined;
}

export interface Sorted {
  /** By student of the class: the names their results go by. */
  of: Map<string, string[]>;
  /** Results that are nobody's. */
  others: string[];
}
export function sortOut(names: string[], r: Roster): Sorted {
  const of = new Map<string, string[]>(r.students.map((s) => [s, []]));
  const others: string[] = [];
  for (const n of names) {
    const s = whose(n, r);
    if (s) of.get(s)!.push(n);
    else if (r.as?.[n] !== "") others.push(n);
  }
  return { of, others };
}

/** Rosters from the storage or a backup. */
export function readRosters(raw: unknown): Roster[] {
  return (Array.isArray(raw) ? raw : []).slice(0, MAX.rosters).flatMap((x: Partial<Roster> | null) => {
    if (!x || typeof x !== "object" || typeof x.id !== "string" || !/^[a-z0-9]{1,40}$/.test(x.id)) return [];
    const students = [...new Set((Array.isArray(x.students) ? x.students : []).filter((s): s is string => typeof s === "string" && !!s.trim()).map((s) => s.slice(0, MAX.name)))].slice(0, MAX.students);
    const as = Object.entries(x.as && typeof x.as === "object" ? x.as : {}).filter((e): e is [string, string] => typeof e[1] === "string" && (e[1] === "" || students.includes(e[1])));
    return [{ id: x.id, name: typeof x.name === "string" ? x.name.slice(0, MAX.name) : t("우리 반"), students, ...(as.length ? { as: Object.fromEntries(as) } : {}) }];
  });
}
export const loadRosters = async () => readRosters(await idbGet<unknown>(ROSTERS));
export const changeRosters = (f: (all: Roster[]) => Roster[]) => idbUpdate<unknown>(ROSTERS, (old) => f(readRosters(old)));
