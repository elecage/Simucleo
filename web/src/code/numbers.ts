// The numbers of a C file worth trying other values of: `#define NAME 100`,
// `const int name = 100;` and `HAL_Delay(100)`. For the phone screen, where
// typing in the code itself is slow.
import { maskC } from "./cscan.ts";

export interface CodeNumber {
  /** Where the number stands in the text. */
  from: number;
  to: number;
  text: string;
  /** The macro's or constant's name; `HAL_Delay` for a wait. */
  name: string;
  /** 1-based. */
  line: number;
  /** The comment behind it on its line. */
  note?: string;
}

const NUM = String.raw`-?(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?|\.\d+)`;
const PATTERNS = [
  // Alone on the line (a suffix or brackets around it stay as they are).
  new RegExp(String.raw`^[ \t]*#[ \t]*define[ \t]+(?<name>[A-Za-z_]\w*)[ \t]+\(?(?<num>${NUM})[uUlLfF]*\)?[ \t]*$`, "gm"),
  new RegExp(String.raw`^[ \t]*(?:static[ \t]+)?const[ \t]+(?:unsigned[ \t]+)?\w+[ \t]+(?<name>\w+)[ \t]*=[ \t]*(?<num>${NUM})[uUlLfF]*[ \t]*;`, "gm"),
  new RegExp(String.raw`\b(?<name>HAL_Delay)[ \t]*\([ \t]*(?<num>${NUM})[uUlL]*[ \t]*\)`, "g"),
];

export function codeNumbers(text: string): CodeNumber[] {
  // Comments and strings blanked out, same length.
  const masked = maskC(text, { preprocessor: false });
  const out: CodeNumber[] = [];
  for (const re of PATTERNS) {
    for (const m of masked.matchAll(re)) {
      const { name, num } = m.groups!;
      const from = m.index + m[0].indexOf(num, m[0].indexOf(name) + name.length);
      const end = text.indexOf("\n", from);
      const rest = text.slice(from + num.length, end < 0 ? undefined : end);
      const note = /\/\/\s*(.+)$|\/\*\s*(.+?)\s*\*\//.exec(rest);
      out.push({
        from,
        to: from + num.length,
        text: num,
        name,
        line: text.slice(0, from).split("\n").length,
        ...(note ? { note: (note[1] ?? note[2]).trim() } : {}),
      });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** `value` in the way `old` is written, or null if it cannot stand there (no fraction for a whole number). */
export function newNumber(old: string, value: string): string | null {
  const v = value.trim().replace(",", ".");
  if (/^0[xX][0-9a-fA-F]+$/.test(v)) return old.includes(".") ? null : v;
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(v)) return null;
  if (old.includes(".")) return v.includes(".") ? v : `${v}.0`;
  // (Leading zeros would make it octal.)
  return v.includes(".") ? null : v.replace(/^(-?)0+(?=\d)/, "$1");
}

/** The number written at `pos` (not one inside a name, a comment or a string). */
export function numberAt(text: string, pos: number): { from: number; to: number; text: string } | null {
  for (const n of literals(text)) if (n.from <= pos && pos <= n.to) return n;
  return null;
}

/** Every number written in the code, `#include` names left out. */
export function literals(text: string): { from: number; to: number; text: string }[] {
  const re = /(?<![\w.])(0[xX][0-9a-fA-F]+|\d+(?:\.\d*)?|\.\d+)(?=[uUlLfF]*(?![\w.]))/g;
  return [...maskC(text).matchAll(re)].map((m) => ({ from: m.index, to: m.index + m[1].length, text: m[1] }));
}

/** A number one step up or down, never below 0: 500 → 550, 1000 → 1500, 12 → 13, 12.5 → 13.5, 0.5 → 0.6. */
export function stepNumber(text: string, dir: 1 | -1): string {
  if (/^0[xX]/.test(text)) return `0x${Math.max(0, parseInt(text, 16) + dir).toString(16).toUpperCase()}`;
  const v = Number(text);
  const digits = /\.(\d*)/.exec(text)?.[1].length ?? 0;
  const step = v >= 100 ? 10 ** Math.floor(Math.log10(v)) / 2 : v >= 10 || !digits ? 1 : 10 ** -digits;
  const next = Math.max(0, v + dir * step);
  return text.includes(".") ? next.toFixed(Math.max(1, digits)) : String(next);
}
