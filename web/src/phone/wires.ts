// Wiring on a phone: every part of a lesson's finished circuit is already
// plugged in, and the student says which board pin each remaining wire goes
// to. Only the wires a wiring check depends on are asked for.
// Pure (no React, no part drawings), for the unit tests.
import type { PinRef, Project, WireModel } from "../editor/model";

type Circuit = Pick<Project, "parts" | "wires">;

export interface Ask {
  /** The wire of the finished circuit. */
  wire: WireModel;
  /** Its end on the board: the answer. */
  board: PinRef;
  signal: string;
  /** Its other end. */
  to: PinRef;
}

/** Wire id → the board signal (`PA5`, `GND`) the student chose. */
export type Picks = Record<string, string>;

export interface WiresDeps {
  /** Signal of a pin of the board (`D13` → `PA5`). */
  signalOf(pin: string): string | undefined;
  /** Which of the lesson's wiring checks fail for a circuit, by number. */
  failing(c: Circuit): number[];
}

const BOARD = "nucleo-f401re";

/** The wires to ask for, in the order the lesson checks them: the board's, where a check notices one missing. */
export function findAsks(finished: Circuit, { signalOf, failing }: WiresDeps): Ask[] {
  const board = finished.parts.find((p) => p.kind === BOARD)?.id;
  const all: Ask[] = finished.wires.flatMap((wire) => {
    const [b, to] = wire.a.part === board ? [wire.a, wire.b] : wire.b.part === board ? [wire.b, wire.a] : [];
    const signal = b && signalOf(b.pin);
    return b && to && signal && to.part !== board ? [{ wire, board: b, signal, to }] : [];
  });
  const base = new Set(failing(finished));
  const checked = all
    .map((a) => ({ a, by: failing({ ...finished, wires: finished.wires.filter((w) => w !== a.wire) }).filter((i) => !base.has(i)) }))
    .filter((x) => x.by.length)
    .sort((x, y) => x.by[0] - y.by[0])
    .map((x) => x.a);
  // A lesson that judges only what the circuit does: any of them.
  return checked.length ? checked : all;
}

export const without = (c: Project, asks: Ask[]): Project => {
  const gone = new Set(asks.map((a) => a.wire.id));
  return { ...c, wires: c.wires.filter((w) => !gone.has(w.id)) };
};

/** The circuit with the wires chosen so far. */
export function withPicks(c: Project, asks: Ask[], picks: Picks, pins: { id: string; signal: string }[]): Project {
  const wires = asks.flatMap(({ wire, board, signal }): WireModel[] => {
    const pick = picks[wire.id];
    if (!pick) return [];
    if (pick === signal) return [wire];
    const pin = pins.find((p) => p.signal === pick)?.id;
    if (!pin) return [];
    // Straight: the bends were for the other pin.
    const end = { part: board.part, pin };
    return [{ ...wire, points: [], ...(wire.a.part === board.part ? { a: end } : { b: end }) }];
  });
  return wires.length ? { ...c, wires: [...c.wires, ...wires] } : c;
}

export interface PinChoice {
  id: string;
  signal: string;
}

/** The board pins offered, one per signal: the Arduino headers, and the morpho-only ones when one of them is needed. */
export function pinChoices(pins: PinChoice[], asks: Ask[]): { digital: PinChoice[]; analog: PinChoice[]; power: PinChoice[]; morpho: PinChoice[] } {
  const number = (p: PinChoice) => Number(p.id.slice(1));
  const digital = pins.filter((p) => /^D\d+$/.test(p.id)).sort((a, b) => number(a) - number(b));
  const analog = pins.filter((p) => /^A\d$/.test(p.id)).sort((a, b) => number(a) - number(b));
  const power = ["3V3", "5V", "GND"].flatMap((s) => pins.find((p) => p.signal === s) ?? []).map((p) => ({ ...p, id: p.signal }));
  const seen = new Set([...digital, ...analog, ...power].map((p) => p.signal));
  const morpho: PinChoice[] = [];
  if (asks.some((a) => !seen.has(a.signal))) {
    for (const p of pins) {
      if (seen.has(p.signal) || !/^P[A-H]\d+$/.test(p.signal)) continue;
      seen.add(p.signal);
      morpho.push(p);
    }
    const key = (p: PinChoice) => p.signal.replace(/\d+$/, (n) => n.padStart(2, "0"));
    morpho.sort((a, b) => key(a).localeCompare(key(b)));
  }
  return { digital, analog, power, morpho };
}

export interface Target {
  /** A breadboard rail: the upper or lower one, + or −. */
  rail?: "t+" | "t-" | "b+" | "b-";
  /** Part pins the wire reaches, nearest first. */
  pins: PinRef[];
  /** A resistor on the way to them. */
  through?: string;
}

/** What a wire leads to, for its name: the part pins on its other end, seen past one resistor. */
export function target(ask: Ask, circuit: Circuit, nets: PinRef[][]): Target {
  const kind = new Map(circuit.parts.map((p) => [p.id, p.kind]));
  const board = ask.board.part;
  const isPart = (p: PinRef) => p.part !== board && !kind.get(p.part)?.startsWith("breadboard");
  const at = (p: PinRef) => nets.find((n) => n.some((q) => q.part === p.part && q.pin === p.pin)) ?? [p];
  const here = at(ask.to).filter(isPart);
  const rail = kind.get(ask.to.part)?.startsWith("breadboard") ? /^([tb])([pn])\d+$/.exec(ask.to.pin) : undefined;
  if (rail) return { rail: `${rail[1]}${rail[2] === "p" ? "+" : "-"}` as Target["rail"], pins: here };
  if (here.length === 1 && kind.get(here[0].part) === "resistor") {
    const far = at({ part: here[0].part, pin: here[0].pin === "1" ? "2" : "1" }).filter((p) => isPart(p) && p.part !== here[0].part);
    if (far.length) return { pins: far, through: here[0].part };
  }
  // A part before its pull-up or series resistor.
  return { pins: [...here].sort((a, b) => Number(kind.get(a.part) === "resistor") - Number(kind.get(b.part) === "resistor")) };
}
