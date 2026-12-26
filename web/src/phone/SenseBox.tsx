// "Listen with the phone", "see with the phone": the sound sensor hears the
// phone's microphone, the light sensors see through its camera. Only a level
// is taken from either; nothing is kept or sent.
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { Brightness, EVERY_LIGHT, EVERY_SOUND, Loudness, loudest, lumaOf, QUIET } from "./sense";

export type Source = "mic" | "camera";
export const SOURCE_OF: Record<string, Source | undefined> = { "sound-sensor": "mic", ldr: "camera", bh1750: "camera" };

export interface Sensing {
  source: Source;
  /** The part that follows it now. */
  on: string | null;
  /** The person is being asked, or the device is starting. */
  waiting: boolean;
  note: string;
  start: (part: string) => Promise<void>;
  stop: () => void;
}

const WANTED: Record<Source, MediaStreamConstraints> = {
  // As it is heard: what makes speech clear takes a clap away.
  mic: { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
  camera: { video: { facingMode: "user", width: { ideal: 160 }, height: { ideal: 120 }, frameRate: { ideal: 15 } } },
};

/** Calls `tell` with each new level; what comes back ends it. */
async function listen(stream: MediaStream, audio: AudioContext, tell: (db: number) => void): Promise<() => void> {
  await audio.resume();
  const ears = audio.createAnalyser();
  ears.fftSize = 4096;
  audio.createMediaStreamSource(stream).connect(ears);
  const samples = new Float32Array(ears.fftSize);
  const loudness = new Loudness();
  const began = performance.now();
  const timer = setInterval(() => {
    // (The first samples are the silence before it started.)
    if (performance.now() - began < 150) return;
    ears.getFloatTimeDomainData(samples);
    const db = loudness.hear(loudest(samples));
    if (db !== null) tell(db);
  }, EVERY_SOUND);
  return () => clearInterval(timer);
}

async function look(stream: MediaStream, tell: (lux: number) => void): Promise<() => void> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  await video.play();
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [16, 12];
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const brightness = new Brightness();
  const timer = setInterval(() => {
    if (video.readyState < 2) return;
    g.drawImage(video, 0, 0, canvas.width, canvas.height);
    const lux = brightness.see(lumaOf(g.getImageData(0, 0, canvas.width, canvas.height).data));
    if (lux !== null) tell(lux);
  }, EVERY_LIGHT);
  return () => {
    clearInterval(timer);
    video.srcObject = null;
  };
}

function why(source: Source, e: unknown): string {
  const name = (e as Error)?.name;
  if (name === "NotAllowedError" || name === "SecurityError")
    return source === "mic"
      ? t("마이크를 쓰려면 허용해야 합니다. 묻는 창이 나오지 않으면 브라우저의 사이트 설정에서 마이크를 허용하세요.")
      : t("카메라를 쓰려면 허용해야 합니다. 묻는 창이 나오지 않으면 브라우저의 사이트 설정에서 카메라를 허용하세요.");
  return source === "mic"
    ? t("이 기기의 마이크를 쓸 수 없습니다. 다른 앱이 쓰고 있으면 닫고 다시 해 보세요.")
    : t("이 기기의 카메라를 쓸 수 없습니다. 다른 앱이 쓰고 있으면 닫고 다시 해 보세요.");
}

/** Goes on whatever is on the screen, until it is stopped or the page is left. */
export function useSense(source: Source, onMove: (part: string, props: Record<string, number>) => void): Sensing {
  const [on, setOn] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [note, setNote] = useState("");
  const move = useRef(onMove);
  move.current = onMove;
  /** Ends what is on, or what is only being asked for. */
  const end = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    end.current?.();
    end.current = null;
    setOn(null);
    setWaiting(false);
  }, []);
  useEffect(() => () => end.current?.(), []);

  const start = async (part: string) => {
    stop();
    setNote("");
    setWaiting(true);
    let over = false;
    const after: (() => void)[] = [];
    const finish = () => {
      over = true;
      for (const f of after.splice(0)) f();
    };
    end.current = finish;
    try {
      // (In the tap itself: later it would stay silent.)
      const audio = source === "mic" ? new AudioContext() : null;
      if (audio) after.push(() => void audio.close());
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("none");
      const stream = await navigator.mediaDevices.getUserMedia(WANTED[source]);
      const release = () => stream.getTracks().forEach((x) => x.stop());
      if (over) return release();
      after.push(release);
      // Not heard or seen by a page nobody looks at, nor by one left while it was starting.
      const hidden = () => document.hidden && stop();
      document.addEventListener("visibilitychange", hidden);
      after.push(() => document.removeEventListener("visibilitychange", hidden));
      hidden();
      if (over) return;
      const tell = (key: string) => (value: number) => !over && move.current(part, { [key]: value });
      const quit = audio ? await listen(stream, audio, tell("level")) : await look(stream, tell("lux"));
      if (over) return quit();
      after.push(quit);
      if (audio) after.push(() => move.current(part, { level: QUIET }));
      // Taken away by the system (a call, the switch for the microphone).
      stream.getTracks().forEach((x) =>
        x.addEventListener("ended", () => {
          if (over) return;
          stop();
          setNote(why(source, null));
        }),
      );
      setWaiting(false);
      setOn(part);
    } catch (e) {
      if (over) return;
      stop();
      setNote(why(source, e));
    }
  };
  return { source, on, waiting, note, start, stop };
}

export const stopLabel = (source: Source) => (source === "mic" ? t("■ 마이크 멈추기") : t("■ 카메라 멈추기"));

/** `off`: a grading run sets the sensors itself. `plain`: only the button; what is around it says the rest. */
export function SenseBox({ part, sense, off, plain }: { part: string; sense: Sensing; off: boolean; plain?: boolean }) {
  const { source } = sense;
  const on = sense.on === part;
  return (
    <div className="tilt" data-testid="sense">
      <div className="tilt-row">
        <button className={on ? "on" : ""} aria-pressed={on} disabled={sense.waiting || off} onClick={() => (on ? sense.stop() : void sense.start(part))}>
          {on ? stopLabel(source) : source === "mic" ? t("🎤 폰의 마이크로 듣기") : t("📷 폰의 카메라로 밝기 재기")}
        </button>
      </div>
      {on && !plain && (
        <p>
          {source === "mic"
            ? t("손뼉을 치거나 말해 보세요. 켰을 때의 조용한 정도를 40 dB로 보고 어림합니다. 크기만 재고, 소리는 저장하거나 보내지 않습니다.")
            : t("화면 쪽 카메라를 손으로 가리거나 불빛에 비춰 보세요. 룩스는 어림한 값입니다. 밝기만 재고, 영상은 저장하거나 보내지 않습니다.")}
        </p>
      )}
      {sense.note && !plain && <p role="status">{sense.note} {t("아래 그림에서 직접 바꿔도 됩니다.")}</p>}
    </div>
  );
}
