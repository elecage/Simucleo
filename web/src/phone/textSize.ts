// How large the phone screen's words are: chosen here, else as the phone says
// (iPhones do; Android's browsers keep it to themselves). Every font size of
// the style sheets is multiplied by `--text-size`; on the PC's screen it is 1.
import { useSyncExternalStore } from "react";

export const SIZES = [1, 1.2, 1.4] as const;
export type TextSize = (typeof SIZES)[number];
export const TEXT_KEY = "phone.text";

/** The size nearest to what is asked for. */
export const nearestSize = (x: number): TextSize => SIZES.reduce((best, s) => (Math.abs(s - x) < Math.abs(best - x) ? s : best));

function ofPhone(): TextSize {
  if (typeof document === "undefined" || !globalThis.CSS?.supports?.("font", "-apple-system-body")) return 1;
  const probe = document.createElement("span");
  probe.style.font = "-apple-system-body";
  document.body.append(probe);
  const px = Number.parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  // (17 px is an iPhone's middle setting.)
  return px >= 17 ? nearestSize(px / 17) : 1;
}

let size: TextSize | null = null;
const subs = new Set<() => void>();
export function textSize(): TextSize {
  if (size === null) {
    let kept = Number.NaN;
    try {
      kept = Number(localStorage.getItem(TEXT_KEY) ?? Number.NaN);
    } catch {
      // No storage: as the phone says.
    }
    size = SIZES.find((s) => s === kept) ?? ofPhone();
  }
  return size;
}
export function setTextSize(s: TextSize) {
  size = s;
  try {
    localStorage.setItem(TEXT_KEY, String(s));
  } catch {
    // Kept until the page is left.
  }
  for (const f of subs) f();
}
export const useTextSize = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), textSize);
