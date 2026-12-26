// The circuit as it is plugged in on the table. The drawing's tactile switch
// is a hole wider than the real one and joins its legs the other way round
// (parts/basic.tsx): plugged in as drawn, signal and GND would be joined for
// good. Here it is the real one, with the wires at it moved to the rows that
// make the same circuit. A breadboard with nothing in it is left out.
import type { PinRef, PlacedPart, Project, WireModel } from "../../editor/model";
import { pinKey, pinPosition } from "../../editor/model";
import { PART_BY_KIND } from "../../parts";
import { nucleoF401re } from "../../parts/nucleo";

type Circuit = Pick<Project, "parts" | "wires">;
export const isBreadboard = (kind: string | undefined) => !!kind?.startsWith("breadboard");
const UPPER = ["a", "b", "c", "d", "e"];
const LOWER = ["f", "g", "h", "i", "j"];
const COLUMNS = 30;

/** The breadboard's hole a leg is in. */
export function holeAt(p: PlacedPart, pin: string, parts: PlacedPart[]): PinRef | null {
  const at = pinPosition(p, pin)!;
  for (const b of parts) {
    const h = isBreadboard(b.kind) && PART_BY_KIND[b.kind].pins.find((h) => b.x + h.x === at.x && b.y + h.y === at.y);
    if (h) return { part: b.id, pin: h.id };
  }
  return null;
}
/** Every hole with a leg in it, and whose. */
export function legHoles(parts: PlacedPart[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of parts) {
    if (p.kind === nucleoF401re.kind || isBreadboard(p.kind)) continue;
    for (const pin of PART_BY_KIND[p.kind]?.pins ?? []) {
      const hole = holeAt(p, pin.id, parts);
      if (hole) out.set(pinKey(hole), p.id);
    }
  }
  return out;
}

/** The switch in its real size, and where the wires at it go; null: no room for it there. */
function refit(sw: PlacedPart, c: Circuit): Circuit | null {
  const at = holeAt(sw, "1a", c.parts);
  const under = holeAt(sw, "2a", c.parts);
  if (!at || !under || at.pin[0] !== "e" || under.pin !== `f${at.pin.slice(1)}`) return null;
  const first = Number(at.pin.slice(1));
  const legs = legHoles(c.parts.filter((p) => p.id !== sw.id));
  const strip = (half: string[], col: number) => half.map((r) => `${at.part}:${r}${col}`);
  const full = (keys: string[]) => keys.some((k) => legs.has(k));
  const wired = new Set(c.wires.flatMap((w) => [pinKey(w.a), pinKey(w.b)]));
  // Contact 1 on the left, 2 on the right; or all of it a hole further on.
  for (const shift of [0, 1]) {
    const col = { 1: first + shift, 2: first + shift + 2 };
    if (col[2] > COLUMNS) continue;
    const was = (half: string[]) => [first, first + 3].map((x) => ({ col: x, keys: strip(half, x) }));
    // What the drawing joins to a contact: above the channel to 1, below it to 2.
    const mine = [[1, UPPER], [2, LOWER]] as const;
    // A part's leg cannot be moved.
    if (mine.some(([n, half]) => was(half).some((s) => s.col !== col[n] && full(s.keys)))) continue;
    // Nothing else may be in the rows it takes now.
    const own = new Set(mine.flatMap(([, half]) => was(half).flatMap((s) => s.keys)));
    if ([col[1], col[2]].some((x) => [UPPER, LOWER].some((half) => strip(half, x).some((k) => !own.has(k) && (legs.has(k) || wired.has(k)))))) continue;
    const taken = new Set([...legs.keys(), ...[col[1], col[2]].flatMap((x) => [`${at.part}:e${x}`, `${at.part}:f${x}`])]);
    const moved = new Map<string, string>();
    let room = true;
    for (const [n, half] of mine) {
      for (const k of [...wired].filter((k) => was(half).some((s) => s.keys.includes(k)))) {
        const row = k[k.indexOf(":") + 1];
        const to = [row, ...half].map((r) => `${r}${col[n]}`).find((h) => !taken.has(`${at.part}:${h}`));
        if (!to) room = false;
        else {
          taken.add(`${at.part}:${to}`);
          if (`${at.part}:${to}` !== k) moved.set(k, to);
        }
      }
    }
    if (!room) continue;
    const parts = c.parts.map((p) => (p.id === sw.id ? { ...p, kind: "tact-switch-6mm", x: p.x + shift } : p));
    const wires = c.wires.map((w) => moveEnds(w, moved, at.part, c.parts));
    return { parts, wires };
  }
  return null;
}

/** The wire with its ends in other holes; its last bends follow them. */
function moveEnds(w: WireModel, moved: Map<string, string>, board: string, parts: PlacedPart[]): WireModel {
  let out = w;
  for (const end of ["a", "b"] as const) {
    const to = moved.get(pinKey(w[end]));
    if (!to) continue;
    const bb = parts.find((p) => p.id === board)!;
    const [from, now] = [pinPosition(bb, w[end].pin)!, pinPosition(bb, to)!];
    const points = out.points?.map((p) => ({ ...p }));
    const next = points?.[end === "a" ? 0 : points.length - 1];
    if (next?.x === from.x) next.x = now.x;
    else if (next?.y === from.y) next.y = now.y;
    out = { ...out, [end]: { part: board, pin: to }, ...(points ? { points } : {}) };
  }
  return out;
}

export function onTable<T extends Circuit>(project: T): T {
  let c: Circuit = project;
  for (const sw of project.parts.filter((p) => p.kind === "tact-switch")) {
    const placed = !!holeAt(sw, "1a", c.parts);
    c = placed ? (refit(sw, c) ?? c) : { ...c, parts: c.parts.map((p) => (p.id === sw.id ? { ...p, kind: "tact-switch-6mm" } : p)) };
  }
  const legs = legHoles(c.parts);
  const used = (id: string) => c.wires.some((w) => w.a.part === id || w.b.part === id) || [...legs.keys()].some((k) => k.startsWith(`${id}:`));
  return { ...project, parts: c.parts.filter((p) => !isBreadboard(p.kind) || used(p.id)), wires: c.wires };
}
