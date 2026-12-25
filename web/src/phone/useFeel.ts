// The phone shakes with the relays, motors and buzzers of the circuit.
import { useEffect, useRef } from "react";
import type { PlacedPart } from "../editor/model";
import type { VisualState } from "../parts/types";
import { BEAT, feel, shakeFor } from "./feel";

/** (No iPhone does: there the button is left out.) */
export const canShake = typeof navigator !== "undefined" && typeof navigator.vibrate === "function";

export function useFeel(visuals: Record<string, VisualState>, parts: PlacedPart[], enabled: boolean): void {
  const latest = useRef({ visuals, parts });
  latest.current = { visuals, parts };
  useEffect(() => {
    if (!enabled) return;
    let was: Record<string, VisualState> | null = null;
    const timer = setInterval(() => {
      const { visuals, parts } = latest.current;
      const ms = document.hidden ? 0 : shakeFor(feel(parts, visuals, was));
      was = visuals;
      if (ms) navigator.vibrate(ms);
    }, BEAT);
    return () => {
      clearInterval(timer);
      navigator.vibrate(0);
    };
  }, [enabled]);
}
