// Free wiring by finger: from pin to pin with arrow keys, for holes too
// small to hit. Pure, for the unit tests.
import type { PinRef, Point } from "../editor/model";

export interface PlacedPin extends PinRef {
  x: number;
  y: number;
}

const same = (a: PinRef, b: PinRef) => a.part === b.part && a.pin === b.pin;

/**
 * The pin one step from `at` in a direction: the nearest that lies more
 * that way than sideways. Pins on the same point (a leg in its hole) are
 * one step's worth, so the arrows never get stuck on them.
 */
export function nextPin(pins: PlacedPin[], at: PinRef, dir: Point): PlacedPin | null {
  const here = pins.find((p) => same(p, at));
  if (!here) return null;
  let best: PlacedPin | null = null;
  let bestD = Infinity;
  for (const p of pins) {
    const along = (p.x - here.x) * dir.x + (p.y - here.y) * dir.y;
    const aside = Math.abs((p.x - here.x) * dir.y) + Math.abs((p.y - here.y) * dir.x);
    if (along <= 0 || aside > along) continue;
    const d = along + 2 * aside;
    if (d < bestD) [best, bestD] = [p, d];
  }
  return best;
}

/** A new wire's colour, as people pick them: black for ground, red for supplies, the others in turn. */
export function wireColor(signals: Iterable<string>, count: number, others: string[]): string {
  const s = [...signals];
  if (s.includes("GND")) return "#212121";
  if (s.some((x) => ["3V3", "5V", "VIN", "E5V"].includes(x))) return "#e53935";
  return others[count % others.length];
}
