// Light given off by parts: LEDs, NeoPixels and lit displays. The canvas
// has a layer above the parts and wires for it, so light falls over its
// surroundings, and stays bright when the room is dark ("불 끄기").
import { createContext, useContext, useId, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { PITCH } from "./types";

export interface LightRoom {
  /** The canvas's layer for light; null draws it in place (previews). */
  layer: SVGGElement | null;
  dark: boolean;
}
export const LightRoomContext = createContext<LightRoom>({ layer: null, dark: false });
/** Where the part stands on the canvas (px). */
export const PartOriginContext = createContext<{ x: number; y: number }>({ x: 0, y: 0 });

function useInLayer() {
  const { layer } = useContext(LightRoomContext);
  const { x, y } = useContext(PartOriginContext);
  return (children: ReactNode) => (layer ? createPortal(<g transform={`translate(${x} ${y})`}>{children}</g>, layer) : <>{children}</>);
}

/** Four long and four short points of light around (0, 0). */
function star(r: number): string {
  const w = 0.045 * r;
  return [0, 45, 90, 135]
    .map((deg) => {
      const a = (deg * Math.PI) / 180;
      const l = deg % 90 === 0 ? r : 0.55 * r;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      return `M ${l * c} ${l * s} L ${-w * s} ${w * c} L ${-l * c} ${-l * s} L ${w * s} ${-w * c} Z`;
    })
    .join(" ");
}

interface LightProps {
  x: number;
  y: number;
  /** Radius of what shines (px); the glow reaches several times as far. */
  r: number;
  color: string;
  /** 0–1. */
  level: number;
  /** Points of light, for a single bright LED. */
  rays?: boolean;
}

/** A shining point: a wide coloured halo, a bloom, points of light and a white-hot core. */
export function Light({ x, y, r, color, level, rays = false }: LightProps) {
  const id = `light${useId().replace(/\W/g, "")}`;
  const { dark } = useContext(LightRoomContext);
  const inLayer = useInLayer();
  if (level <= 0) return null;
  // The eye judges brightness roughly by its square root.
  const l = Math.sqrt(Math.min(1, level));
  const reach = r * (dark ? 9 : 6) * (0.55 + 0.45 * l);
  return inLayer(
    <g className="light" transform={`translate(${x} ${y})`} style={{ color }} pointerEvents="none">
      <radialGradient id={`${id}h`}>
        <stop offset="0" stopColor="currentColor" stopOpacity={0.75} />
        <stop offset="0.18" stopColor="currentColor" stopOpacity={0.42} />
        <stop offset="0.45" stopColor="currentColor" stopOpacity={0.14} />
        <stop offset="1" stopColor="currentColor" stopOpacity={0} />
      </radialGradient>
      <radialGradient id={`${id}c`}>
        <stop offset="0" stopColor="#fff" stopOpacity={1} />
        <stop offset="0.35" stopColor="#fff" stopOpacity={0.75} />
        <stop offset="0.65" stopColor="currentColor" stopOpacity={0.55} />
        <stop offset="1" stopColor="currentColor" stopOpacity={0} />
      </radialGradient>
      <circle r={reach} fill={`url(#${id}h)`} opacity={l} />
      {rays && l > 0.35 && <path className="light-rays" d={star(reach * 0.8)} fill={`url(#${id}h)`} opacity={l} />}
      <circle r={r * (0.8 + 0.6 * l)} fill={`url(#${id}c)`} opacity={0.25 + 0.75 * l} />
    </g>,
  );
}

/** Drawing that shines by itself (a screen): in a dark room it moves above the darkness. */
export function Lit({ on = true, children }: { on?: boolean; children: ReactNode }) {
  const { dark } = useContext(LightRoomContext);
  const inLayer = useInLayer();
  return dark && on ? <>{inLayer(children)}</> : <>{children}</>;
}

/** The soft glow behind lit segments, dots or a screen. */
export function Halo({ x, y, rx, ry, color, level }: { x: number; y: number; rx: number; ry: number; color: string; level: number }) {
  const id = `halo${useId().replace(/\W/g, "")}`;
  return (
    <g style={{ color }} pointerEvents="none">
      <radialGradient id={id}>
        <stop offset="0" stopColor="currentColor" stopOpacity={0.5} />
        <stop offset="0.6" stopColor="currentColor" stopOpacity={0.18} />
        <stop offset="1" stopColor="currentColor" stopOpacity={0} />
      </radialGradient>
      <ellipse cx={x} cy={y} rx={rx} ry={ry} fill={`url(#${id})`} opacity={Math.sqrt(Math.min(1, level))} />
    </g>
  );
}

/** Saturated colour of mixed light: as bright as its strongest channel allows. */
export function lightColor(r: number, g: number, b: number): string {
  const max = Math.max(r, g, b, 1e-6);
  const c = (v: number) => Math.round((255 * v) / max);
  return `rgb(${c(r)}, ${c(g)}, ${c(b)})`;
}

export const LED_R = 0.75 * PITCH;
