// "이 폰 점검하기": what the phone screen needs of a phone, tried one by one.
// Nothing of it leaves the phone but by the text one copies.
import { useEffect, useMemo, useRef, useState } from "react";
import { compiler, useCompiler } from "../code/compiler";
import { idbDelete, idbGet, idbSet } from "../editor/project";
import { t } from "../i18n";
import { runDeviceCheck } from "../sim/deviceCheck";
import { formatRatio } from "../sim/perf";
import { Back } from "./back";
import { checkText, itemName, type Item, type Outcome, type Outcomes } from "./checkText";
import { SenseBox, useSense } from "./SenseBox";
import { starterCode } from "./snippets";
import { useTextSize } from "./textSize";
import { NO_TILT, TiltBox, useTilt } from "./TiltBox";
import { canShake } from "./useFeel";

const HERE = "check";
/** The results stay while the tab does: a sensor may ask for the page to be loaded anew. */
const KEPT = "phone.check";
const kept = (): Outcomes => {
  try {
    return JSON.parse(sessionStorage.getItem(KEPT) ?? "{}") as Outcomes;
  } catch {
    return {};
  }
};

/** The least and the most seen so far. */
const wider = (was: [number, number] | null, x: number): [number, number] => (was ? [Math.min(was[0], x), Math.max(was[1], x)] : [x, x]);

export function PhoneCheck({ onClose }: { onClose: () => void }) {
  const [done, setDone] = useState<Outcomes>(kept);
  useEffect(() => {
    try {
      sessionStorage.setItem(KEPT, JSON.stringify(done));
    } catch {
      // No storage: that is among what is checked.
    }
  }, [done]);
  const put = (i: Item, o: Outcome) => setDone((d) => ({ ...d, [i]: o }));
  const [busy, setBusy] = useState<Item | null>(null);
  const [step, setStep] = useState(0);
  const [asked, setAsked] = useState(false);
  const [copied, setCopied] = useState<boolean | null>(null);
  const size = useTextSize();
  const tools = useCompiler();
  const there = useRef(true);
  useEffect(() => () => void (there.current = false), []);

  // ---- what is measured as it is moved, lit or spoken to
  const roll = useRef<[number, number] | null>(null);
  const pitch = useRef<[number, number] | null>(null);
  const loud = useRef<[number, number] | null>(null);
  const light = useRef<[number, number] | null>(null);
  const held = useRef({ roll: 0, pitch: 0 });
  const tilt = useTilt((_, changed) => {
    // (Only what changed comes.)
    if (changed.roll === undefined && changed.pitch === undefined) return;
    const p = (held.current = { roll: changed.roll ?? held.current.roll, pitch: changed.pitch ?? held.current.pitch });
    roll.current = wider(roll.current, p.roll);
    pitch.current = wider(pitch.current, p.pitch);
    const span = Math.max(roll.current[1] - roll.current[0], pitch.current[1] - pitch.current[0]);
    put("tilt", { ok: span >= 20 ? true : null, say: t("지금 좌우 {r}°, 앞뒤 {p}° (움직인 폭 {n}°)", { r: Math.round(p.roll), p: Math.round(p.pitch), n: Math.round(span) }) });
  });
  const mic = useSense("mic", (_, { level }) => {
    // (As it stops it says the quiet once more.)
    loud.current = wider(loud.current, level);
    const [a, b] = loud.current;
    put("mic", { ok: b - a >= 20 ? true : null, say: t("지금 {n} dB, 가장 큰 소리 {max} dB", { n: Math.round(level), max: Math.round(b) }) });
  });
  const camera = useSense("camera", (_, { lux }) => {
    light.current = wider(light.current, lux);
    const [a, b] = light.current;
    put("camera", { ok: b >= 4 * Math.max(a, 1) ? true : null, say: t("지금 {n} lx, {min}에서 {max} lx까지", { n: Math.round(lux), min: Math.round(a), max: Math.round(b) }) });
  });
  // What could not be switched on.
  for (const [i, x] of [["tilt", tilt], ["mic", mic], ["camera", camera]] as const)
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useEffect(() => {
      if (x.note) put(i, { ok: false, say: i === "tilt" && x.note.startsWith(NO_TILT) ? NO_TILT : x.note });
    }, [x.note]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = async (i: Item, f: () => Promise<Outcome>) => {
    setBusy(i);
    let o: Outcome;
    try {
      o = await f();
    } catch (e) {
      o = { ok: false, say: String((e as Error)?.message ?? e) };
    }
    // What was to be fetched could not be: that says nothing of the phone.
    if (o.ok === false && !navigator.onLine && (i === "speed" || i === "build")) o = { ok: null, say: t("인터넷이 끊겨 확인하지 못했습니다. 이은 뒤 다시 하세요.") };
    if (!there.current) return;
    put(i, o);
    setBusy(null);
  };
  const speed = () =>
    run("speed", async () => {
      setStep(0);
      const r = await runDeviceCheck(() => setStep((n) => n + 1));
      const bad = r.rows.find((x) => x.error);
      if (bad) return { ok: false, say: `${bad.name}: ${bad.error}` };
      const said = { 충분: t("넉넉합니다"), "성능 모드 권장": t("돌지만 여유가 적습니다. 성능 모드를 켜세요"), 느림: t("실제 시간보다 느립니다. 결과는 같습니다") }[r.verdict]; // i18n-ok: the verdicts' names
      return { ok: r.verdict !== "느림", say: t("{said} (가장 무거운 예제 {ratio})", { said, ratio: formatRatio(r.worst) }) }; // i18n-ok
    });
  const store = () =>
    run("store", async () => {
      const mark = String(Date.now());
      await idbSet("check:probe", mark);
      const back = await idbGet<string>("check:probe");
      await idbDelete("check:probe");
      if (back !== mark) return { ok: false, say: t("쓴 것이 다시 읽히지 않습니다. 시크릿 창이면 보통 창에서 여세요.") };
      const { quota, usage } = (await navigator.storage?.estimate?.()) ?? {};
      return { ok: true, say: quota ? t("됩니다. {used} MB 씀, {left} MB 남음", { used: ((usage ?? 0) / 1e6).toFixed(0), left: ((quota - (usage ?? 0)) / 1e6).toFixed(0) }) : t("됩니다") };
    });
  const build = () =>
    run("build", async () => {
      const began = performance.now();
      const ready = compiler.state().phase === "ready";
      const failed = new Promise<never>((_, no) => {
        const off = compiler.subscribe(() => {
          const s = compiler.state();
          if (s.phase !== "failed") return;
          off();
          no(new Error(s.error ?? t("컴파일러를 받지 못했습니다")));
        });
      });
      const r = await Promise.race([compiler.build([{ path: "Core/Src/main.c", text: starterCode([], "check") }]), failed]);
      const s = (ms: number) => (ms / 1000).toFixed(1);
      if (!r.ok) return { ok: false, say: r.log.trim().slice(-300) || t("빌드하지 못했습니다") };
      return { ok: true, say: ready ? t("빌드 {s}초", { s: s(r.ms.total) }) : t("빌드 {s}초 (컴파일러 준비까지 {all}초)", { s: s(r.ms.total), all: s(performance.now() - began) }) };
    });

  const text = useMemo(
    () => checkText(done, { agent: navigator.userAgent, screen: `${window.screen.width}×${window.screen.height} @${window.devicePixelRatio}`, text: size }),
    [done, size],
  );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const mb = tools.total ? `${(tools.done / 1e6).toFixed(0)}/${(tools.total / 1e6).toFixed(0)} MB` : "";
  const row = (i: Item, about: string, what: React.ReactNode) => {
    const o = done[i];
    return (
      <section className="check-row" data-item={i} data-ok={o?.ok ?? ""}>
        <b>{o?.ok ? "✔ " : o?.ok === false ? "✘ " : ""}{itemName(i)}</b>
        <p className="touch-hint all">{about}</p>
        {what}
        {o && <p className="check-say" role={i === "tilt" || i === "mic" || i === "camera" ? undefined : "status"}>{o.say}</p>}
      </section>
    );
  };
  return (
    <div className="overlay new-project phone-check" role="dialog" aria-modal="true" aria-label={t("이 폰 점검하기")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("이 폰 점검하기")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          <p className="touch-hint all">{t("필요한 것만 눌러 보세요. 결과는 이 폰에만 있고, 어디로도 보내지 않습니다.")}</p>
          {row("speed", t("예제 3개를 화면 없이 돌려 봅니다. 10초쯤 걸립니다."), <button disabled={busy !== null} onClick={() => void speed()}>{busy === "speed" ? t("재는 중… ({n}/3)", { n: step }) : t("속도 재기")}</button>)}
          {row("store", t("고친 회로와 코드를 이 브라우저에 저장할 수 있는지 봅니다."), <button disabled={busy !== null} onClick={() => void store()}>{t("저장해 보기")}</button>)}
          {row("build", t("짧은 코드를 빌드합니다. 처음이면 컴파일러(약 20 MB)를 받으니 와이파이에서 하세요."), <button disabled={busy !== null} onClick={() => void build()}>{busy === "build" ? (tools.phase === "loading" ? t("컴파일러 받는 중… {mb}", { mb }) : t("빌드하는 중…")) : t("빌드해 보기")}</button>)}
          {row("tilt", t("켜고 폰을 여러 쪽으로 기울이세요."), <TiltBox part={HERE} tilt={tilt} off={false} plain />)}
          {row("mic", t("켜고 1초쯤 조용히 있다가 손뼉을 치세요."), <SenseBox part={HERE} sense={mic} off={false} plain />)}
          {row("camera", t("켜고 화면 쪽 카메라를 손으로 가렸다가 떼세요."), <SenseBox part={HERE} sense={camera} off={false} plain />)}
          {row("shake", t("모터와 부저를 폰의 진동으로 느끼는 기능에 씁니다."), canShake ? (
            <div className="own-do">
              <button
                onClick={() => {
                  navigator.vibrate([200, 100, 200]);
                  setAsked(true);
                }}
              >
                {t("떨게 하기")}
              </button>
              {asked && (
                <>
                  <button onClick={() => put("shake", { ok: true, say: t("떨렸음") })}>{t("떨렸어요")}</button>
                  <button onClick={() => put("shake", { ok: false, say: t("떨리지 않음. 무음이나 절전 모드인지 보세요") })}>{t("안 떨렸어요")}</button>
                </>
              )}
            </div>
          ) : <p className="check-say">{t("이 브라우저는 진동을 지원하지 않습니다.")}</p>)}
          <label className="check-text">
            <span>{t("결과 (문제가 있으면 복사해서 알려 주세요. 브라우저 이름과 화면 크기가 들어 있습니다)")}</span>
            <textarea readOnly rows={11} value={text} onFocus={(e) => e.target.select()} />
          </label>
        </div>
        <footer>
          {copied !== null && <p className="touch-hint" role="status">{copied ? t("복사했습니다.") : t("복사하지 못했습니다. 위의 글을 길게 눌러 복사하세요.")}</p>}
          <button className="primary" onClick={() => void copy()}>{t("결과 복사")}</button>
        </footer>
      </div>
    </div>
  );
}
