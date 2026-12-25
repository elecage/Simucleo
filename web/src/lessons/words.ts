// The PC's screen and the phone's call things by other names ("부품 목록",
// "조작 탭"): a lesson's lines, one for the other. Pure; test/sense.test.ts.
import type { Lesson } from "./types.ts";

type Text = string | string[] | undefined;

/** `l` with each line of its texts that `map` has replaced; what is checked stays. */
export function reword(l: Lesson, map: ReadonlyMap<string, string>): Lesson {
  const line = (s: string) => map.get(s) ?? s;
  // (A lesson that was edited holds its lines as one text.)
  const say = <T extends Text>(x: T): T => (Array.isArray(x) ? x.map((s) => s.split("\n").map(line).join("\n")) : typeof x === "string" ? x.split("\n").map(line).join("\n") : x) as T;
  const all = <T extends object>(x: T, keys: (keyof T)[]): T => ({ ...x, ...Object.fromEntries(keys.filter((k) => x[k] !== undefined).map((k) => [k, say(x[k] as Text)])) });
  return {
    ...all(l, ["goal", "prereq", "objectives", "mistakes", "challenges"]),
    ...(Array.isArray(l.steps) ? { steps: l.steps.map((s) => (s && typeof s === "object" ? all(s, ["text", "theory", "hint"]) : s)) } : {}),
  };
}
