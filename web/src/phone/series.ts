// The numbers a firmware prints, over time: what the console's graph shows
// and the CSV file holds. No browser here, so Node can test it.
import { t } from "../i18n/index.ts";

/** What stands behind a number and says what it is of. */
const UNIT = /^\s*(%|°C|°F|°|degrees|deg|℃|C|F|lux|lx|cm|mm|km|m|mV|V|uA|µA|mA|A|mW|W|kHz|MHz|Hz|ms|us|µs|s|kg|g|ppm|kPa|hPa|Pa|dB|rpm|RPM|N)(?![\p{L}\d_])/u;
/** Dates and times of day are no measurements. */
const CLOCK = /\d+([-/:.])\d+\1\d+|\d+:\d+/g;
const NUMBER = /(?<![\p{L}\d_.])(?:(?<![^\s=:,;|(])[-+])?\d+(?:\.\d+)?(?![\d_]|\.\d)/gu;

export interface Reading {
  name: string;
  value: number;
}

/** The numbers of a line, each with the words before it and its unit: "room 320 lx" is "room (lx)". */
export function readLine(line: string): Reading[] {
  const text = line.replace(CLOCK, ";");
  const out: Reading[] = [];
  const times = new Map<string, number>();
  let from = 0;
  for (const m of text.matchAll(NUMBER)) {
    const end = m.index + m[0].length;
    const rest = text.slice(end);
    // (0x3C, 3V3, 2nd: names, not numbers; 25C and 40% are.)
    const unit = UNIT.exec(rest);
    if (!unit && /^[\p{L}_]/u.test(rest)) continue;
    const words = text.slice(from, m.index).split(/[,;|]|->|\s{3,}/).at(-1)!.replace(/^[\s\-=:>)\]]+|[\s\-=:>([]+$/g, "");
    const said = words.split(/\s+/).slice(-2).join(" ").slice(-24);
    const of = unit && /^[CF℃]$/.test(unit[1]) ? `°${unit[1].replace("℃", "C")}` : unit?.[1];
    const plain = said ? (of ? `${said} (${of})` : said) : (of ?? t("값"));
    const n = (times.get(plain) ?? 0) + 1;
    times.set(plain, n);
    out.push({ name: n > 1 ? `${plain} ${n}` : plain, value: Number(m[0]) });
    from = end + (unit?.[0].length ?? 0);
  }
  return out;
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

  /** What was printed until `at`. (Time that starts over is another run.) */
  add(at: number, text: string) {
    if (this.rows.length && at < this.rows.at(-1)!.at) this.clear();
    const lines = (this.rest + text).split(/\r\n|\n|\r(?!$)/);
    this.rest = lines.pop()!.slice(-500);
    for (const line of lines) {
      const read = readLine(line).filter(({ name }) => this.names.includes(name) || (this.names.length < NAMES && this.names.push(name)));
      if (!read.length) continue;
      const last = this.rows.at(-1);
      // Lines printed in one go are one row.
      if (last?.at === at && !read.some(({ name }) => last.values.has(name))) for (const { name, value } of read) last.values.set(name, value);
      else this.rows.push({ at, values: new Map(read.map(({ name, value }) => [name, value])) });
    }
    if (this.rows.length > ROWS) this.rows.splice(0, ROWS / 10);
  }

  clear() {
    this.rows = [];
    this.names = [];
    this.rest = "";
  }

  points(name: string, since = -Infinity): [number, number][] {
    return this.rows.flatMap((r) => (r.at >= since && r.values.has(name) ? [[r.at, r.values.get(name)!] as [number, number]] : []));
  }

  /** Those to look at first: printed again and again, at most three. */
  liveliest(): string[] {
    const n = new Map<string, number>();
    for (const r of this.rows) for (const k of r.values.keys()) n.set(k, (n.get(k) ?? 0) + 1);
    const most = Math.max(0, ...n.values());
    return this.names.filter((k) => n.get(k)! >= Math.max(2, most / 2)).slice(0, 3);
  }

  csv(cell: (v: string | number | null) => string): string {
    const head = [t("시간 (s)"), ...this.names];
    return "\uFEFF" + [head, ...this.rows.map((r) => [r.at / 1000, ...this.names.map((k) => r.values.get(k) ?? null)])].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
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
