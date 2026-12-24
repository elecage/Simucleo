// Between the simulator and the drawn parts: what each part shows, and what
// pressing one does. Shared by the desktop screen and the phone screen.
import type { VisualState } from "../parts/types";
import type { SimFrame } from "./protocol";
import type { Runner } from "./useRunner";

/** What each part shows, by part id. The board's LD2 (`LD2`) goes to `boardId`. */
export function partVisuals(frame: SimFrame | null, boardId: string | undefined): Record<string, VisualState> {
  const out: Record<string, VisualState> = {};
  for (const v of frame?.parts ?? []) {
    const state: VisualState = {
      brightness: v.brightness?.[0],
      channels: v.brightness,
      overcurrent: v.overcurrent,
      on: v.on,
      freq: v.freq,
      angle: v.angle,
      rpm: v.rpm,
      unpowered: v.unpowered,
      screen: v.screen,
      text: v.text,
      leds: v.leds,
      lcd: v.lcd,
      matrix: v.matrix,
      closed: v.closed,
      register: v.register,
      digits: v.digits,
      motor: v.motor,
      value: v.value,
      robot: v.robot,
      tft: v.tft && { ...v.tft, id: v.id },
    };
    if (v.id === "LD2") {
      if (boardId) out[boardId] = { ...out[boardId], brightness: state.brightness, overcurrent: state.overcurrent };
    } else if (v.id !== "B1") {
      out[v.id] = state;
    }
  }
  return out;
}

/** Carries out a pressed `data-action` of a part's drawing. */
export function partAction({ press, reset, rotate }: Pick<Runner, "press" | "reset" | "rotate">) {
  return (part: string, action: string, down: boolean) => {
    if (action === "b1") press("B1", down);
    else if (action === "reset") {
      if (down) reset();
    } else if (action === "press") press(part, down);
    else if (action.startsWith("key:")) press(`${part}:${action.slice(4)}`, down);
    else if ((action === "cw" || action === "ccw") && down) rotate(part, action === "cw" ? 1 : -1);
  };
}
