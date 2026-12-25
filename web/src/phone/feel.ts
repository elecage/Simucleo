// What of a running circuit a hand would feel: relays and locks that move
// over, motors that turn, buzzers. No browser here, so Node can test it.
import type { PlacedPart } from "../editor/model";
import type { VisualState } from "../parts/types";

type Looks = Record<string, Pick<VisualState, "on" | "closed" | "rpm" | "angle" | "robot"> | undefined>;

/** How often it is felt (ms). */
export const BEAT = 200;

const isBuzzer = (kind: string) => kind.startsWith("buzzer");
const FELT = /^(buzzer-|relay$|solenoid-lock$|servo$|dc-motor$|motor-encoder$|fan-5v$|stepper-|bldc|esc-bldc$|robot-car$)/;
export const canBeFelt = (parts: Pick<PlacedPart, "kind">[]) => parts.some((p) => FELT.test(p.kind));

export interface Felt {
  /** Something moved over: one knock. */
  knock: boolean;
  /** 0–1: goes on for as long as it turns or sounds. */
  hum: number;
}

/** From the last beat to this one. */
export function feel(parts: Pick<PlacedPart, "id" | "kind">[], now: Looks, was: Looks | null): Felt {
  const out: Felt = { knock: false, hum: 0 };
  for (const { id, kind } of parts) {
    if (!FELT.test(kind)) continue;
    const [v, old] = [now[id], was?.[id]];
    if (!v) continue;
    if (kind === "relay") out.knock ||= !!old && !!v.closed !== !!old.closed;
    else if (kind === "solenoid-lock") out.knock ||= !!old && (v.on ?? 0) > 0.5 !== (old.on ?? 0) > 0.5;
    else if (isBuzzer(kind)) out.hum = Math.max(out.hum, (v.on ?? 0) > 0.02 ? 0.5 : 0);
    else {
      const rpm = Math.abs(v.rpm ?? 0);
      const drove = !!old?.robot && !!v.robot && Math.hypot(v.robot.x - old.robot.x, v.robot.y - old.robot.y) > 0.1;
      const turned = old?.angle !== undefined && v.angle !== undefined && Math.abs(v.angle - old.angle) > 1;
      if (rpm > 5 || drove || turned) out.hum = Math.max(out.hum, 0.25 + 0.75 * Math.min(1, rpm / 300));
    }
  }
  return out;
}

/** How long the phone shakes in this beat (ms); 0: not at all. */
export const shakeFor = ({ knock, hum }: Felt): number => Math.max(knock ? 40 : 0, hum ? Math.round(15 + 85 * hum) : 0);
