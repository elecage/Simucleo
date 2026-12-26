// A part put into a circuit with its wires: on the breadboard where it has
// room there, else beside it, from the supply and free pins of the board.
// For "새 프로젝트" and "배선까지 자동으로".
import { freeSpot, WIRE_COLORS, wireRoute } from "../editor/edits";
import { newId, pinKey, pinPosition, type PinRef, type PlacedPart, type Project } from "../editor/model";
import { projectNets } from "../editor/nets";
import { PART_BY_KIND } from "../parts";
import { nucleoF401re, nucleoSignal } from "../parts/nucleo";
import { wireColor } from "./pins";

type Supply = "GND" | "3V3" | "5V";

interface Recipe {
  /** The part itself first (role "it"), then what it needs. dx, dy: grid steps from the first column and row a of the breadboard. */
  parts: { role: string; kind: string; dx: number; dy: number; props?: Record<string, string | number> }[];
  /** Columns taken on the breadboard; none: beside it. */
  cols?: number;
  /** Pins joined: `role.pin`, and what they go to: a supply, or one of `pins`. */
  nets: { to?: string; ends: string[] }[];
  /** Board pins to try for each signal, best first (what the kit.h drivers and their timers allow). */
  pins: Record<string, string[]>;
  /** More of them cannot work together (one driver, one address). */
  max: number;
}

const ANALOG = ["A0", "A1", "A2", "A3", "A4", "A5"];
const INPUT = ["D4", "D2", "D12", "D11", "D8", "D7", "D6", "D9", "D3", "D10"];
// (D10 is last: it is the servo's.)
const OUTPUT = ["D7", "D8", "D2", "D6", "D12", "D11", "D4", "D10"];
/** Rows of the breadboard, from row a. A part standing in row f, three steps high. */
const STAND = 7 - 3;
const ROW_G = 8;

/** A three-pin module beside the breadboard: supply, ground, one signal. */
const module = (kind: string, supply: Supply, vcc: string, signal: string, pins: string[], max = 3): Recipe => ({
  parts: [{ role: "it", kind, dx: 0, dy: 0 }],
  nets: [{ to: supply, ends: [`it.${vcc}`] }, { to: "GND", ends: ["it.GND"] }, { to: "s", ends: [`it.${signal}`] }],
  pins: { s: pins },
  max,
});
const i2c = (kind: string, supply: Supply): Recipe => ({
  parts: [{ role: "it", kind, dx: 0, dy: 0 }],
  nets: [
    { to: supply, ends: ["it.VCC"] },
    { to: "GND", ends: ["it.GND"] },
    { to: "scl", ends: ["it.SCL"] },
    { to: "sda", ends: ["it.SDA"] },
  ],
  pins: { scl: ["D15"], sda: ["D14"] },
  max: 1,
});

export const RECIPES: Record<string, Recipe> = {
  "led-5mm": {
    parts: [
      { role: "it", kind: "led-5mm", dx: 3, dy: STAND },
      { role: "r", kind: "resistor", dx: 0, dy: ROW_G, props: { ohms: "330" } },
    ],
    cols: 5,
    nets: [{ to: "s", ends: ["r.1"] }, { ends: ["r.2", "it.A"] }, { to: "GND", ends: ["it.K"] }],
    pins: { s: OUTPUT },
    max: 5,
  },
  "buzzer-passive": {
    parts: [{ role: "it", kind: "buzzer-passive", dx: 0, dy: STAND }],
    cols: 3,
    nets: [{ to: "s", ends: ["it.+"] }, { to: "GND", ends: ["it.-"] }],
    pins: { s: ["D3", "D6"] },
    max: 1,
  },
  // (Not a pin of TIM3, whose frequency the NeoPixels set.)
  servo: module("servo", "5V", "V+", "SIG", ["D10", "D8", "D2"], 3),
  "neopixel-ring": module("neopixel-ring", "5V", "VCC", "DIN", ["D5"], 1),
  // A fan switched by a relay: the pin alone could not drive it.
  "fan-5v": {
    parts: [
      { role: "it", kind: "fan-5v", dx: 13, dy: 0 },
      { role: "k", kind: "relay", dx: 0, dy: 0, props: { trigger: "high" } },
    ],
    nets: [
      { to: "5V", ends: ["k.VCC", "k.COM"] },
      { to: "GND", ends: ["k.GND", "it.-"] },
      { to: "s", ends: ["k.IN"] },
      { ends: ["k.NO", "it.+"] },
    ],
    pins: { s: ["D8", ...OUTPUT] },
    max: 2,
  },
  "tact-switch": {
    parts: [{ role: "it", kind: "tact-switch", dx: 0, dy: STAND }],
    cols: 4,
    nets: [{ to: "s", ends: ["it.1a"] }, { to: "GND", ends: ["it.2a"] }],
    pins: { s: INPUT },
    max: 4,
  },
  potentiometer: {
    parts: [{ role: "it", kind: "potentiometer", dx: 0, dy: STAND }],
    cols: 3,
    nets: [{ to: "GND", ends: ["it.1"] }, { to: "s", ends: ["it.W"] }, { to: "3V3", ends: ["it.2"] }],
    pins: { s: ANALOG },
    max: 3,
  },
  // 3V3 — 10 kΩ — pin — LDR — GND: darker is higher.
  ldr: {
    parts: [
      { role: "it", kind: "ldr", dx: 4, dy: STAND },
      { role: "r", kind: "resistor", dx: 0, dy: ROW_G, props: { ohms: "10k" } },
    ],
    cols: 6,
    nets: [{ to: "3V3", ends: ["r.1"] }, { to: "s", ends: ["it.1", "r.2"] }, { to: "GND", ends: ["it.2"] }],
    pins: { s: ANALOG },
    max: 2,
  },
  "temp-sensor": {
    parts: [{ role: "it", kind: "temp-sensor", dx: 0, dy: STAND }],
    cols: 3,
    nets: [{ to: "3V3", ends: ["it.VS"] }, { to: "s", ends: ["it.OUT"] }, { to: "GND", ends: ["it.GND"] }],
    pins: { s: ANALOG },
    max: 2,
  },
  "touch-ttp223": module("touch-ttp223", "3V3", "VCC", "DO", INPUT),
  pir: module("pir", "5V", "VCC", "OUT", INPUT, 2),
  "ir-obstacle": module("ir-obstacle", "3V3", "VCC", "DO", INPUT),
  "soil-moisture": module("soil-moisture", "3V3", "VCC", "AO", ANALOG, 2),
  dht: module("dht", "3V3", "VCC", "DATA", INPUT, 1),
  "hc-sr04": {
    parts: [{ role: "it", kind: "hc-sr04", dx: 0, dy: 0 }],
    nets: [{ to: "5V", ends: ["it.VCC"] }, { to: "GND", ends: ["it.GND"] }, { to: "trig", ends: ["it.TRIG"] }, { to: "echo", ends: ["it.ECHO"] }],
    pins: { trig: ["D12", ...INPUT], echo: ["D11", ...INPUT] },
    max: 1,
  },
  joystick: {
    parts: [{ role: "it", kind: "joystick", dx: 0, dy: 0 }],
    nets: [{ to: "3V3", ends: ["it.+5V"] }, { to: "GND", ends: ["it.GND"] }, { to: "x", ends: ["it.VRx"] }, { to: "y", ends: ["it.VRy"] }],
    pins: { x: ANALOG, y: ANALOG },
    max: 1,
  },
  "oled-ssd1306": i2c("oled-ssd1306", "3V3"),
  "lcd-i2c": i2c("lcd-i2c", "5V"),
  tm1637: {
    parts: [{ role: "it", kind: "tm1637", dx: 0, dy: 0 }],
    nets: [{ to: "3V3", ends: ["it.VCC"] }, { to: "GND", ends: ["it.GND"] }, { to: "clk", ends: ["it.CLK"] }, { to: "dio", ends: ["it.DIO"] }],
    pins: { clk: ["D7", ...OUTPUT], dio: ["D8", ...OUTPUT] },
    max: 1,
  },
};

const LED_COLORS = ["red", "green", "yellow", "blue"];
const BOARD = nucleoF401re.kind;
const at = (x: number, y: number) => `${x},${y}`;
const defOf = (p: PlacedPart) => PART_BY_KIND[p.kind];
const isBreadboard = (p?: PlacedPart) => !!p?.kind.startsWith("breadboard");
/** Whether two parts lie on each other, with room for wires and labels between modules. */
const over = (a: PlacedPart, b: PlacedPart, gap: number) => {
  const [p, q] = [defOf(a), defOf(b)];
  return a.x < b.x + q.w + gap && b.x < a.x + p.w + gap && a.y < b.y + q.h + gap && b.y < a.y + p.h + gap;
};

/** Everything that has a pin or a wire end on it, breadboard holes aside: `x,y`. */
function taken(project: Project): Set<string> {
  const out = new Set<string>();
  for (const p of project.parts) if (!isBreadboard(p)) for (const q of defOf(p)?.pins ?? []) out.add(at(p.x + q.x, p.y + q.y));
  for (const e of project.wires.flatMap((w) => [w.a, w.b])) {
    const p = project.parts.find((x) => x.id === e.part);
    const pos = p && pinPosition(p, e.pin);
    if (pos) out.add(at(pos.x, pos.y));
  }
  return out;
}

/** The parts of a recipe in their places. */
function place(project: Project, recipe: Recipe, parts: PlacedPart[]): PlacedPart[] {
  const moved = (x: number, y: number) => parts.map((p, i) => ({ ...p, x: x + recipe.parts[i].dx, y: y + recipe.parts[i].dy }));
  const others = project.parts.filter((p) => !isBreadboard(p));
  const bb = project.parts.find((p) => p.kind === "breadboard-half");
  if (bb && recipe.cols) {
    const used = taken(project);
    for (let c = 1; c + recipe.cols - 1 <= 30; c++) {
      const cols = Array.from({ length: recipe.cols }, (_, i) => c + i);
      const free = cols.every((n) => [..."abcdefghij"].every((r) => {
        const pos = pinPosition(bb, `${r}${n}`)!;
        return !used.has(at(pos.x, pos.y));
      }));
      const here = moved(bb.x + 1 + c, bb.y + 4);
      if (free && !here.some((p) => others.some((o) => over(p, o, 0)))) return here;
    }
  }
  // Beside the breadboard, in rows.
  const right = Math.max(0, ...project.parts.filter((p) => p.kind === BOARD || isBreadboard(p)).map((p) => p.x + defOf(p).w));
  for (let y = 2; y < 90; y += 1)
    for (let x = right + 4; x < right + 48; x += 1) {
      const here = moved(x, y);
      if (here.every((p) => p.x + defOf(p).w < right + 56) && !here.some((p) => project.parts.some((o) => over(p, o, 3)))) return here;
    }
  return parts.map((p) => ({ ...p, ...freeSpot(project.parts, p.kind, { x: right + 20, y: 100 }) }));
}

const RAILS: Record<Supply, string[]> = { GND: ["bn", "tn"], "3V3": ["bp", "tp"], "5V": ["tp", "bp"] };

/** Wires added one by one; each sees the ones before it. */
class Wirer {
  project: Project;
  constructor(project: Project) {
    this.project = project;
  }

  private part(id: string) {
    return this.project.parts.find((p) => p.id === id)!;
  }
  private pos(r: PinRef) {
    return pinPosition(this.part(r.part), r.pin)!;
  }
  private net(r: PinRef): PinRef[] {
    return projectNets(this.project).find((n) => n.some((q) => pinKey(q) === pinKey(r))) ?? [r];
  }
  private signals(net: PinRef[]) {
    return net.flatMap((q) => (this.part(q.part).kind === BOARD ? (nucleoSignal(q.pin) ?? []) : []));
  }

  /** Where a wire to this pin goes: a free hole of its breadboard row, or the pin itself. */
  private end(r: PinRef): PinRef {
    const p = this.pos(r);
    const used = taken(this.project);
    for (const bb of this.project.parts.filter(isBreadboard)) {
      const hole = defOf(bb).pins.find((q) => bb.x + q.x === p.x && bb.y + q.y === p.y);
      const bus = hole && defOf(bb).buses?.find((b) => b.includes(hole.id));
      if (!bus || !/^[a-j]\d+$/.test(hole!.id)) continue;
      const free = bus.filter((id) => {
        const q = pinPosition(bb, id)!;
        return !used.has(at(q.x, q.y));
      });
      // The outer rows, clear of the parts: a, b, … above, j, i, … below.
      const pin = hole!.id[0] <= "e" ? free[0] : free[free.length - 1];
      if (pin) return { part: bb.id, pin };
    }
    return r;
  }

  private wire(a: PinRef, b: PinRef) {
    const p = this.project;
    const color = wireColor([...this.signals(this.net(a)), ...this.signals(this.net(b))], p.wires.length, WIRE_COLORS.slice(1, -1));
    const points = wireRoute(p, a, b);
    const id = newId("w", new Set([...p.parts, ...p.wires].map((x) => x.id)));
    this.project = { ...p, wires: [...p.wires, { id, a, b, color, ...(points.length ? { points } : {}) }] };
  }

  /** A pin of the board with this supply: the one with its name, or a free one, on the Arduino headers if it can be. (AREF has 3.3 V too, and is not a supply.) */
  private board(signal: Supply): PinRef | null {
    const board = this.project.parts.find((p) => p.kind === BOARD);
    if (!board) return null;
    const all = defOf(board).pins.map((p) => p.id).filter((id) => nucleoSignal(id) === signal && !/^(AREF|CN10_7)$/.test(id));
    const free = all.filter((id) => !this.project.wires.some((w) => [w.a, w.b].some((e) => e.part === board.id && e.pin === id)));
    const pin = free.find((id) => id === signal) ?? free.find((id) => !id.startsWith("CN")) ?? free[0] ?? all[0];
    return pin ? { part: board.id, pin } : null;
  }

  join(a: PinRef, b: PinRef) {
    if (this.net(a).some((q) => pinKey(q) === pinKey(b))) return;
    this.wire(this.end(a), this.end(b));
  }

  /** To a supply, over a rail of the breadboard that has it or is still unused. */
  supply(signal: Supply, r: PinRef) {
    if (this.signals(this.net(r)).includes(signal)) return;
    const end = this.end(r);
    const bb = this.project.parts.find((p) => p.kind === "breadboard-half");
    const near = this.pos(end);
    const hole = (rail: string, to: { x: number; y: number }): PinRef | null => {
      const used = taken(this.project);
      const free = defOf(bb!).pins
        .filter((p) => p.id.startsWith(rail))
        .map((p) => ({ pin: p.id, ...pinPosition(bb!, p.id)! }))
        .filter((p) => !used.has(at(p.x, p.y)))
        .sort((p, q) => Math.abs(p.x - to.x) - Math.abs(q.x - to.x));
      return free.length ? { part: bb!.id, pin: free[0].pin } : null;
    };
    for (const rail of bb ? RAILS[signal] : []) {
      const net = this.net({ part: bb!.id, pin: `${rail}1` });
      const has = this.signals(net).includes(signal);
      if (!has) {
        const unused = net.every((q) => q.part === bb!.id && q.pin.startsWith(rail)) && !this.project.wires.some((w) => [w.a, w.b].some((e) => e.part === bb!.id && e.pin.startsWith(rail)));
        const start = unused && hole(rail, { x: bb!.x, y: bb!.y });
        const from = start && this.board(signal);
        if (!from) continue;
        this.wire(from, start);
      }
      const to = hole(rail, near);
      if (to) return this.wire(end, to);
    }
    const pin = this.board(signal);
    if (pin) this.wire(end, pin);
  }

  signal(pin: string, r: PinRef) {
    const board = this.project.parts.find((p) => p.kind === BOARD)!;
    this.wire({ part: board.id, pin }, this.end(r));
  }
}

export interface Wired {
  project: Project;
  /** The part added. */
  id: string;
  /** The board pins it got, as printed on the board. */
  pins: string[];
}

/** The circuit with one more part of a kind, wired; null: no recipe for it, or no pin left. */
export function addWired(project: Project, kind: string): Wired | null {
  const recipe = RECIPES[kind];
  const board = project.parts.find((p) => p.kind === BOARD);
  if (!recipe || !board) return null;
  const used = new Set(project.wires.flatMap((w) => [w.a, w.b]).flatMap((e) => (e.part === board.id ? (nucleoSignal(e.pin) ?? []) : [])));
  const pins: Record<string, string> = {};
  for (const [name, tries] of Object.entries(recipe.pins)) {
    // The bus is shared; every other pin is one part's.
    const pin = tries.find((p) => name === "scl" || name === "sda" || !used.has(nucleoSignal(p)!));
    if (!pin) return null;
    used.add(nucleoSignal(pin)!);
    pins[name] = pin;
  }
  const ids = new Set([...project.parts, ...project.wires].map((x) => x.id));
  const same = project.parts.filter((p) => p.kind === kind).length;
  const parts = recipe.parts.map((r): PlacedPart => {
    // Small numbers: they are read on the schematic (led1, led2).
    const word = r.kind.split("-")[0];
    let n = 1;
    while (ids.has(`${word}${n}`)) n++;
    const id = `${word}${n}`;
    ids.add(id);
    const color: PlacedPart["props"] = r.kind === "led-5mm" ? { color: LED_COLORS[same % LED_COLORS.length] } : {};
    return { id, kind: r.kind, x: 0, y: 0, props: { ...PART_BY_KIND[r.kind].props, ...r.props, ...color } };
  });
  const placed = place(project, recipe, parts);
  const w = new Wirer({ ...project, parts: [...project.parts, ...placed] });
  const ref = (end: string): PinRef => {
    const dot = end.indexOf(".");
    return { part: parts[recipe.parts.findIndex((r) => r.role === end.slice(0, dot))].id, pin: end.slice(dot + 1) };
  };
  for (const { to, ends } of recipe.nets) {
    const [first, ...rest] = ends.map(ref);
    if (to === "GND" || to === "3V3" || to === "5V") for (const r of [first, ...rest]) w.supply(to, r);
    else {
      if (to) w.signal(pins[to], first);
      for (const r of rest) w.join(first, r);
    }
  }
  return { project: w.project, id: parts[0].id, pins: Object.values(pins) };
}
