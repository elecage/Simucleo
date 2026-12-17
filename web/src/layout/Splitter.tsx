// A drag handle on the edge between two panels of the app grid. It sits in
// the grid area of the panel it resizes (overlapping that panel's edge), so
// it needs no column or row of its own and the default layout stays put.
//
// Drag to resize, double-click to go back to the default size; with the
// keyboard: arrows (Shift: bigger steps), Home/End for the limits, Enter to
// reset.
import { useRef, type KeyboardEvent, type PointerEvent as RPointerEvent } from "react";
import { t } from "../i18n";
import { clampSize, LIMITS, MAIN_MIN_H, MAIN_MIN_W, type PanelKey } from "./panelSizes";

/** The panel each handle resizes, and the edge it sits on. */
const PANEL: Record<PanelKey, { selector: string; edge: "right" | "left" | "top" }> = {
  lib: { selector: ".app > .library", edge: "right" },
  insp: { selector: ".app > .inspector", edge: "left" },
  lesson: { selector: ".app > .lesson-panel", edge: "left" },
  bottom: { selector: ".app > .bottom", edge: "top" },
};

const LABEL: Record<PanelKey, () => string> = {
  lib: () => t("부품 목록 너비 조절"),
  insp: () => t("속성 창 너비 조절"),
  lesson: () => t("실습 창 너비 조절"),
  bottom: () => t("아래 창 높이 조절"),
};

function measure(key: PanelKey) {
  const panel = document.querySelector<HTMLElement>(PANEL[key].selector);
  const main = document.querySelector<HTMLElement>(".app > main");
  const vertical = PANEL[key].edge === "top";
  const size = panel ? (vertical ? panel.offsetHeight : panel.offsetWidth) : 0;
  // The canvas keeps some room: the panel may grow only by what main can give.
  const spare = main ? (vertical ? main.offsetHeight - MAIN_MIN_H : main.offsetWidth - MAIN_MIN_W) : Infinity;
  return { size, max: Math.max(size, size + spare) };
}

export function Splitter({ panel, onResize }: { panel: PanelKey; onResize: (size: number | undefined) => void }) {
  const drag = useRef<{ start: number; size: number; max: number; id: number } | null>(null);
  const { edge } = PANEL[panel];
  const vertical = edge === "top";
  // Moving the pointer right (down) grows a panel whose handle is on its right
  // edge and shrinks one whose handle is on its left (top) edge.
  const sign = edge === "right" ? 1 : -1;

  const set = (v: number, max: number) => onResize(clampSize(panel, Math.min(v, max)));

  const onPointerDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const { size, max } = measure(panel);
    drag.current = { start: vertical ? e.clientY : e.clientX, size, max, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.classList.add(vertical ? "resizing-row" : "resizing-col");
  };
  const onPointerMove = (e: RPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const delta = (vertical ? e.clientY : e.clientX) - d.start;
    set(d.size + sign * delta, d.max);
  };
  const end = (e: RPointerEvent<HTMLDivElement>) => {
    if (!drag.current || drag.current.id !== e.pointerId) return;
    drag.current = null;
    document.body.classList.remove("resizing-row", "resizing-col");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 50 : 10;
    const { size, max } = measure(panel);
    const grow = vertical ? "ArrowUp" : edge === "right" ? "ArrowRight" : "ArrowLeft";
    const shrink = vertical ? "ArrowDown" : edge === "right" ? "ArrowLeft" : "ArrowRight";
    if (e.key === grow) set(size + step, max);
    else if (e.key === shrink) set(size - step, max);
    else if (e.key === "Home") set(LIMITS[panel].min, max);
    else if (e.key === "End") set(LIMITS[panel].max, max);
    else if (e.key === "Enter") onResize(undefined);
    else return;
    e.preventDefault();
  };

  return (
    <div
      className={`splitter splitter-${panel} ${vertical ? "row" : "col"}`}
      role="separator"
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-label={LABEL[panel]()}
      title={t("끌어서 크기 조절 · 두 번 클릭하면 원래 크기")}
      tabIndex={0}
      data-testid={`splitter-${panel}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onResize(undefined)}
      onKeyDown={onKeyDown}
    />
  );
}
