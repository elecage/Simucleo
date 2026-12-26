// What a lesson looks like on the phone: its circuit with the parts plugged
// in, and the wires left to the student.
import { projectNets } from "../editor/nets";
import type { Project } from "../editor/model";
import { COLOR_NAME } from "../editor/PropField";
import { t } from "../i18n";
import { isWiring, type Lesson, type WiringCheck } from "../lessons/types";
import { evaluateWiring, type WiringContext } from "../lessons/wiring";
import { PART_BY_KIND } from "../parts";
import { nucleoF401re, nucleoSignal } from "../parts/nucleo";
import { findAsks, target, type Ask, type PinChoice } from "./wires";

type Circuit = Pick<Project, "parts" | "wires">;

export const BOARD_PINS: PinChoice[] = (() => {
  const arduino = (id: string) => (/^[AD]\d+$/.test(id) ? 0 : 1);
  return nucleoF401re.pins
    .flatMap((p) => {
      const signal = nucleoSignal(p.id);
      return signal ? [{ id: p.id, signal }] : [];
    })
    .sort((a, b) => arduino(a.id) - arduino(b.id));
})();

const HEADER = new Map(BOARD_PINS.filter((p) => /^[AD]\d+$/.test(p.id)).map((p) => [p.signal, p.id]));
/** A part as it tells circuits apart: the board and the breadboard are in all of them. */
export const taskPart = (kind: string) => (PART_BY_KIND[kind] && PART_BY_KIND[kind].category !== "board" && !kind.startsWith("breadboard") ? PART_BY_KIND[kind].name : undefined);
export const nameOf = (kind: string) => PART_BY_KIND[kind]?.name ?? kind;

/** A chosen signal as the board prints it: `D7`, `GND`, `PB13`. */
export const pinName = (signal: string) => HEADER.get(signal) ?? signal;

/** A text about MCU pins, with their names on the board: `PA8` → `D7`. */
export const onBoard = (text: string) => text.replace(/\bP[A-H]\d{1,2}(?: \(([AD]\d{1,2})\))?/g, (all, name) => name ?? pinName(all));

export const context = (c: Circuit): WiringContext => ({
  parts: c.parts,
  nets: projectNets(c).map((pins) => ({ pins })),
  boardSignal: (kind, pin) => (kind === nucleoF401re.kind ? nucleoSignal(pin) : undefined),
  nameOf,
  headerOf: (s) => HEADER.get(s),
  warnings: [],
});

/** The lesson's checks that a circuit alone decides (the warnings come from the running simulator). */
const wiringChecks = (l: Lesson) => l.steps.flatMap((s) => s.checks).filter((c): c is WiringCheck => isWiring(c) && c.type !== "noWarnings");

export function failingChecks(l: Lesson, c: Circuit): { index: number; check: WiringCheck; hint?: string }[] {
  const ctx = context(c);
  return wiringChecks(l).flatMap((check, index) => {
    const r = evaluateWiring(check, ctx);
    return r.pass ? [] : [{ index, check, hint: check.hint ?? r.hint }];
  });
}
export const checkCount = (l: Lesson) => wiringChecks(l).length;

export const lessonAsks = (l: Lesson, finished: Circuit): Ask[] =>
  findAsks(finished, { signalOf: nucleoSignal, failing: (c) => failingChecks(l, c).map((f) => f.index) });

const RAIL = {
  "t+": t("브레드보드 위쪽 + 줄"),
  "t-": t("브레드보드 위쪽 − 줄"),
  "b+": t("브레드보드 아래쪽 + 줄"),
  "b-": t("브레드보드 아래쪽 − 줄"),
};

/** A breadboard hole as it is printed: `브레드보드 j11`, or its rail. */
export function holeName(pin: string): string {
  const rail = /^([tb])([pn])\d+$/.exec(pin);
  return rail ? RAIL[`${rail[1]}${rail[2] === "p" ? "+" : "-"}` as keyof typeof RAIL] : `${t("브레드보드")} ${pin}`;
}

/** A part by its colour where that tells it from the others (LEDs), else numbered. */
export function partName(id: string, parts: { id: string; kind: string; props: Record<string, string | number> }[]): string {
  const { kind, props } = parts.find((p) => p.id === id)!;
  const same = parts.filter((p) => p.kind === kind);
  if (same.length < 2) return nameOf(kind);
  const color = COLOR_NAME[String(props.color)];
  return color && same.filter((p) => p.props.color === props.color).length === 1 ? `${nameOf(kind)} ${color}` : `${nameOf(kind)} ${same.map((p) => p.id).sort((a, b) => a.localeCompare(b, "en", { numeric: true })).indexOf(id) + 1}`;
}

/** What each wire leads to, in words. `circuit`: without the wires asked for. */
export function askLabels(asks: Ask[], circuit: Circuit): string[] {
  const nets = projectNets(circuit);
  const part = (id: string) => partName(id, circuit.parts);
  return asks.map((ask) => {
    const x = target(ask, circuit, nets);
    if (x.rail) {
      // What it feeds tells a student which supply it needs.
      const fed = [...new Set(x.pins.map((p) => nameOf(circuit.parts.find((q) => q.id === p.part)!.kind)))];
      return `${RAIL[x.rail]}${fed.length ? ` (${fed.slice(0, 3).join(", ")}${fed.length > 3 ? " …" : ""})` : ""}`;
    }
    const p = x.pins[0];
    if (!p) return t("브레드보드");
    const pin = `${part(p.part)} · ${p.pin}`;
    return x.through ? t("{pin} (저항 쪽)", { pin }) : pin;
  });
}
