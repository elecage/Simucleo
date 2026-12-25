// Which screen a device gets: the full editor, or the phone screen
// (examples to run and operate). `?view=phone` / `?view=pc` choose, and are
// remembered; else a touch device with a phone's screen gets the phone's.
export type View = "phone" | "pc";
export const VIEW_KEY = "simucleo.view";
/** The shorter side (CSS px) of the largest phones is about 480, of small tablets 600 or more. */
const PHONE_SIDE = 560;

export function pickView(search: string, stored: string | null, device: { coarse: boolean; width: number; height: number }): View {
  const asked = new URLSearchParams(search).get("view") ?? stored;
  if (asked === "phone" || asked === "pc") return asked;
  return device.coarse && Math.min(device.width, device.height) < PHONE_SIDE ? "phone" : "pc";
}

/** This device's screen; what the address asks for is remembered. */
export function currentView(): View {
  let stored: string | null = null;
  try {
    const asked = new URLSearchParams(location.search).get("view");
    if (asked === "phone" || asked === "pc") localStorage.setItem(VIEW_KEY, asked);
    stored = localStorage.getItem(VIEW_KEY);
  } catch {
    // No storage: the address and the device decide.
  }
  return pickView(location.search, stored, {
    coarse: window.matchMedia("(pointer: coarse)").matches,
    width: window.screen.width,
    height: window.screen.height,
  });
}

/** Open the other screen (keeps the language in the address); `same`: with what the address opens. */
export function switchView(view: View, same = false) {
  const url = new URL(location.href);
  url.searchParams.set("view", view);
  if (!same) url.hash = "";
  location.assign(url);
}
