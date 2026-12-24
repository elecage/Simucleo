// The source view and the waveform view as both screens keep them: mounted
// while another tab is shown, redrawn only when there is something to see.
import { memo } from "react";
import type { Runner } from "../sim/useRunner";
import { SourceView } from "./SourceView";
import { scopeThrottled, Waveform } from "./Waveform";

/** What changes with every frame: a hidden tab does not redraw for these (M31). */
const LIVE: ReadonlySet<string> = new Set(["frame", "speed", "console", "bluetooth", "memory", "xmodem"]);

/**
 * For `memo`: a tab kept mounted while hidden (the source view, the
 * waveform view) redraws only when shown, or when something other than
 * the running simulation's live state changed (a breakpoint placed, a
 * pause, new firmware). Its frame listeners keep collecting meanwhile.
 */
export function sameWhileHidden<P extends { runner: Runner; active?: boolean }>(a: P, b: P): boolean {
  if (b.active || a.active !== b.active) return false;
  return onlyLiveChanged(a, b);
}
function onlyLiveChanged<P extends { runner: Runner }>(a: P, b: P): boolean {
  for (const k of Object.keys(b) as (keyof P)[]) if (k !== "runner" && a[k] !== b[k]) return false;
  for (const k of Object.keys(b.runner) as (keyof Runner)[]) {
    if (!LIVE.has(k) && a.runner[k] !== b.runner[k]) return false;
  }
  return true;
}
export const KeptSource = memo(SourceView, sameWhileHidden);
export const KeptWaveform = memo(
  Waveform,
  (a, b) =>
    sameWhileHidden(a, b) ||
    (!!a.active && !!b.active && b.runner.running && scopeThrottled(b.runner.running) && onlyLiveChanged(a, b)),
);
