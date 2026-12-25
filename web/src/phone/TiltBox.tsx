// "Tilt the phone": the motion sensor moves with the phone in the hand.
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { AT_REST, TiltFollower } from "./tilt";

type Asks = { requestPermission?: () => Promise<string> };

export const NO_TILT = t("이 기기에서 기울기를 읽지 못했습니다.");
/** No value by then (ms): the device has no such sensor, or keeps it to itself. */
const SILENT = 1500;

/** iPhones and newer browsers ask, and only from a tap; the others just report. */
async function allowed(): Promise<boolean> {
  const kinds = [globalThis.DeviceOrientationEvent, globalThis.DeviceMotionEvent] as unknown as (Asks | undefined)[];
  try {
    // Both in the tap: the second would not be asked after a wait.
    const said = await Promise.all(kinds.map((k) => k?.requestPermission?.() ?? "granted"));
    return said[0] === "granted";
  } catch {
    return false;
  }
}

export interface Tilting {
  /** The part that follows the phone now. */
  on: string | null;
  note: string;
  start: (part: string) => Promise<void>;
  stop: () => void;
  setLevel: () => void;
}

/** Goes on whatever is on the screen: the console, the display enlarged. */
export function useTilt(onMove: (part: string, props: Record<string, number>) => void): Tilting {
  const [on, setOn] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const follower = useRef<TiltFollower | null>(null);
  const move = useRef(onMove);
  move.current = onMove;

  useEffect(() => {
    if (!on) return;
    const f = (follower.current = new TiltFollower());
    let heard = false;
    const turned = () => screen.orientation?.angle ?? 0;
    const orientation = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null) return;
      heard = true;
      const set = f.held(e, turned(), performance.now());
      if (set) move.current(on, set);
    };
    const motion = (e: DeviceMotionEvent) => {
      const a = e.acceleration;
      if (a) f.shaken(a.x, a.y, a.z, turned());
    };
    const rest = () => heard && move.current(on, { ...AT_REST });
    // In the background no value comes: it would go on turning.
    const hidden = () => document.hidden && rest();
    window.addEventListener("deviceorientation", orientation);
    window.addEventListener("devicemotion", motion);
    document.addEventListener("visibilitychange", hidden);
    const timer = setTimeout(() => {
      if (heard) return;
      setNote(`${NO_TILT} ${t("아래 그림을 끌어서 기울이세요.")}`);
      setOn(null);
    }, SILENT);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("deviceorientation", orientation);
      window.removeEventListener("devicemotion", motion);
      document.removeEventListener("visibilitychange", hidden);
      rest();
    };
  }, [on]);

  const start = async (part: string) => {
    setNote("");
    if (await allowed()) setOn(part);
    else setNote(t("기울기 센서를 쓰려면 허용해야 합니다. 페이지를 새로 고친 뒤 다시 눌러 ‘허용’을 고르세요. 묻는 창이 나오지 않으면 브라우저의 사이트 설정에서 동작 센서를 허용하세요."));
  };

  return { on, note, start, stop: () => setOn(null), setLevel: () => follower.current?.setLevel() };
}

export function TiltBox({ part, tilt, off, plain }: { part: string; tilt: Tilting; off: boolean; plain?: boolean }) {
  const on = tilt.on === part;
  return (
    <div className="tilt" data-testid="tilt">
      <div className="tilt-row">
        <button className={on ? "on" : ""} aria-pressed={on} disabled={off} onClick={() => (on ? tilt.stop() : void tilt.start(part))}>
          {on ? t("■ 폰 기울이기 멈추기") : t("📱 폰을 기울여 움직이기")}
        </button>
        {on && !plain && <button onClick={() => tilt.setLevel()}>{t("지금 자세를 수평으로")}</button>}
      </div>
      {on && !plain && <p>{t("폰을 기울이거나 흔들어 보세요. 화면이 따라 돌면 폰의 자동 회전을 끄세요.")}</p>}
      {tilt.note && !plain && <p role="status">{tilt.note}</p>}
    </div>
  );
}
