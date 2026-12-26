import { useEffect, useRef, useState, type ReactNode } from "react";

/** A button held for as long as the finger (or the space bar) is down. `bare`: how long (ms) a bare "click" holds it. */
export function HoldButton({ label, kind, blue, bare = 200, onHold }: { label: ReactNode; kind: string; blue?: boolean; bare?: number; onHold: (down: boolean) => void }) {
  const [down, setDown] = useState(false);
  const held = useRef(false);
  const latest = useRef(onHold);
  latest.current = onHold;
  const since = useRef(0);
  const later = useRef<ReturnType<typeof setTimeout>>(undefined);
  const set = (v: boolean) => {
    if (held.current === v) return void (v && clearTimeout(later.current));
    // Down and up at once (a screen reader's double tap): held long enough for a program to see.
    const left = v ? 0 : since.current + 120 - performance.now();
    clearTimeout(later.current);
    if (left > 0) return void (later.current = setTimeout(() => set(false), left));
    held.current = v;
    since.current = performance.now();
    setDown(v);
    latest.current(v);
  };
  // A screen reader or a switch only says "click": a short press.
  const touched = useRef(-Infinity);
  const tap = () => {
    if (performance.now() - touched.current < 1000) return;
    set(true);
    clearTimeout(later.current);
    later.current = setTimeout(() => set(false), bare);
  };
  // Gone while held (another tab): let go.
  useEffect(() => () => {
    clearTimeout(later.current);
    if (held.current) latest.current(false);
    held.current = false;
  }, []);
  return (
    <button
      className={`hold${down ? " down" : ""}${blue ? " blue" : ""}`}
      onClick={tap}
      onPointerDown={(e) => {
        touched.current = Infinity;
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Not a live pointer (a synthetic event).
        }
        set(true);
      }}
      onPointerUp={() => {
        // (No finger is so quick: a screen reader's "click", which follows, says how long.)
        touched.current = performance.now() - since.current < 20 ? -Infinity : performance.now();
        set(false);
      }}
      onPointerCancel={() => {
        touched.current = performance.now();
        set(false);
      }}
      onLostPointerCapture={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key !== " " && e.key !== "Enter") return;
        touched.current = Infinity;
        set(true);
      }}
      onKeyUp={() => {
        touched.current = performance.now();
        set(false);
      }}
      onBlur={() => set(false)}
    >
      <b>{label}</b>
      <span>{kind}</span>
    </button>
  );
}
