// For the configuration tool's wiring check (M36): the parts on each MCU
// pin's net, and behind a series resistor on it (an LED with its resistor).
import { pinKey, type PinRef, type PlacedPart } from "../editor/model";
import { PART_BY_KIND } from "../parts";
import { nucleoSignal } from "../parts/nucleo";
import type { WiredPart, WiredPins } from "./wiring";

export function wiredPinsOf(all: PlacedPart[], nets: { pins: PinRef[] }[]): WiredPins {
  const partOf = (id: string) => all.find((q) => q.id === id);
  const kindOf = (id: string) => partOf(id)?.kind ?? "";
  const netByKey = new Map<string, PinRef[]>();
  for (const net of nets) for (const p of net.pins) netByKey.set(pinKey(p), net.pins);
  const out: WiredPins = {};
  for (const net of nets) {
    const mcu = [...new Set(net.pins.filter((p) => kindOf(p.part) === "nucleo-f401re").map((p) => nucleoSignal(p.pin) ?? ""))].filter((s) => /^P[A-H]\d+$/.test(s));
    if (!mcu.length) continue;
    const parts: WiredPart[] = [];
    const add = (p: PinRef) => {
      const kind = kindOf(p.part);
      if (!kind || kind === "nucleo-f401re" || kind.startsWith("breadboard") || parts.some((x) => x.part === p.part && x.pin === p.pin)) return;
      parts.push({ part: p.part, kind, pin: p.pin, name: PART_BY_KIND[kind]?.name ?? kind, props: partOf(p.part)?.props });
    };
    for (const p of net.pins) {
      add(p);
      if (kindOf(p.part) !== "resistor") continue;
      for (const other of PART_BY_KIND.resistor?.pins ?? []) {
        if (other.id === p.pin) continue;
        const behind = netByKey.get(pinKey({ part: p.part, pin: other.id })) ?? [];
        if (behind.some((q) => kindOf(q.part) === "nucleo-f401re")) continue;
        for (const q of behind) if (q.part !== p.part) add(q);
      }
    }
    for (const m of mcu) out[m] = [...(out[m] ?? []), ...parts];
  }
  return out;
}
