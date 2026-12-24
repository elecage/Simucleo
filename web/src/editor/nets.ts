// Nets of a project without the simulator, joined as the core joins them
// (`simucleo_circuit::netlist`): part-internal buses, drawn wires and pins
// sharing a grid point.
import { busCatalog } from "../parts";
import { pinKey, toCircuit, type PinRef, type Project } from "./model";

export function projectNets(project: Pick<Project, "parts" | "wires">): PinRef[][] {
  const circuit = toCircuit(project);
  const buses = busCatalog();
  const parent = new Map<string, string>();
  const pins = new Map<string, PinRef>();
  const find = (p: PinRef): string => {
    const x = pinKey(p);
    if (!parent.has(x)) {
      parent.set(x, x);
      pins.set(x, p);
    }
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(x, r);
    return r;
  };
  const union = (a: PinRef, b: PinRef) => {
    const [ra, rb] = [find(a), find(b)];
    if (ra !== rb) parent.set(ra, rb);
  };
  for (const part of circuit.parts) {
    for (const bus of buses[part.kind] ?? []) for (const pin of bus) union({ part: part.id, pin: bus[0] }, { part: part.id, pin });
  }
  for (const w of circuit.wires) union(w.a, w.b);
  const groups = new Map<string, PinRef[]>();
  for (const p of pins.values()) {
    const r = find(p);
    groups.set(r, [...(groups.get(r) ?? []), p]);
  }
  return [...groups.values()];
}
