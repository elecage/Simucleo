// Resizable panels: the widths of the parts library, the inspector and the
// lesson panel, and the height of the bottom tabs. A size the user has not
// changed stays undefined, so the stylesheet's default applies (the default
// layout, and every test that measures it, does not move).

export type PanelKey = "lib" | "insp" | "lesson" | "bottom";
export type PanelSizes = Partial<Record<PanelKey, number>>;

export const SIZES_KEY = "simucleo.panelSizes";

/** Each panel's own limits, in CSS pixels. */
export const LIMITS: Record<PanelKey, { min: number; max: number }> = {
  lib: { min: 120, max: 480 },
  insp: { min: 180, max: 640 },
  lesson: { min: 240, max: 800 },
  bottom: { min: 90, max: 2000 },
};

/** The canvas keeps at least this much room in each direction. */
export const MAIN_MIN_W = 240;
export const MAIN_MIN_H = 160;

export function clampSize(key: PanelKey, v: number): number {
  const { min, max } = LIMITS[key];
  return Math.round(Math.min(max, Math.max(min, v)));
}

/** Reads saved sizes, dropping anything that is not a number in range. */
export function parseSizes(raw: string | null | undefined): PanelSizes {
  if (!raw) return {};
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!v || typeof v !== "object") return {};
  const out: PanelSizes = {};
  for (const k of Object.keys(LIMITS) as PanelKey[]) {
    const n = (v as Record<string, unknown>)[k];
    if (typeof n === "number" && Number.isFinite(n)) out[k] = clampSize(k, n);
  }
  return out;
}

/** The CSS custom properties the grid template reads. */
export function sizeVars(s: PanelSizes): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of Object.keys(LIMITS) as PanelKey[]) {
    const n = s[k];
    // Capped by the window too, so a size chosen on a big screen does not
    // squeeze the canvas away on a smaller one.
    if (n !== undefined) out[`--${k}-size`] = k === "bottom" ? `min(${n}px, 75vh)` : `min(${n}px, 40vw)`;
  }
  return out;
}
