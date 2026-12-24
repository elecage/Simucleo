// What of a circuit is operated by hand, as the phone screen offers it:
// one-button parts as big buttons, the others as the part itself, enlarged.
import type { PlacedPart } from "../editor/model";
import type { PartDef } from "../parts/types";

/** Parts only wired, never looked at closely. */
const PLAIN = new Set(["resistor"]);
/** Worth enlarging when tapped: anything but the boards and plain parts. */
export const enlargeable = (p: PlacedPart, defs: Record<string, Pick<PartDef, "category">>) =>
  !!defs[p.kind] && defs[p.kind].category !== "board" && !p.kind.startsWith("breadboard") && !PLAIN.has(p.kind);

export interface Operable {
  buttons: PlacedPart[];
  panels: PlacedPart[];
  /** Displays, servos and motors: too small to see in the whole circuit. */
  screens: PlacedPart[];
}

export function operable(parts: PlacedPart[], defs: Record<string, Pick<PartDef, "controls" | "pressable" | "category" | "ranges">>): Operable {
  const out: Operable = { buttons: [], panels: [], screens: [] };
  for (const p of parts) {
    const def = defs[p.kind];
    if (def?.pressable === "button") out.buttons.push(p);
    else if (def?.pressable || (def?.controls && Object.keys(def.controls).length) || def?.ranges) out.panels.push(p);
    else if (def?.category === "display" || def?.category === "actuator") out.screens.push(p);
  }
  // What shows text first.
  const text = (p: PlacedPart) => (defs[p.kind].category === "display" ? 0 : 1);
  out.screens.sort((a, b) => text(a) - text(b));
  return out;
}

/** How to work the part's controls, without the mouse wheel and moving parts. */
export function touchHints(def: Pick<PartDef, "controls">): string[] {
  const hints = Object.values(def.controls ?? {}).map((c) => {
    const all = c.hint.split(/(?<=\.) /);
    const some = all.filter((s) => !/휠|wheel|부품이 옮겨|moves the part/i.test(s)); // i18n-ok: a word looked for
    return (some.length ? some : all).join(" ");
  });
  return [...new Set(hints)];
}
