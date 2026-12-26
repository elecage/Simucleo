// Is the simulation behind, and what holds it up? Pure; test/phone-check.test.ts.
import { BEHIND, UI_BOUND } from "../sim/perf.ts";

/** null: it keeps up (or stands still). At ×1, the only speed of the phone screen. */
export function behindBy(p: { ratio: number | null; busy: number }): "drawing" | "computing" | null {
  if (p.ratio === null || p.ratio >= BEHIND) return null;
  return p.busy >= UI_BOUND ? "drawing" : "computing";
}
