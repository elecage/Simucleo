// Undo and redo of circuit edits (parts, their settings and wires). The
// code editor has its own history; knobs and sliders a student operates
// while it runs are not edits.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlacedPart, Project } from "./model";

/** A circuit's identity: parts, places, settings and wires, without the values of live controls (numbers). */
const editKey = (p: Project) =>
  JSON.stringify([
    p.parts.map((q) => [q.id, q.kind, q.x, q.y, Object.entries(q.props).filter(([, v]) => typeof v !== "number")]),
    p.wires.map((w) => [w.id, w.a.part, w.a.pin, w.b.part, w.b.pin, w.color, w.points ?? []]),
  ]);

/** The same, with the student's sources: did anything change that replacing the project would lose? */
export const circuitKey = (p: Project) => editKey(p) + JSON.stringify(p.code?.files ?? null);

/**
 * The parts to go back to, with the numbers (live controls) of the parts
 * that are there now: undoing a wire must not turn a knob back.
 */
export const keepLive = (back: PlacedPart[], now: PlacedPart[]): PlacedPart[] =>
  back.map((q) => {
    const cur = now.find((p) => p.id === q.id && p.kind === q.kind);
    if (!cur) return q;
    const live = Object.entries(cur.props).filter(([k, v]) => typeof v === "number" && typeof (q.props[k] ?? v) === "number");
    return { ...q, props: { ...q.props, ...Object.fromEntries(live) } };
  });

/** Which parts and wires there are: adding or removing one is always an edit of its own. */
const members = (p: Project) => [...p.parts, ...p.wires].map((x) => x.id).join();

/** Moves closer together than this (a part being dragged) are undone as one. */
const JOIN_MS = 400;
const LIMIT = 100;

export function useCircuitHistory(project: Project, setProject: (f: (p: Project) => Project) => void) {
  const past = useRef<Project[]>([]);
  const future = useRef<Project[]>([]);
  const last = useRef({ project, key: editKey(project), at: 0 });
  /** The next change comes from here or from opening a project: not an edit. */
  const skip = useRef<"clear" | "step" | null>(null);
  const [counts, setCounts] = useState({ undo: 0, redo: 0 });
  const report = () => setCounts({ undo: past.current.length, redo: future.current.length });

  useEffect(() => {
    if (project === last.current.project) return;
    const key = editKey(project);
    const now = performance.now();
    const how = skip.current;
    skip.current = null;
    if (how === "clear") past.current = future.current = [];
    else if (how === null) {
      if (key === last.current.key) {
        last.current.project = project; // a control moved: undo keeps its value
        return;
      }
      const moved = members(project) === members(last.current.project);
      if (!moved || now - last.current.at > JOIN_MS || !past.current.length) past.current = [...past.current, last.current.project].slice(-LIMIT);
      future.current = [];
    }
    last.current = { project, key, at: how === null ? now : 0 };
    report();
  }, [project]);

  const step = useCallback(
    (from: typeof past, to: typeof past) => {
      const back = from.current.at(-1);
      if (!back) return;
      from.current = from.current.slice(0, -1);
      to.current = [...to.current, last.current.project];
      skip.current = "step";
      // Only the circuit: code and scope settings stay as they are now.
      setProject((p) => ({ ...p, parts: keepLive(back.parts, p.parts), wires: back.wires }));
    },
    [setProject],
  );
  const undo = useCallback(() => step(past, future), [step]);
  const redo = useCallback(() => step(future, past), [step]);
  const clearHistory = useCallback(() => void (skip.current = "clear"), []);
  return { undo, redo, clearHistory, canUndo: counts.undo > 0, canRedo: counts.redo > 0 };
}
