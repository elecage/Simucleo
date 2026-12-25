// What the editors of the PC screen (App) and the phone screen (phone/)
// share: a new part's place, a new wire's way, and their names and colours.
import { PART_BY_KIND } from "../parts";
import { boardExit, choosePin, routePoints } from "../schematic/wiring";
import { pinKey, pinPosition, type PinRef, type PlacedPart, type Point, type Project } from "./model";
import { t } from "../i18n";

export const WIRE_COLORS = ["#e53935", "#1e88e5", "#43a047", "#fdd835", "#fb8c00", "#8e24aa", "#212121"];
export const CATEGORY_LABEL: Record<string, string> = {
  board: t("보드"), basic: t("기본"), input: t("입력"), output: t("출력"),
  actuator: t("구동"), display: t("디스플레이"), sensor: t("센서"), module: t("모듈"),
};

/**
 * Where a new part goes: the first free spot around `c`, where none of its
 * pins lands on an existing pin (pins at the same point are connected) or
 * inside another part's body.
 */
export function freeSpot(parts: PlacedPart[], kind: string, c: Point): Point {
  const def = PART_BY_KIND[kind];
  const used = new Set<string>();
  for (const p of parts) {
    for (const q of PART_BY_KIND[p.kind]?.pins ?? []) used.add(`${p.x + q.x},${p.y + q.y}`);
  }
  const fits = (x: number, y: number) =>
    def.pins.every((q) => {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (used.has(`${x + q.x + dx},${y + q.y + dy}`)) return false;
      return true;
    }) &&
    // Nor over another part's body (a board or breadboard would also plug
    // it in by accident); keep a one-step margin, and room for labels above.
    !parts.some((p) => {
      const d = PART_BY_KIND[p.kind];
      return d && x + def.w + 1 >= p.x && x - 1 <= p.x + d.w && y + def.h + 1 >= p.y - 1 && y - 2 <= p.y + d.h;
    });
  const x = Math.round(c.x - def.w / 2);
  const y = Math.round(c.y - def.h / 2);
  for (let ring = 0; ring < 40; ring++) {
    for (let i = -ring; i <= ring; i++) {
      for (const [dx, dy] of [[i * 2, -ring * 2], [i * 2, ring * 2], [-ring * 2, i * 2], [ring * 2, i * 2]]) {
        if (fits(x + dx, y + dy)) return { x: x + dx, y: y + dy };
      }
    }
  }
  return { x, y };
}

/** The pins a wire between two terminals of the schematic joins: of each (all GND pins, the two legs of a switch), a free one near the other. */
export function wireBetween(project: Pick<Project, "parts" | "wires">, a: { part: string; ids: string[] }, b: { part: string; ids: string[] }): { a: PinRef; b: PinRef } | null {
  const used = new Set(project.wires.flatMap((w) => [pinKey(w.a), pinKey(w.b)]));
  const options = ({ part, ids }: typeof a) => {
    const p = project.parts.find((q) => q.id === part);
    return ids.flatMap((id) => {
      const at = p && pinPosition(p, id);
      return at ? [{ id, at, used: used.has(pinKey({ part, pin: id })) }] : [];
    });
  };
  const [optA, optB] = [options(a), options(b)];
  if (!optA.length || !optB.length) return null;
  // Each end on the pin of its terminal nearest the other end.
  const ca = choosePin(optA, optB[0].at)!;
  const cb = choosePin(optB, ca.at)!;
  return { a: { part: a.part, pin: ca.id }, b: { part: b.part, pin: cb.id } };
}

/** Bend points of a wire between two pins: square, and leaving the board on a lane of its own. */
export function wireRoute(project: Pick<Project, "parts" | "wires">, a: PinRef, b: PinRef): Point[] {
  const board = (id: string) => project.parts.find((q) => q.id === id && q.kind === "nucleo-f401re");
  // A lane beside the board's other wires (four, then again).
  const lane = project.wires.filter((w) => board(w.a.part) || board(w.b.part)).length % 4;
  const at = (r: PinRef) => {
    const part = project.parts.find((p) => p.id === r.part);
    return part && pinPosition(part, r.pin);
  };
  const [pa, pb] = [at(a), at(b)];
  if (!pa || !pb) return [];
  const exit = (r: PinRef, y: number) => {
    const p = board(r.part);
    return p && boardExit(y, { y: p.y, h: PART_BY_KIND[p.kind].h }, lane);
  };
  return routePoints(pa, pb, exit(a, pa.y), exit(b, pb.y));
}
