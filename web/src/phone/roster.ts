// "우리 반": a class's names, and which result is whose. Students write their
// names as they like ("3학년 2반 12번 김하나", "김하나"), so a result is
// matched by the name in it; what cannot be told is left for the teacher.
// Pure; kept by rosterStore.ts; tests in test/roster.test.ts.
import { t } from "../i18n/index.ts";

export interface Roster {
  id: string;
  name: string;
  students: string[];
  /** Names on results that the teacher gave to a student ("": to none of them). */
  as?: Record<string, string>;
}
const MAX = { rosters: 50, students: 200, name: 60 };

/** The first line of a table: what its columns are. */
const HEAD = /^(\s*(번호|이름|성명|학번|학년|반|순번|연번|성별|비고|no\.?|number|name|class|grade))+\s*$/iu; // i18n-ok: words looked for

/** Names from a pasted list: one a line, or a table's cells (a number of its own goes with its name). */
export function namesIn(text: string): string[] {
  const lines = text.includes("\n") ? text.split(/\r?\n/) : text.split(/[,;，、\t]/);
  const names = lines.map((l) => l.replace(/[\t,;，、]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX.name)).filter((l) => /\p{L}/u.test(l) && !HEAD.test(l));
  return [...new Set(names)].slice(0, MAX.students);
}

/** The words of a name, without the class and the numbers; and the numbers. */
function read(name: string) {
  const s = name.normalize("NFC").toLowerCase().replace(/\(\d+\)$/, "");
  // ("하나반", a class with a name, stays: only what a number stands before goes.)
  const words = s.replace(/\d+\s*(학년|반|번|호|grade|class|no\.?)?/g, " ").split(/[^\p{L}]+/u).filter(Boolean);
  // The school class is not the student's number.
  // (Of "2026학년도 2학년 3반" the second.)
  const of = (what: string) => Number(s.match(new RegExp(`(?<!\\d)(\\d{1,2})\\s*${what}(?!도)`))?.[1]) || undefined; // i18n-ok: words looked for
  const numbers = (s.replace(/\d+\s*(학년|반)/g, " ").match(/\d+/g) ?? []).map((n) => Number(schoolNumber(n)?.[3] ?? n));
  return { words: words.join(" "), glued: words.join(""), numbers, places: placesIn(s, of("학년"), of("반")) }; // i18n-ok: words looked for
}

/** A student's number of the school: 2 03 01, or 2 3 01. */
const schoolNumber = (n: string) => n.match(/^([1-9])(0[1-9]|[1-9]\d?)(\d{2})$/);

interface Place {
  grade?: number;
  room?: number;
}
/** The class a name says it is of; several where it can be read in several ways. */
function placesIn(s: string, grade?: number, room?: number): Place[] {
  if (grade || room) return [{ grade, room }];
  const parts = s.match(/(?<!\d)(\d{1,2})\s*-\s*(\d{1,2})(?:\s*-\s*\d{1,2})?(?!\d)/);
  if (parts) {
    const [a, b] = [Number(parts[1]), Number(parts[2])];
    // "2-3-1" is a class and a number; "2-3" may be a class, or a number in class 2.
    return parts[0].split("-").length === 3 ? [{ grade: a, room: b }] : [{ grade: a, room: b }, { room: a }];
  }
  const code = s.match(/\d+/g)?.map(schoolNumber).find((m) => m);
  return code ? [{ grade: Number(code[1]), room: Number(code[2]) }] : [];
}
const clash = (a?: number, b?: number) => a !== undefined && b !== undefined && a !== b;

/** The class a list is of, by its name: only where it says so ("2026 로봇반" and "3-4교시" do not). */
const placeOf = (list: string): Place | undefined => (/(?<!\d)\d{1,2}\s*(학년(?!도)|반)|^\s*\d{1,2}\s*-\s*\d{1,2}\s*$/.test(list) ? read(list).places[0] : undefined);

/** Whose of the class a result is: undefined if it cannot be told. */
export function whose(name: string, r: Roster): string | undefined {
  const given = r.as?.[name];
  if (given !== undefined) return given && r.students.includes(given) ? given : undefined;
  if (r.students.includes(name)) return name;
  const a = read(name);
  if (!a.glued) return undefined;
  const here = placeOf(r.name);
  /** Written with another class than the student's: somebody else of that name. */
  const elsewhere = (b: ReturnType<typeof read>) => {
    const [own] = b.places.length === 1 ? b.places : [];
    const [grade, room] = [own?.grade ?? here?.grade, own?.room ?? here?.room];
    return a.places.length > 0 && a.places.every((p) => clash(p.grade, grade) || clash(p.room, room));
  };
  const all = r.students.map((s) => ({ s, ...read(s) }));
  const found = all.filter((b) => b.glued === a.glued && !elsewhere(b));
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
  /** Results of students of another class kept here. */
  elsewhere: string[];
}
export function sortOut(names: string[], r: Roster, all: Roster[] = []): Sorted {
  const of = new Map<string, string[]>(r.students.map((s) => [s, []]));
  const others: string[] = [];
  const elsewhere: string[] = [];
  for (const n of names) {
    const s = whose(n, r);
    if (s) of.get(s)!.push(n);
    else if (all.some((x) => x.id !== r.id && whose(n, x))) elsewhere.push(n);
    else if (r.as?.[n] !== "") others.push(n);
  }
  return { of, others, elsewhere };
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
