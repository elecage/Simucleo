import { memo, useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent as RPointerEvent } from "react";
import { PART_BY_KIND } from "../parts";
import { PITCH, type ControlPointer, type ControlSession, type PartDef, type PropValues, type VisualState } from "../parts/types";
import { pinKey, pinPosition, type PlacedPart as PartInstance, type PinRef, type Point, type Project } from "./model";
import { LightRoomContext, PartOriginContext } from "../parts/light";
import { usePerfLite } from "../sim/perfStore";
import { countRender } from "../sim/renderCount";
import { sameJson } from "../sim/sameJson";
import { t } from "../i18n";
import { typingIn } from "./typing";

interface Props {
  project: Project;
  /** Pin keys (`part:pin`) electrically connected to the hovered pin. */
  netOf: (pin: PinRef) => Set<string>;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onMovePart: (id: string, x: number, y: number) => void;
  /** A new wire, with the bend points (grid units) clicked on the way. */
  onAddWire: (a: PinRef, b: PinRef, points: Point[]) => void;
  /** The bend points of a wire were edited. */
  onUpdateWire?: (id: string, points: Point[]) => void;
  /** A live input on a part (a potentiometer knob, a lamp over an LDR, …) was operated. */
  onPropChange?: (id: string, key: string, value: number) => void;
  /** An end of a wire was dragged onto another pin. */
  onMoveWireEnd?: (id: string, end: "a" | "b", pin: PinRef) => void;
  /** Live state from the simulator, by part id (LED brightness, …). */
  visuals?: Record<string, VisualState>;
  /** A pressable element (`data-action`) on a part went down or up. */
  onPartAction?: (partId: string, action: string, down: boolean) => void;
  /** Changes when a different project is loaded: zoom to fit it. */
  fitKey?: number;
  /** What to fit instead of the whole circuit (grid units). */
  box?: { x0: number; y0: number; x1: number; y1: number };
  /** With `operate`: what a screen reader says of the drawing. */
  said?: string;
  /** Reports the centre of the visible area (grid units) when it moves. */
  onViewCenter?: (p: Point) => void;
  /** Bring this part into view if it is not (e.g. just added). */
  reveal?: { id: string; seq: number };
  /** Pins (`part:pin`) of wiring checks that failed at grading (M24). */
  marks?: Set<string>;
  /** The room's light is off: only what shines shows clearly. */
  dark?: boolean;
  /**
   * For fingers (the phone screen): the circuit is operated, not edited.
   * One finger works a control or moves the view, two zoom; parts stay put,
   * pins and wires do nothing. Fits itself again when its size changes,
   * until the view was moved.
   */
  operate?: boolean;
  /**
   * With `operate`, for one enlarged part: the view never moves, and a touch
   * just beside a control or key works the nearest one.
   */
  still?: boolean;
  /**
   * With `operate`, editing by finger: controls rest, a tap reports what is
   * under it and the selected part follows the finger.
   */
  onTap?: (hit: Tap) => void;
  /** The pin looked at and the one a wire is being drawn from, with a line between them. The view follows `at`. */
  aim?: Aim;
}

/** What a tap found: the nearest pin, wire and part within a finger's reach. */
export interface Tap {
  pin: PinRef | null;
  wire: string | null;
  part: string | null;
}
export interface Aim {
  at: PinRef | null;
  from: PinRef | null;
}

type Drag =
  /** `tap`: by finger, where it went down until it has clearly moved (it may be a tap). */
  | { kind: "part"; id: string; dx: number; dy: number; tap?: { x: number; y: number } }
  /** `tap`: the part it started on, selected if the finger does not move (operate mode). */
  | { kind: "pan"; sx: number; sy: number; vx: number; vy: number; tap?: string }
  | { kind: "wire"; sx: number; sy: number; moved: boolean }
  | { kind: "point"; wire: string; index: number }
  | { kind: "end"; wire: string; end: "a" | "b" }
  /** Operating a control on a part (`data-drag`, see `PartDef.controls`). */
  | { kind: "control"; key: string; part: string; sx: number; sy: number; holdOnly: boolean; dx: number; dy: number };

/** A control gesture in progress, or one still animating after the release. */
interface Live {
  part: string;
  control: string;
  session: ControlSession;
  held: boolean;
  /** Where the pointer was last. */
  at: ControlPointer;
}

/** Prop writes from a drag reach the simulator at most this often (ms):
 * each one re-sends the whole circuit. The drawing follows at once. */
const PROP_INTERVAL = 50;
/** Timed controls (a warming sensor) step this often (ms). */
const TICK_MS = 100;
/** Enough of them for any control to come to rest (10 min). */
const LET_GO_TICKS = 6000;
/** Pointer travel (px) that turns a press-and-hold control into a move. */
const HOLD_SLOP = 5;

interface Pending {
  start: PinRef;
  points: Point[];
}

/** Boards and breadboards are the base layer: parts plug into them, so their
 * holes must not cover the parts (a resistor on the breadboard has to stay
 * clickable). */
const isBase = (kind: string) => kind.startsWith("breadboard") || PART_BY_KIND[kind]?.category === "board";
/** 100 % zoom. */
const BASE_SCALE = 1.6;
const MIN_SCALE = 0.3;
const MAX_SCALE = 8;
/** A click this close (canvas units) to a pin lands on the pin. */
const SNAP = 7;
/** Pointer travel (px) that turns a press on a pin into a drag-to-wire. */
const DRAG_START = 4;
/** A finger this close (px) to a control of an enlarged part means it. */
const FINGER = 16;
/** How long such a tap holds a key down (ms): firmware debounces and scans. */
const TAP_MS = 150;
/** Editing by finger: how far (px) from the finger a pin or wire is meant … */
const TAP_PIN = 26;
const TAP_WIRE = 16;
/** … the zoom a tap goes to first when holes are closer together than `TAP_PITCH` px, and the room (px) kept around the aimed pin. */
const TAP_SCALE = 2.4;
const TAP_PITCH = 16;
const AIM_ROOM = 36;

/** A wide circuit on a phone needs less than MIN_SCALE to fit. */
const MIN_SCALE_PHONE = 0.1;

/** What a part's body and pins do with the pointer: the canvas's latest handlers, behind a ref (M31). */
interface PartHandlers {
  bodyOver(e: RPointerEvent, def: PartDef): void;
  bodyLeave(): void;
  bodyDown(e: RPointerEvent, part: PartInstance, def: PartDef): void;
  pinDown(e: RPointerEvent, ref: PinRef): void;
  pinEnter(ref: PinRef, label: string): void;
  pinLeave(): void;
}
type Handlers = MutableRefObject<PartHandlers>;

interface BodyProps {
  part: PartInstance;
  selected: boolean;
  /** Control writes drawn but not sent yet. */
  extra: PropValues | undefined;
  visual: VisualState | undefined;
  /** The pressed element's action, if this part's. */
  action: string | undefined;
  /** The control held down, if this part's. */
  control: string | undefined;
  /** Out of view in performance mode: the simulator's changes wait (M31). */
  frozen: boolean;
  h: Handlers;
}

/**
 * A part's body. Memoized (M31): a frame redraws only the parts whose
 * state changed — a breadboard's 400 holes are not drawn again for every
 * blink of an LED.
 */
const PartBody = memo(
  function PartBody({ part, selected, extra, visual, action, control, h }: BodyProps) {
    countRender("part");
    const def = PART_BY_KIND[part.kind];
    return (
      <g
        data-id={part.id}
        transform={`translate(${part.x * PITCH} ${part.y * PITCH})`}
        className={selected ? "part selected" : "part"}
      >
        <g
          onPointerOver={(e) => h.current.bodyOver(e, def)}
          onPointerLeave={() => h.current.bodyLeave()}
          onPointerDown={(e) => h.current.bodyDown(e, part, def)}
        >
          <PartOriginContext.Provider value={{ x: part.x * PITCH, y: part.y * PITCH }}>
            {def.render({ ...def.props, ...part.props, ...extra }, {
              ...(visual ?? {}),
              pressed: action !== undefined && action !== "reset",
              action,
              control,
            })}
          </PartOriginContext.Provider>
        </g>
      </g>
    );
  },
  (a, b) =>
    a.part === b.part &&
    a.selected === b.selected &&
    a.extra === b.extra &&
    a.action === b.action &&
    a.control === b.control &&
    a.h === b.h &&
    ((a.frozen && b.frozen) || sameJson(a.visual, b.visual)),
);

/** A part's pin markers; `special` lists the pins drawn other than plain: `id=class` lines. */
const PinGroup = memo(function PinGroup({ part, special, h }: { part: PartInstance; special: string; h: Handlers }) {
  const cls = new Map(special ? special.split("\n").map((l) => l.split("=") as [string, string]) : []);
  return (
    <g transform={`translate(${part.x * PITCH} ${part.y * PITCH})`} data-pins={part.id}>
      {(PART_BY_KIND[part.kind]?.pins ?? []).map((pin) => {
        const ref = { part: part.id, pin: pin.id };
        return (
          <circle
            key={pin.id}
            data-pin={pin.id}
            cx={pin.x * PITCH}
            cy={pin.y * PITCH}
            r={4.2}
            className={cls.get(pin.id) ?? "pin"}
            onPointerDown={(e) => h.current.pinDown(e, ref)}
            onPointerEnter={() => h.current.pinEnter(ref, `${part.id}.${pin.label ?? pin.id}`)}
            onPointerLeave={() => h.current.pinLeave()}
          />
        );
      })}
    </g>
  );
});

/** SVG path of a wire through its bend points; without any, a gentle sag like a real jumper. */
function wirePath(a: Point, b: Point, points: Point[]): string {
  if (points.length === 0) {
    const sag = Math.min(40, Math.hypot(b.x - a.x, b.y - a.y) / 4);
    return `M ${a.x} ${a.y} C ${a.x} ${a.y + sag}, ${b.x} ${b.y + sag}, ${b.x} ${b.y}`;
  }
  return `M ${a.x} ${a.y} ` + [...points, b].map((p) => `L ${p.x} ${p.y}`).join(" ");
}

export function Canvas({
  project,
  netOf,
  selected,
  onSelect,
  onMovePart,
  onAddWire,
  onUpdateWire,
  onMoveWireEnd,
  onPropChange,
  visuals,
  onPartAction,
  fitKey,
  box,
  said,
  onViewCenter,
  reveal,
  marks,
  dark = false,
  operate = false,
  still = false,
  onTap,
  aim,
}: Props) {
  countRender("canvas");
  const lite = usePerfLite();
  const svgRef = useRef<SVGSVGElement>(null);
  const [lightLayer, setLightLayer] = useState<SVGGElement | null>(null);
  const room = useMemo(() => ({ layer: lightLayer, dark }), [lightLayer, dark]);
  const [view, setView] = useState({ x: 0, y: 0, scale: BASE_SCALE });
  // The viewBox is worked out from the canvas's size when it renders, so a
  // new size (a panel dragged wider, the window resized) must render again
  // — otherwise the old viewBox is stretched and the pointer misses.
  const [, setBox] = useState("");
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    let settled = 0;
    const ro = new ResizeObserver(() => {
      setBox(`${el.clientWidth}x${el.clientHeight}`);
      if (!operate || viewMoved.current) return;
      fitRef.current();
      // Once more when the size has settled (a phone's keyboard going away).
      clearTimeout(settled);
      settled = window.setTimeout(() => !viewMoved.current && fitRef.current(), 250);
    });
    ro.observe(el);
    return () => {
      clearTimeout(settled);
      ro.disconnect();
    };
  }, [operate]);
  /** The view was moved or zoomed since the last fit. */
  const viewMoved = useRef(false);
  const clampScale = useCallback((s: number) => Math.min(MAX_SCALE, Math.max(operate ? MIN_SCALE_PHONE : MIN_SCALE, s)), [operate]);
  /** The fingers on the canvas (operate mode), and the two zooming it. */
  const fingers = useRef(new Map<number, Point>());
  const pinch = useRef<{ d: number; x: number; y: number } | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The pointer the current drag follows (one gesture at a time). */
  const dragPointer = useRef<number | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [mouse, setMouse] = useState({ x: 0, y: 0 });
  const [hover, setHover] = useState<{ pin: PinRef; label: string } | null>(null);
  const [pressed, setPressed] = useState<{ part: string; action: string; pointer: number } | null>(null);
  /** The control under the pointer: its hint is shown next to it. */
  const [controlHint, setControlHint] = useState<{ text: string; x: number; y: number } | null>(null);
  /** The control held down now, shown by its part (`visual.control`). */
  const [held, setHeld] = useState<{ part: string; control: string } | null>(null);

  // ---------------------------------------------------- control props

  // Latest values for timers and native listeners.
  const projectRef = useRef(project);
  /**
   * Values sent on (onPropChange) that the project given to this render
   * may not have yet: a wheel notch right after a send read the part's
   * props before the parent re-rendered and lost the one before it. A new
   * project carries what was sent before it.
   */
  const sentProps = useRef(new Map<string, PropValues>());
  if (projectRef.current !== project) sentProps.current.clear();
  projectRef.current = project;
  const onPropChangeRef = useRef(onPropChange);
  onPropChangeRef.current = onPropChange;

  /** Values written but not yet sent on (drawn already). */
  const unsent = useRef(new Map<string, PropValues>());
  const [overlay, setOverlay] = useState<Record<string, PropValues>>({});
  const lastSent = useRef(0);
  const sendTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flushProps = useCallback(() => {
    clearTimeout(sendTimer.current ?? undefined);
    sendTimer.current = null;
    lastSent.current = performance.now();
    if (unsent.current.size === 0) return;
    for (const [part, values] of unsent.current) {
      sentProps.current.set(part, { ...sentProps.current.get(part), ...values });
      for (const [k, v] of Object.entries(values)) onPropChangeRef.current?.(part, k, v);
    }
    unsent.current.clear();
    setOverlay({});
  }, []);

  /** Write props from a control: drawn now, sent on at most every PROP_INTERVAL. */
  const writeProps = useCallback(
    (part: string, values: PropValues, now = false) => {
      unsent.current.set(part, { ...unsent.current.get(part), ...values });
      setOverlay((o) => ({ ...o, [part]: { ...o[part], ...values } }));
      const wait = PROP_INTERVAL - (performance.now() - lastSent.current);
      if (now || wait <= 0) flushProps();
      else sendTimer.current ??= setTimeout(flushProps, wait);
    },
    [flushProps],
  );

  /** A part's props as they are now, including unsent control writes. */
  const propsOf = useCallback((id: string) => {
    const part = projectRef.current.parts.find((p) => p.id === id);
    const def = part && PART_BY_KIND[part.kind];
    return { ...def?.props, ...part?.props, ...sentProps.current.get(id), ...unsent.current.get(id) };
  }, []);

  // Control sessions, by `part|control`. Timed ones tick until done.
  const live = useRef(new Map<string, Live>());
  const ticker = useRef<ReturnType<typeof setInterval> | null>(null);
  const tick = useCallback(() => {
    const t = performance.now();
    for (const [key, l] of live.current) {
      if (!projectRef.current.parts.some((p) => p.id === l.part)) {
        live.current.delete(key);
        continue;
      }
      if (!l.session.tick) continue;
      const r = l.session.tick(t, l.held, propsOf(l.part));
      if (r.set) writeProps(l.part, r.set, !l.held);
      if (r.done && !l.held) live.current.delete(key);
    }
    if (live.current.size === 0 && ticker.current) {
      clearInterval(ticker.current);
      ticker.current = null;
    }
  }, [propsOf, writeProps]);
  const startTicking = () => {
    ticker.current ??= setInterval(tick, TICK_MS);
  };
  /**
   * The canvas goes away (a phone's tab was changed with another finger):
   * whatever is held lets go, and what would have sprung or cooled back
   * over time is back at once, as nothing is left to do it.
   */
  const letGo = useRef(() => {});
  letGo.current = () => {
    clearInterval(ticker.current ?? undefined);
    if (pressed) onPartAction?.(pressed.part, pressed.action, false);
    const write = (part: string, set: PropValues | void) => set && unsent.current.set(part, { ...unsent.current.get(part), ...set });
    for (const { part, session, held, at } of live.current.values()) {
      if (!projectRef.current.parts.some((p) => p.id === part)) continue;
      let t = performance.now();
      if (held) write(part, session.release?.({ ...at, t }));
      for (let i = 0; session.tick && i < LET_GO_TICKS; i++) {
        const r = session.tick((t += TICK_MS), false, propsOf(part));
        write(part, r.set);
        if (r.done) break;
      }
    }
    live.current.clear();
    flushProps();
  };
  useEffect(() => () => letGo.current(), []);

  /** The pointer of `e` in the part's own coordinates. */
  const pointerIn = (e: { clientX: number; clientY: number }, partId: string): ControlPointer => {
    const part = projectRef.current.parts.find((p) => p.id === partId);
    const c = toCanvas(e);
    return { x: c.x - (part?.x ?? 0) * PITCH, y: c.y - (part?.y ?? 0) * PITCH, clientX: e.clientX, clientY: e.clientY, t: performance.now() };
  };

  /** The press on a control ended (released, or turned into a move). */
  const releaseControl = (key: string, e: { clientX: number; clientY: number }) => {
    const l = live.current.get(key);
    if (!l?.held) return;
    l.held = false;
    const r = l.session.release?.(pointerIn(e, l.part));
    if (r) writeProps(l.part, r);
    flushProps();
    if (!l.session.tick) live.current.delete(key);
    setHeld(null);
  };

  // Release a pressed board button wherever the pointer goes up.
  useEffect(() => {
    if (!pressed) return;
    const up = (e: PointerEvent) => {
      if (e.pointerId !== pressed.pointer) return;
      onPartAction?.(pressed.part, pressed.action, false);
      setPressed(null);
    };
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [pressed, onPartAction]);

  // ------------------------------------------------------------- zoom

  /** Zoom by `factor` keeping the canvas point under (clientX, clientY) — or the centre — fixed. */
  const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const el = svgRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const cx = (clientX ?? r.left + r.width / 2) - r.left;
    const cy = (clientY ?? r.top + r.height / 2) - r.top;
    viewMoved.current = true;
    setView((v) => {
      const scale = clampScale(v.scale * factor);
      const px = cx / v.scale + v.x;
      const py = cy / v.scale + v.y;
      return { scale, x: px - cx / scale, y: py - cy / scale };
    });
  }, [clampScale]);

  /** Zoom and pan so every part is visible. */
  const fit = () => {
    const el = svgRef.current;
    if (!el || project.parts.length === 0 || !el.clientWidth) return;
    viewMoved.current = false;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of project.parts) {
      const def = PART_BY_KIND[p.kind];
      if (!def) continue;
      x0 = Math.min(x0, p.x - 1);
      y0 = Math.min(y0, p.y - 2);
      x1 = Math.max(x1, p.x + def.w + 1);
      y1 = Math.max(y1, p.y + def.h + 1);
      // What the part draws outside its box too (a lamp, an obstacle).
      const g = el.querySelector(`[data-id="${CSS.escape(p.id)}"] > g`);
      if (g instanceof SVGGraphicsElement) {
        const b = g.getBBox();
        if (b.width > 0) {
          x0 = Math.min(x0, p.x + b.x / PITCH - 1);
          y0 = Math.min(y0, p.y + b.y / PITCH - 1);
          x1 = Math.max(x1, p.x + (b.x + b.width) / PITCH + 1);
          y1 = Math.max(y1, p.y + (b.y + b.height) / PITCH + 1);
        }
      }
    }
    for (const w of project.wires) {
      for (const q of w.points ?? []) {
        x0 = Math.min(x0, q.x - 1);
        y0 = Math.min(y0, q.y - 1);
        x1 = Math.max(x1, q.x + 1);
        y1 = Math.max(y1, q.y + 1);
      }
    }
    if (box) ({ x0, y0, x1, y1 } = box);
    const [w, h] = [(x1 - x0) * PITCH, (y1 - y0) * PITCH];
    // Below the row of view and zoom buttons.
    const top = operate ? 0 : Math.min(44, el.clientHeight / 4);
    const room = el.clientHeight - top;
    const scale = clampScale(Math.min(el.clientWidth / w, room / h));
    setView({
      scale,
      x: x0 * PITCH - (el.clientWidth / scale - w) / 2,
      y: y0 * PITCH - (room / scale - h) / 2 - top / scale,
    });
  };
  const fitRef = useRef(fit);
  fitRef.current = fit;
  useEffect(() => {
    if (fitKey) fitRef.current();
  }, [fitKey]);

  // (Only when the view moves: the caller's callback is new on every
  // render, and reading the size right after a commit forces a layout —
  // once per simulator frame, M31.)
  const onViewCenterRef = useRef(onViewCenter);
  onViewCenterRef.current = onViewCenter;
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const report = () =>
      onViewCenterRef.current?.({
        x: (view.x + el.clientWidth / view.scale / 2) / PITCH,
        y: (view.y + el.clientHeight / view.scale / 2) / PITCH,
      });
    report();
    // … and when the canvas changes size (shown again, window resized).
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view]);

  // Pan just enough to show a part that is (partly) outside the view.
  const revealRef = useRef<(id: string) => void>(() => {});
  revealRef.current = (id: string) => {
    const el = svgRef.current;
    const part = project.parts.find((p) => p.id === id);
    const def = part && PART_BY_KIND[part.kind];
    if (!el || !part || !def) return;
    const m = 2 * PITCH; // margin
    const [x0, y0] = [part.x * PITCH - m, (part.y - 1) * PITCH - m];
    const [x1, y1] = [(part.x + def.w) * PITCH + m, (part.y + def.h) * PITCH + m];
    const [vw, vh] = [el.clientWidth / view.scale, el.clientHeight / view.scale];
    let { x, y } = view;
    if (x0 < x) x = x0;
    else if (x1 > x + vw) x = x1 - vw;
    if (y0 < y) y = y0;
    else if (y1 > y + vh) y = y1 - vh;
    if (x !== view.x || y !== view.y) setView({ ...view, x, y });
  };
  useEffect(() => {
    if (reveal) revealRef.current(reveal.id);
  }, [reveal]);

  // Editing by finger: the aimed pin stays in view, large enough to be told from its neighbours.
  const aimed = aim?.at ? pinKey(aim.at) : null;
  useEffect(() => {
    const el = svgRef.current;
    const at = aim?.at && absPin(aim.at);
    if (!el || !at) return;
    viewMoved.current = true;
    setView((v) => {
      const scale = v.scale * PITCH < TAP_PITCH ? TAP_SCALE : v.scale;
      const [w, h] = [el.clientWidth, el.clientHeight];
      const [px, py] = [(at.x - v.x) * scale, (at.y - v.y) * scale];
      if (scale === v.scale && px > AIM_ROOM && px < w - AIM_ROOM && py > AIM_ROOM && py < h - AIM_ROOM) return v;
      return { scale, x: at.x - w / scale / 2, y: at.y - h / scale / 2 };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aimed]);

  // Wheel / trackpad pinch: smooth zoom around the pointer. A native listener
  // so the page itself does not scroll or zoom.
  useEffect(() => {
    const el = svgRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (still) return;
      e.preventDefault();
      // Over a control that turns with the wheel (a knob): turn it.
      const el = e.target instanceof Element ? e.target.closest("[data-drag]") : null;
      const partId = el?.closest("[data-id]")?.getAttribute("data-id");
      const kind = partId && projectRef.current.parts.find((p) => p.id === partId)?.kind;
      const control = kind && PART_BY_KIND[kind]?.controls?.[el!.getAttribute("data-drag")!];
      if (control && control.wheel && partId && onPropChangeRef.current) {
        const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const r = control.wheel(dy, propsOf(partId));
        if (r) writeProps(partId, r);
        return;
      }
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      // Pinch gestures arrive as ctrl+wheel with small deltas.
      zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomBy, propsOf, writeProps, still]);

  // --------------------------------------------------------- geometry

  const partById = new Map(project.parts.map((p) => [p.id, p]));
  const highlighted = hover ? netOf(hover.pin) : new Set<string>();

  // Screen → canvas units.
  const toCanvas = (e: { clientX: number; clientY: number }) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left) / view.scale + view.x, y: (e.clientY - r.top) / view.scale + view.y };
  };

  const absPin = (ref: PinRef) => {
    const part = partById.get(ref.part);
    const pos = part && pinPosition(part, ref.pin);
    return pos && { x: pos.x * PITCH, y: pos.y * PITCH };
  };

  /** The pin nearest to `p` (canvas units) within the snap distance. */
  const nearestPin = (p: Point, within = SNAP): PinRef | null => {
    let best: PinRef | null = null;
    let bestD = within;
    for (const part of project.parts) {
      for (const pin of PART_BY_KIND[part.kind]?.pins ?? []) {
        const d = Math.hypot((part.x + pin.x) * PITCH - p.x, (part.y + pin.y) * PITCH - p.y);
        if (d < bestD) {
          bestD = d;
          best = { part: part.id, pin: pin.id };
        }
      }
    }
    return best;
  };

  /** What a finger's tap means; far out, it first zooms in there. */
  const tapAt = (e: { clientX: number; clientY: number }) => {
    const p = toCanvas(e);
    let scale = view.scale;
    if (scale * PITCH < TAP_PITCH) {
      scale = TAP_SCALE;
      const r = svgRef.current!.getBoundingClientRect();
      viewMoved.current = true;
      setView({ scale, x: p.x - r.width / scale / 2, y: p.y - r.height / scale / 2 });
    }
    let wire: string | null = null;
    let wireD = TAP_WIRE / view.scale;
    for (const path of svgRef.current!.querySelectorAll<SVGPathElement>("path[data-wire]")) {
      const len = path.getTotalLength();
      for (let at = 0; at <= len; at += 4) {
        const q = path.getPointAtLength(at);
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < wireD) [wire, wireD] = [path.getAttribute("data-wire"), d];
      }
    }
    // The smallest part there: a resistor before the breadboard under it.
    const m = 6 / view.scale;
    const size = (q: PartInstance) => PART_BY_KIND[q.kind].w * PART_BY_KIND[q.kind].h;
    const [part] = project.parts
      .filter((q) => {
        const def = PART_BY_KIND[q.kind];
        return def && p.x >= q.x * PITCH - m && p.x <= (q.x + def.w) * PITCH + m && p.y >= q.y * PITCH - m && p.y <= (q.y + def.h) * PITCH + m;
      })
      .sort((a, b) => Number(isBase(a.kind)) - Number(isBase(b.kind)) || size(a) - size(b));
    onTap?.({ pin: nearestPin(p, TAP_PIN / scale), wire, part: part?.id ?? null });
  };

  // ------------------------------------------------------------ wiring

  // Cancel a wire in progress whose starting part was deleted (#2).
  useEffect(() => {
    if (pending && !project.parts.some((p) => p.id === pending.start.part)) setPending(null);
  }, [project.parts, pending]);
  /** The wire in progress, if its start still exists. Handlers use this
   * rather than `pending`: a click can arrive before the effect above has
   * cleared a wire whose part was just deleted, and must start a new wire
   * instead of finishing that one. */
  const livePending = pending && project.parts.some((p) => p.id === pending.start.part) ? pending : null;

  const finishWire = (end: PinRef) => {
    if (pending && pinKey(pending.start) !== pinKey(end)) onAddWire(pending.start, end, pending.points);
    setPending(null);
  };

  /** While wiring, a click lands on the nearest pin, or else adds a bend point. */
  const wiringClick = (p: Point) => {
    if (!pending) return;
    const target = nearestPin(p);
    if (target) finishWire(target);
    else setPending({ ...pending, points: [...pending.points, { x: Math.round(p.x / PITCH), y: Math.round(p.y / PITCH) }] });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typingIn(e.target)) return;
      if (e.key === "Escape") setPending(null);
      else if (e.key === "Backspace" && pending?.points.length) {
        // Undo the last bend point (and keep the wire going).
        e.stopImmediatePropagation();
        setPending({ ...pending, points: pending.points.slice(0, -1) });
      } else if (e.key === "+" || e.key === "=") zoomBy(1.25);
      else if (e.key === "-" || e.key === "_") zoomBy(1 / 1.25);
    };
    // Capture phase: runs before the app's Delete/Backspace handler.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [pending, zoomBy]);

  /** Route all pointer events to the canvas until the button is released,
   * even outside it, so a drag always ends (#3). */
  const startDrag = (e: RPointerEvent, d: Drag) => {
    dragPointer.current = e.pointerId;
    try {
      svgRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // Not a live pointer (a synthetic event): the drag still ends on its pointerup.
    }
    setDrag(d);
  };
  /** The drag is over without a release we saw: let go of a control too. */
  const dropDrag = (e: { clientX: number; clientY: number }) => {
    if (drag?.kind === "control") releaseControl(drag.key, e);
    dragPointer.current = null;
    setDrag(null);
  };
  /** Two fingers now: they zoom, and what the first one held lets go. */
  const startPinch = () => {
    const [first] = fingers.current.values();
    if (drag) dropDrag({ clientX: first.x, clientY: first.y });
    if (pressed) {
      onPartAction?.(pressed.part, pressed.action, false);
      setPressed(null);
    }
    pinch.current = pinchNow();
  };
  const pinchNow = () => {
    const [a, b] = [...fingers.current.values()];
    return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const movePinch = () => {
    const was = pinch.current!;
    const now = pinchNow();
    pinch.current = now;
    const r = svgRef.current!.getBoundingClientRect();
    viewMoved.current = true;
    // What was between the fingers stays between them.
    setView((v) => {
      const scale = clampScale((v.scale * now.d) / was.d);
      return {
        scale,
        x: v.x + (was.x - r.left) / v.scale - (now.x - r.left) / scale,
        y: v.y + (was.y - r.top) / v.scale - (now.y - r.top) / scale,
      };
    });
  };
  /** Another finger while one drag is on: the drag belongs to the first. */
  const otherPointer = (e: RPointerEvent) => dragPointer.current !== null && e.pointerId !== dragPointer.current;
  const endDrag = (e: RPointerEvent) => {
    const tap = nearTap.current;
    if (tap?.pointer === e.pointerId) {
      nearTap.current = null;
      if (e.type === "pointerup" && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) <= HOLD_SLOP * 2) {
        onPartAction?.(tap.part, tap.action, true);
        setTimeout(() => onPartAction?.(tap.part, tap.action, false), TAP_MS);
      }
      return;
    }
    fingers.current.delete(e.pointerId);
    if (pinch.current) {
      // The finger left over does nothing until it is lifted too.
      if (fingers.current.size < 2) pinch.current = null;
      return;
    }
    if (otherPointer(e)) return;
    dragPointer.current = null;
    if (drag?.kind === "control") releaseControl(drag.key, e);
    if (svgRef.current?.hasPointerCapture(e.pointerId)) svgRef.current.releasePointerCapture(e.pointerId);
    if (drag?.kind === "end") {
      // Re-plug the wire end into the pin it was dropped on (or near).
      const w = project.wires.find((x) => x.id === drag.wire);
      const target = nearestPin(toCanvas(e));
      const other = w && (drag.end === "a" ? w.b : w.a);
      if (w && target && other && pinKey(target) !== pinKey(other)) onMoveWireEnd?.(w.id, drag.end, target);
    }
    if (drag?.kind === "pan" && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) <= HOLD_SLOP * 2) {
      if (onTap) {
        if (e.type === "pointerup") tapAt(e);
      } else if (drag.tap) onSelect(drag.tap);
    }
    if (drag?.kind === "part" && drag.tap && e.type === "pointerup") tapAt(e);
    if (drag?.kind === "wire" && drag.moved && pending) {
      // Drag-to-wire: released over (or near) a pin.
      const target = nearestPin(toCanvas(e));
      if (target && pinKey(target) !== pinKey(pending.start)) finishWire(target);
    }
    setDrag(null);
  };

  const onPointerMove = (e: RPointerEvent) => {
    if (fingers.current.has(e.pointerId)) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current) return movePinch();
    if (otherPointer(e)) return;
    if (drag && e.buttons === 0) {
      // The release happened somewhere we could not see it.
      dropDrag(e);
      return;
    }
    const p = toCanvas(e);
    setMouse(p);
    if (drag?.kind === "part") {
      if (drag.tap) {
        if (Math.hypot(e.clientX - drag.tap.x, e.clientY - drag.tap.y) <= HOLD_SLOP * 2) return;
        setDrag({ ...drag, tap: undefined });
      }
      onMovePart(drag.id, Math.round(p.x / PITCH - drag.dx), Math.round(p.y / PITCH - drag.dy));
    } else if (drag?.kind === "pan") {
      viewMoved.current = true;
      setView((v) => ({ ...v, x: drag.vx - (e.clientX - drag.sx) / v.scale, y: drag.vy - (e.clientY - drag.sy) / v.scale }));
    } else if (drag?.kind === "wire" && !drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > DRAG_START) {
      setDrag({ ...drag, moved: true });
    } else if (drag?.kind === "control") {
      if (drag.holdOnly && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > HOLD_SLOP) {
        // Pressed to touch, but dragged: it is a move after all.
        releaseControl(drag.key, e);
        if (still) {
          dragPointer.current = null;
          setDrag(null);
          return;
        }
        if (operate) {
          setDrag({ kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
          return;
        }
        setDrag({ kind: "part", id: drag.part, dx: drag.dx, dy: drag.dy });
        return;
      }
      const l = live.current.get(drag.key);
      if (l) l.at = pointerIn(e, drag.part);
      const r = l?.session.move?.(l.at);
      if (r) writeProps(drag.part, r);
    } else if (drag?.kind === "point" && onUpdateWire) {
      const w = project.wires.find((x) => x.id === drag.wire);
      if (w?.points) {
        const points = w.points.map((q, i) =>
          i === drag.index ? { x: Math.round(p.x / PITCH), y: Math.round(p.y / PITCH) } : q,
        );
        onUpdateWire(w.id, points);
      }
    }
  };

  const base = project.parts.filter((p) => isBase(p.kind));
  const placed = project.parts.filter((p) => !isBase(p.kind));
  const pendingStart = pending ? absPin(pending.start) : undefined;
  const snapTarget = pending || drag?.kind === "end" ? nearestPin(mouse) : null;
  const snapKey = snapTarget && pinKey(snapTarget);
  const previewEnd = (snapTarget && absPin(snapTarget)) ?? mouse;
  const selectedWire = project.wires.find((w) => w.id === selected);
  const aimEnds = aim?.from && aim.at ? [absPin(aim.from), absPin(aim.at)] : [];
  const aimLine = aimEnds[0] && aimEnds[1] ? [aimEnds[0], aimEnds[1]] : null;

  // The handlers the memoized bodies and pins call, always the latest.
  /** The control just operated: its hint stays away until the pointer has left it. */
  const hintUsed = useRef<Element | null>(null);
  const handlers = useRef<PartHandlers>(null as unknown as PartHandlers);
  /** A touch just beside a key: pressed when the finger lifts there (it may be scrolling the panel instead). */
  const nearTap = useRef<{ pointer: number; x: number; y: number; part: string; action: string } | null>(null);
  /** The control or key nearest to a touch that missed them all. */
  const nearestControl = (e: { clientX: number; clientY: number }): Element | null => {
    let best: Element | null = null;
    let bestD = FINGER;
    for (const el of svgRef.current!.querySelectorAll("[data-drag], [data-action]")) {
      const r = el.getBoundingClientRect();
      const d = Math.hypot(Math.max(r.left - e.clientX, 0, e.clientX - r.right), Math.max(r.top - e.clientY, 0, e.clientY - r.bottom));
      if (d < bestD) [best, bestD] = [el, d];
    }
    return best;
  };
  // An enlarged part's panel scrolls, except from a control: a drag on one
  // must not be taken over half way. (`touch-action` on the drawing's inner
  // elements does not stop the browser from that.)
  const nearestRef = useRef(nearestControl);
  nearestRef.current = nearestControl;
  useEffect(() => {
    const el = svgRef.current;
    if (!el || !still) return;
    const onTouch = (e: TouchEvent) => {
      const at = e.changedTouches[0];
      const onIt = e.target instanceof Element && e.target.closest("[data-drag], [data-action]");
      if (onIt || nearestRef.current(at)?.matches("[data-drag]")) e.preventDefault();
    };
    el.addEventListener("touchstart", onTouch, { passive: false });
    return () => el.removeEventListener("touchstart", onTouch);
  }, [still]);
  handlers.current = {
    bodyOver: (e, def) => {
      const el = (e.target as Element).closest("[data-drag]");
      const hint = el && def.controls?.[el.getAttribute("data-drag")!]?.hint;
      if (el !== hintUsed.current) hintUsed.current = null;
      const r = svgRef.current!.getBoundingClientRect();
      setControlHint(hint && !hintUsed.current ? { text: hint, x: e.clientX - r.left, y: e.clientY - r.top } : null);
    },
    bodyLeave: () => {
      hintUsed.current = null;
      setControlHint(null);
    },
    bodyDown: (e, part, def) => {
      e.stopPropagation();
      if (pending) {
        wiringClick(toCanvas(e));
        return;
      }
      const p = toCanvas(e);
      if (onTap) {
        startDrag(
          e,
          // (A finger on a breadboard means to look around: the arrows move it.)
          part.id === selected && !isBase(part.kind)
            ? { kind: "part", id: part.id, dx: p.x / PITCH - part.x, dy: p.y / PITCH - part.y, tap: { x: e.clientX, y: e.clientY } }
            : { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y },
        );
        return;
      }
      const hit = e.target as Element;
      const target = still && !hit.closest("[data-drag], [data-action]") ? (nearestControl(e) ?? hit) : hit;
      const name = target.closest("[data-drag]")?.getAttribute("data-drag");
      const control = name ? def.controls?.[name] : undefined;
      if (name && control && onPropChange) {
        // Operate the part (knob, lamp, touch…); the rest of its body moves it.
        onSelect(part.id);
        hintUsed.current = target.closest("[data-drag]");
        setControlHint(null);
        const key = `${part.id}|${name}`;
        // Still cooling from the last touch: carry on from there.
        const before = live.current.get(key);
        const at = pointerIn(e, part.id);
        const session = control.start(at, propsOf(part.id), before?.session.carry);
        live.current.set(key, { part: part.id, control: name, session, held: true, at });
        if (session.set) writeProps(part.id, session.set);
        if (session.tick) startTicking();
        setHeld({ part: part.id, control: name });
        startDrag(e, {
          kind: "control",
          key,
          part: part.id,
          sx: e.clientX,
          sy: e.clientY,
          holdOnly: !!control.holdOnly,
          dx: p.x / PITCH - part.x,
          dy: p.y / PITCH - part.y,
        });
        return;
      }
      const action = target.closest("[data-action]")?.getAttribute("data-action");
      if (action && onPartAction) {
        if (target !== hit && e.pointerType === "touch") {
          nearTap.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, part: part.id, action };
          return;
        }
        setPressed({ part: part.id, action, pointer: e.pointerId });
        onPartAction(part.id, action, true);
        return;
      }
      if (still) return;
      if (operate) {
        startDrag(e, { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, tap: part.id });
        return;
      }
      onSelect(part.id);
      startDrag(e, { kind: "part", id: part.id, dx: p.x / PITCH - part.x, dy: p.y / PITCH - part.y });
    },
    pinDown: (e, ref) => {
      e.stopPropagation();
      if (livePending) {
        finishWire(ref);
        return;
      }
      // Start a wire: click-and-click, or drag to the other pin.
      setPending({ start: ref, points: [] });
      setMouse(toCanvas(e));
      startDrag(e, { kind: "wire", sx: e.clientX, sy: e.clientY, moved: false });
    },
    pinEnter: (pin, label) => setHover({ pin, label }),
    pinLeave: () => setHover(null),
  };

  // Performance mode: parts out of view keep their last look (M31).
  const vw = (svgRef.current?.clientWidth ?? 1200) / view.scale;
  const vh = (svgRef.current?.clientHeight ?? 800) / view.scale;
  const outOfView = (part: PartInstance, def: PartDef) => {
    const m = 7 * PITCH; // what a part draws beyond its box (a glow, a lamp)
    const [x0, y0] = [part.x * PITCH - m, part.y * PITCH - m];
    const [x1, y1] = [(part.x + def.w) * PITCH + m, (part.y + def.h) * PITCH + m];
    return x1 < view.x || y1 < view.y || x0 > view.x + vw || y0 > view.y + vh;
  };

  const renderBodies = (parts: typeof project.parts) =>
    parts.map((part) => {
      const def = PART_BY_KIND[part.kind];
      if (!def) return null;
      return (
        <PartBody
          key={part.id}
          part={part}
          selected={selected === part.id}
          extra={overlay[part.id]}
          visual={visuals?.[part.id]}
          action={pressed?.part === part.id ? pressed.action : undefined}
          control={held?.part === part.id ? held.control : undefined}
          frozen={lite && outOfView(part, def)}
          h={handlers}
        />
      );
    });

  // Pins drawn other than plain, by part: `id=class` lines (see PinGroup).
  const special = new Map<string, string[]>();
  const mark = (key: string | null | undefined, cls: string) => {
    if (!key) return;
    const i = key.indexOf(":");
    const [part, pin] = [key.slice(0, i), key.slice(i + 1)];
    const list = special.get(part) ?? [];
    if (list.some((l) => l.startsWith(pin + "="))) return; // the first class wins
    list.push(`${pin}=${cls}`);
    special.set(part, list);
  };
  mark(pending && pinKey(pending.start), "pin pending");
  mark(aim?.from && pinKey(aim.from), "pin from");
  mark(aimed, "pin aimed");
  mark(snapKey, "pin snap");
  for (const k of highlighted) mark(k, "pin hot");
  for (const k of marks ?? []) mark(k, "pin marked");
  const renderPins = (parts: typeof project.parts) =>
    parts.map((part) => (
      <PinGroup key={part.id} part={part} special={(special.get(part.id) ?? []).sort().join("\n")} h={handlers} />
    ));

  return (
    <LightRoomContext.Provider value={room}>
    <div className={`canvas-wrap${pending ? " wiring" : ""}${operate ? " operate" : ""}${still ? " still" : ""}`}>
      <svg
        ref={svgRef}
        className="canvas"
        {...(operate ? { role: "img", "aria-label": said ?? t("회로 그림. 부품의 상태는 ‘조작’ 탭의 ‘부품 상태를 글로 보기’에 있습니다.") } : {})}
        viewBox={`${view.x} ${view.y} ${(svgRef.current?.clientWidth ?? 1200) / view.scale} ${(svgRef.current?.clientHeight ?? 800) / view.scale}`}
        onPointerDown={(e) => {
          if (e.target !== svgRef.current) return;
          if (livePending) {
            wiringClick(toCanvas(e));
            return;
          }
          if (still) {
            const [part] = project.parts;
            if (part) handlers.current.bodyDown(e, part, PART_BY_KIND[part.kind]);
            return;
          }
          onSelect(null);
          startDrag(e, { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y });
        }}
        onPointerDownCapture={(e) => {
          // One gesture at a time: a second finger cannot start another
          // drag (it would take over the first one's release).
          if (operate && !still) {
            // (A finger lifted where we could not see it: the first of a new touch clears it.)
            if (e.isPrimary) fingers.current.clear();
            fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            if (fingers.current.size > 1) {
              e.stopPropagation();
              if (fingers.current.size === 2) startPinch();
            }
            return;
          }
          if (otherPointer(e)) e.stopPropagation();
        }}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={(e) => dropDrag(e)}
        onContextMenu={(e) => {
          // Right click while wiring: cancel.
          if (pending) {
            e.preventDefault();
            setPending(null);
          }
        }}
      >
        <defs>
          <pattern id="grid" width={PITCH} height={PITCH} patternUnits="userSpaceOnUse">
            <circle cx={0} cy={0} r={0.6} className="grid-dot" />
          </pattern>
        </defs>
        <rect x={view.x - 5000} y={view.y - 5000} width={20000} height={20000} fill="url(#grid)" pointerEvents="none" />

        {renderBodies(base)}
        {renderPins(base)}
        {renderBodies(placed)}

        {project.wires.map((w) => {
          let a = absPin(w.a);
          let b = absPin(w.b);
          if (!a || !b) return null;
          // An end being dragged follows the pointer (snapping to pins).
          if (drag?.kind === "end" && drag.wire === w.id) {
            const p = (snapTarget && absPin(snapTarget)) ?? mouse;
            if (drag.end === "a") a = p;
            else b = p;
          }
          const pts = (w.points ?? []).map((q) => ({ x: q.x * PITCH, y: q.y * PITCH }));
          const onDown = (e: RPointerEvent) => {
            e.stopPropagation();
            if (pending) {
              wiringClick(toCanvas(e));
              return;
            }
            onSelect(w.id);
          };
          const d = wirePath(a, b, pts);
          return (
            <g key={w.id}>
              {/* Wide invisible stroke: easy to click a thin wire. */}
              <path d={d} className="wire-hit" onPointerDown={onDown} />
              <path
                data-wire={w.id}
                d={d}
                stroke={w.color}
                className={selected === w.id ? "wire selected" : "wire"}
                onPointerDown={onDown}
              />
            </g>
          );
        })}
        {/* Bend points of the selected wire: drag to move, double-click to remove. */}
        {selectedWire?.points?.map((q, i) => (
          <circle
            key={i}
            cx={q.x * PITCH}
            cy={q.y * PITCH}
            r={3.5}
            className="wire-handle"
            onPointerDown={(e) => {
              e.stopPropagation();
              startDrag(e, { kind: "point", wire: selectedWire.id, index: i });
            }}
            onDoubleClick={() =>
              onUpdateWire?.(
                selectedWire.id,
                selectedWire.points!.filter((_, j) => j !== i),
              )
            }
          />
        ))}
        {pendingStart && (
          <path
            d={`M ${pendingStart.x} ${pendingStart.y} ` +
              [...pending!.points.map((q) => ({ x: q.x * PITCH, y: q.y * PITCH })), previewEnd]
                .map((p) => `L ${p.x} ${p.y}`)
                .join(" ")}
            className="wire-preview"
          />
        )}
        {aimLine && <path d={`M ${aimLine[0].x} ${aimLine[0].y} L ${aimLine[1].x} ${aimLine[1].y}`} className="wire-preview" />}
        {/* Pins of placed parts sit above wires so a wired pin can still be hovered or wired again. */}
        {renderPins(placed)}
        {/* Ends of the selected wire, above the pins: drag one to another pin. */}
        {selectedWire &&
          (["a", "b"] as const).map((end) => {
            const at =
              drag?.kind === "end" && drag.end === end
                ? ((snapTarget && absPin(snapTarget)) ?? mouse)
                : absPin(selectedWire[end]);
            if (!at) return null;
            return (
              <rect
                key={end}
                data-wire-end={end}
                x={at.x - 3.5}
                y={at.y - 3.5}
                width={7}
                height={7}
                rx={1.5}
                className="wire-end"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  setMouse(toCanvas(e));
                  startDrag(e, { kind: "end", wire: selectedWire.id, end });
                }}
              >
                <title>{t("끌어서 다른 핀으로 옮기기")}</title>
              </rect>
            );
          })}
        {dark && <rect x={view.x - 5000} y={view.y - 5000} width={20000} height={20000} className="dark-room" />}
        <g ref={setLightLayer} className={dark ? "lights dark" : "lights"} />
      </svg>
      {hover && !operate && <div className="tooltip">{hover.label}</div>}
      {controlHint && !pending && !held && !operate && (
        <div className="control-hint" data-testid="control-hint" style={{
            left: Math.max(4, Math.min(controlHint.x + 14, (svgRef.current?.clientWidth ?? 1200) - 270)),
            top: controlHint.y + 18 > (svgRef.current?.clientHeight ?? 800) - 60 ? controlHint.y - 60 : controlHint.y + 18,
          }}>
          {controlHint.text}
        </div>
      )}
      {pending && (
        <div className="wiring-hint">
          {t("배선 중: 다른 핀을 클릭(또는 끌어다 놓기) · 빈 곳 클릭 = 꺾는 점 · Backspace = 점 취소 · Esc/우클릭 = 취소")}
        </div>
      )}
      {!operate && <div className="zoom-controls" role="group" aria-label={t("확대/축소")}>
        <button onClick={() => zoomBy(1 / 1.25)} aria-label={t("축소")} title={t("축소 (−, 휠)")}>
          −
        </button>
        <button
          onClick={() => zoomBy(BASE_SCALE / view.scale)}
          title={t("100%로")}
          data-testid="zoom-level"
          className="zoom-level"
        >
          {Math.round((view.scale / BASE_SCALE) * 100)}%
        </button>
        <button onClick={() => zoomBy(1.25)} aria-label={t("확대")} title={t("확대 (+, 휠)")}>
          +
        </button>
        <button onClick={fit} title={t("모든 부품이 보이게 맞춤")}>
          {t("⤢ 맞춤")}
        </button>
      </div>}
    </div>
    </LightRoomContext.Provider>
  );
}
