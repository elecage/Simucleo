// The phone's "back" closes what is open on top (a menu, a question, the
// configuration tool) before it leaves the circuit.
import { useLayoutEffect, useRef } from "react";

const open: { current: () => void }[] = [];
/** The current history entry is the one put there for "back" to take away. */
let guarded = typeof history !== "undefined" && !!(history.state as { layer?: boolean } | null)?.layer; // (reloaded there)

/** The address it was put there at. */
let at = typeof location !== "undefined" ? location.href : "";

function guard() {
  if (guarded) return;
  guarded = true;
  at = location.href;
  history.pushState({ layer: true }, "", location.href);
}

function onPop(e: PopStateEvent) {
  const was = guarded;
  guarded = !!(e.state as { layer?: boolean } | null)?.layer;
  if (!was || guarded) return;
  const top = open[open.length - 1];
  // Nothing is open any more (it was closed on the page): this "back" is for the page itself.
  // (A link opened in this tab says "popstate" too, at another address: that is no "back".)
  if (!top) return location.href === at ? history.back() : undefined;
  top.current();
  // It may have asked something instead of closing, or another one is under it.
  setTimeout(() => open.length && guard(), 30);
}

if (typeof window !== "undefined") window.addEventListener("popstate", onPop);

/** Before the page's own entry is given another address: the one for "back", on top of it, goes. */
export async function unguard(): Promise<void> {
  if (!guarded) return;
  guarded = false;
  const gone = new Promise((done) => window.addEventListener("popstate", done, { once: true }));
  history.back();
  await gone;
}

/** While this is shown, "back" calls `to`. */
export function Back({ to }: { to: () => void }) {
  const latest = useRef(to);
  latest.current = to;
  useLayoutEffect(() => {
    open.push(latest);
    guard();
    return () => void open.splice(open.indexOf(latest), 1);
  }, []);
  return null;
}
