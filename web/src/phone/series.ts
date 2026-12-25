// The numbers a firmware prints, over time: what the console's graph shows
// and the CSV file holds. No browser here, so Node can test it.
import { t } from "../i18n/index.ts";

/** What stands behind a number and says what it is of. ("W-" and "V+" are names of wires.) */
const UNIT = /^\s*(%RH|%|°C|°F|°|degrees|deg\/s|deg|℃|C|F|lux|lx|km\/h|m\/s2|m\/s²|m\/s|cm\/s|cm|mm|km|m|mV|V|uA|µA|mAh|mA|A|mWh|Wh|mW|W|kHz|MHz|Hz|ms|us|µs|s|kg|g|ppm|kPa|hPa|Pa|dB|rpm|RPM|bpm|N)(?![A-Za-z\d_/+-])/u;
/** Said in Korean it stands right behind: "25.3도", "3번". */
const COUNTED = /^\s?(도|퍼센트|럭스|센티미터|밀리미터|미터|밀리초|초|분|번|회|개|명|점|단계|그램|볼트|데시벨)(?![가-힣])/u; // i18n-ok: words looked for in what a program prints
/** Dates and times of day are no measurements. */
const CLOCK = /\d+([-/:.])\d+\1\d+|\d+:\d+/g;
const NUMBER = /(?<![\p{L}\d_.])(?:(?<![^\s=:,;|(])[-+])?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?(?![\d_]|\.\d)/gu;
/** Which one it is, not how much: a sensor's address, a card's number, with its "#2". ("#2" alone may count the lines.) */
const COUNT = /#\d+(?![\d.])/g;
const ID = /(?:#\d+\s+)?(?<![\p{L}\d_.])(?:[0-9A-Fa-f]{2}-[0-9A-Fa-f]{8,}|(?=[0-9]*[A-Fa-f])(?=[A-Fa-f]*[0-9])[0-9A-Fa-f]{8,})(?![\p{L}\d_])/gu;
/** A word of a name; "D7 (PA8)" are two. */
const WORD = /^(?:[\p{L}_][\p{L}\d_.]*|\([\p{L}\d_ ]+\))$/u;

export interface Reading {
  name: string;
  value: number;
}

/** The words right before a number, at most two: what is before a colon or a sign says something else. */
function nameIn(before: string): string {
  // (Spaces right before it only fill it up: "%4d".)
  const part = before.trimEnd().split(/[,;|]|->|\s{3,}/).at(-1)!.replace(/^[\s\-=:>)\]]+|[\s\-=:>([]+$/g, "");
  const words = part.split(/:\s/).at(-1)!.split(/\s+/).map((w) => (/^[([]/.test(w) && !/[)\]]$/.test(w) ? w.slice(1) : w));
  const out: string[] = [];
  while (words.length && out.length < 2 && WORD.test(words.at(-1)!)) out.unshift(words.pop()!);
  return out.join(" ").slice(-24);
}

/** The numbers of a line, each with the words before it and its unit: "room 320 lx" is "room (lx)". */
export function readLine(line: string): Reading[] {
  const ids: string[] = [];
  const text = line.replace(CLOCK, ";").replace(ID, (id) => `_${ids.push(`${/^#\d+ /.exec(id)?.[0] ?? ""}…${id.slice(-4)}`) - 1}_`).replace(COUNT, ";");
  const out: Reading[] = [];
  const times = new Map<string, number>();
  let from = 0;
  for (const m of text.matchAll(NUMBER)) {
    if (m.index < from) continue;
    const end = m.index + m[0].length;
    const rest = text.slice(end);
    // (0x3C, 3V3, 2nd: names, not numbers; 25C, 40% and 25.3도 are.)
    const unit = UNIT.exec(rest) ?? COUNTED.exec(rest);
    const stuck = !unit && /^[\p{L}_][\p{L}\d_]*/u.exec(rest);
    const said = nameIn(text.slice(from, m.index)).replace(/_(\d+)_/g, (_, i) => ids[i]);
    from = end + (unit || stuck || [""])[0].length;
    // ("25도이고": still a value.)
    if (stuck && !/^[가-힣]/.test(stuck[0])) continue; // i18n-ok: words looked for
    const of = unit && /^[CF℃]$/.test(unit[1]) ? `°${unit[1].replace("℃", "C")}` : unit?.[1];
    const plain = said ? (of ? `${said} (${of})` : said) : (of ?? t("값"));
    const n = (times.get(plain) ?? 0) + 1;
    times.set(plain, n);
    out.push({ name: n > 1 ? `${plain} ${n}` : plain, value: Number(m[0]) });
  }
  return out;
}

/** The names of a table's columns ("soil,lux,grow"), if the line is that. */
function headOf(line: string): string[] | null {
  const cells = line.split(/[,;\t]/).map((c) => c.trim());
  return cells.length > 1 && cells.every((c) => /^[\p{L}_][^:.!?]{0,23}$/u.test(c)) && new Set(cells).size === cells.length ? cells : null;
}
/** A row of such a table. */
function rowOf(line: string, head: string[] | null): Reading[] | null {
  const cells = head && line.split(/[,;\t]/).map((c) => c.trim());
  if (!cells || cells.length !== head.length || !cells.every((c) => c && Number.isFinite(Number(c)))) return null;
  return cells.map((c, i) => ({ name: head[i], value: Number(c) }));
}

export interface Row {
  /** Simulated time (ms). */
  at: number;
  values: Map<string, number>;
}

/** Rows kept: hours at a value a second. */
const ROWS = 20_000;
const NAMES = 24;

/** What the console said, as a table that grows. */
export class PrintedLog {
  rows: Row[] = [];
  /** In the order they were first printed. */
  names: string[] = [];
  private rest = "";
  /** The time it was last told. */
  private now = 0;
  private head: string[] | null = null;
  private times = new Map<string, number>();
  /** The oldest rows had to go: what is left begins here (ms). */
  cut: number | null = null;

  /** Room for a name: one that came only once makes way for it. */
  private admit(name: string): boolean {
    if (!this.times.has(name)) {
      if (this.names.length >= NAMES) {
        const once = this.names.find((n) => this.times.get(n) === 1);
        if (!once) return false;
        this.names = this.names.filter((n) => n !== once);
        this.times.delete(once);
      }
      this.names.push(name);
    }
    this.times.set(name, (this.times.get(name) ?? 0) + 1);
    return true;
  }

  /** What was printed until `at`, if anything. (Time that starts over is another run.) */
  add(at: number, text: string) {
    if (at < this.now) this.clear();
    this.now = at;
    if (!text) return;
    const lines = (this.rest + text).split(/\r\n|\n|\r(?!$)/);
    this.rest = lines.pop()!.slice(-500);
    for (const line of lines) {
      this.head = headOf(line) ?? this.head;
      const read = (rowOf(line, this.head) ?? readLine(line)).filter(({ name }) => this.admit(name));
      if (!read.length) continue;
      const last = this.rows.at(-1);
      // Lines printed in one go are one row.
      if (last?.at === at && !read.some(({ name }) => last.values.has(name))) for (const { name, value } of read) last.values.set(name, value);
      else this.rows.push({ at, values: new Map(read.map(({ name, value }) => [name, value])) });
    }
    if (this.rows.length > ROWS) {
      this.rows.splice(0, ROWS / 10);
      this.cut = this.rows[0].at;
    }
  }

  clear() {
    this.rows = [];
    this.names = [];
    this.rest = "";
    this.head = null;
    this.times.clear();
    this.now = 0;
    this.cut = null;
  }

  points(name: string, since = -Infinity): [number, number][] {
    return this.rows.flatMap((r) => (r.at >= since && r.values.has(name) ? [[r.at, r.values.get(name)!] as [number, number]] : []));
  }

  /** Those worth a graph: printed more than once, if any was. */
  useful(): string[] {
    const again = this.names.filter((n) => this.times.get(n)! > 1);
    return again.length ? again : this.names;
  }

  /** Those to look at first: printed again and again, at most three. */
  liveliest(): string[] {
    const most = Math.max(0, ...this.times.values());
    return this.names.filter((n) => this.times.get(n)! >= Math.max(2, most / 2)).slice(0, 3);
  }

  csv(cell: (v: string | number | null) => string): string {
    const head = [t("시간 (s)"), ...this.names];
    return "\uFEFF" + [head, ...this.rows.map((r) => [Number((r.at / 1000).toFixed(3)), ...this.names.map((k) => r.values.get(k) ?? null)])].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  }
}

/** At most two points a column: the lowest and the highest, so that no peak is lost. */
export function thin(points: [number, number][], columns: number): [number, number][] {
  if (points.length <= columns * 2) return points;
  const [a, b] = [points[0][0], points.at(-1)![0]];
  const out: [number, number][] = [];
  let i = 0;
  for (let c = 0; c < columns; c++) {
    const end = a + ((b - a) * (c + 1)) / columns;
    let [low, high]: ([number, number] | null)[] = [null, null];
    for (; i < points.length && (points[i][0] <= end || c === columns - 1); i++) {
      if (!low || points[i][1] < low[1]) low = points[i];
      if (!high || points[i][1] > high[1]) high = points[i];
    }
    if (low && high) out.push(...(low === high ? [low] : low[0] < high[0] ? [low, high] : [high, low]));
  }
  return out;
}

/** Bounds of an axis: round, with some room, never of no height. */
export function bounds(values: number[]): [number, number] {
  const [low, high] = values.reduce(([l, h], v) => [Math.min(l, v), Math.max(h, v)], [Infinity, -Infinity]);
  if (!values.length) return [0, 1];
  const span = high - low || Math.max(1, Math.abs(high) * 0.1);
  const step = 10 ** Math.floor(Math.log10(span / 2));
  const round = [1, 2, 5, 10].map((m) => m * step).find((s) => span / s <= 5) ?? step * 10;
  const [a, b] = [Math.floor(low / round) * round, Math.ceil(high / round) * round];
  return a === b ? [a - round, b + round] : [Number(a.toPrecision(12)), Number(b.toPrecision(12))];
}
