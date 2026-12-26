// "실물 보드로 만들기": from the circuit on the screen to the one on the
// table. What to get, what goes where, one thing at a time; the program as a
// file for the board; and what to look at when it does not work.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas } from "../../editor/Canvas";
import { pinKey, pinPosition, type PinRef, type Project } from "../../editor/model";
import { t } from "../../i18n";
import { PART_BY_KIND } from "../../parts";
import { nucleoSignal } from "../../parts/nucleo";
import type { VisualState } from "../../parts/types";
import type { AnalogFrame, PinFrame, ProbeFrame } from "../../sim/protocol";
import type { Runner } from "../../sim/useRunner";
import { Back } from "../back";
import { handOver } from "../handOver";
import { HoldButton } from "../HoldButton";
import type { Device } from "../snippets";
import { Blinks, blinkWords, isOn, stateWords } from "../stateWords";
import { beforePower, needsOf, partNames, stepsOf, SUPPLY_5V, type Act, type Step } from "./build";
import { keepReal, loadReal } from "./kept";
import { REAL } from "./parts";
import { onTable } from "./table";
import { symptomsOf, type Try } from "./trouble";

const TABS = ["need", "plug", "flash", "trouble"] as const;
export type RealTab = (typeof TABS)[number];

export interface RealProps {
  /** Where its progress is kept. */
  id: string | undefined;
  title: string;
  project: Project;
  /** Wires of a lesson that are not chosen yet. */
  left: number;
  devices: Device[];
  /** The program that runs now. */
  elf: Uint8Array | null;
  /** The code was changed after it was built. */
  stale: boolean;
  fileName: string;
  running: boolean;
  now: number;
  pins: PinFrame[] | undefined;
  /** The levels of the pins asked for with `onProbe` ("PA5"). */
  probes: ProbeFrame[] | undefined;
  onProbe: (pins: string[], owner: string) => void;
  /** Voltages, the same way ("V(PA5)"). */
  volts: AnalogFrame[] | undefined;
  onVolts: (pins: string[], owner: string) => void;
  onFrame: Runner["onFrame"];
  onPress: (part: string, down: boolean) => void;
  /** The part's own controls, for one that is more than a button. */
  controls: (part: string) => ReactNode;
  /** A part as it is now (`project` is as it was). */
  liveProps: (part: string) => Record<string, string | number> | undefined;
  visuals: Record<string, VisualState>;
  onRun: () => void;
  onPause: () => void;
  onWatch: () => void;
  onClose: () => void;
}

export function RealBoard(props: RealProps) {
  const { id, title, onClose } = props;
  // (As it was when this was opened: a knob that is turned meanwhile changes nothing here.)
  const [project] = useState(props.project);
  const table = useMemo(() => onTable(project), [project]);
  const steps = useMemo(() => stepsOf(table), [table]);
  const [tab, setTab] = useState<RealTab>("need");
  const [done, setDone] = useState<Set<string> | null>(null);
  const touched = useRef(false);
  useEffect(() => {
    let there = true;
    void (id ? loadReal(id) : Promise.resolve([])).then((d) => {
      if (!there) return;
      setDone(new Set(d));
      // On with it where it was left.
      if (d.some((k) => steps.some((s) => s.key === k))) setTab("plug");
    });
    return () => void (there = false);
  }, [id, steps]);
  useEffect(() => {
    if (id && done && touched.current) void keepReal(id, [...done]);
  }, [id, done]);
  const mark = (key: string, yes: boolean) => {
    touched.current = true;
    setDone((d) => {
      const next = new Set(d);
      if (yes) next.add(key);
      else next.delete(key);
      return next;
    });
  };
  // Building takes a while: nothing runs meanwhile, but where it is compared with.
  const sim = useRef({ was: props.running, ...props });
  Object.assign(sim.current, props);
  const watch = () => {
    sim.current.was = true;
    props.onWatch();
  };
  useEffect(() => {
    const s = sim.current;
    return () => (s.was ? s.onRun() : s.onPause());
  }, []);
  useEffect(() => {
    if (tab !== "trouble") sim.current.onPause();
  }, [tab]);
  const body = useRef<HTMLDivElement>(null);
  const go = (x: RealTab) => {
    setTab(x);
    body.current?.scrollTo(0, 0);
  };
  const name: Record<RealTab, string> = { need: t("준비물"), plug: t("꽂기"), flash: t("넣기"), trouble: t("안 될 때") };
  return (
    <div className="overlay new-project real-board" role="dialog" aria-modal="true" aria-label={t("실물 보드로 만들기")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>🔧 {title}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="segmented real-tabs" role="group" aria-label={t("실물로 만드는 순서")}>
          {TABS.map((x) => <button key={x} className={tab === x ? "on" : ""} aria-pressed={tab === x} onClick={() => go(x)}>{name[x]}</button>)}
        </div>
        <div className="new-body" ref={body}>
          {!done ? null
            : tab === "need" ? <Needs project={table} title={title} left={props.left} done={done} onMark={mark} onNext={() => go("plug")} />
            : tab === "plug" ? <Plug project={table} steps={steps} done={done} onMark={mark} onAgain={() => { touched.current = true; setDone(new Set([...done].filter((k) => k.startsWith("have:")))); }} onNext={() => go("flash")} />
            : tab === "flash" ? <Flash {...props} project={project} onTrouble={() => go("trouble")} />
            : <Trouble {...props} onWatch={watch} project={project} onPlug={() => go("plug")} />}
        </div>
      </div>
    </div>
  );
}

function Needs({ project, title, left, done, onMark, onNext }: { project: Project; title: string; left: number; done: Set<string>; onMark: (key: string, yes: boolean) => void; onNext: () => void }) {
  const needs = useMemo(() => needsOf(project), [project]);
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText([title, ...needs.map((n) => `- ${n.name} × ${n.n}${n.note ? ` (${n.note})` : ""}`)].join("\n"));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <>
      <p className="touch-hint all">{t("화면의 회로를 책상 위의 진짜 보드로 만듭니다. 가진 것에 표시하세요. 표시는 이 폰에 저장됩니다.")}</p>
      {left > 0 && <p className="touch-hint all wrong">{t("실습에서 아직 꽂지 않은 선이 {n}개 있습니다. 그 선은 여기에 나오지 않으니 먼저 실습을 마치세요.", { n: left })}</p>}
      <NotSold project={project} />
      <ul className="real-needs">
        {needs.map((n) => (
          <li key={n.key}>
            <label className="task-choice">
              <input type="checkbox" checked={done.has(`have:${n.key}`)} onChange={(e) => onMark(`have:${n.key}`, e.target.checked)} />
              <span><b>{n.name} × {n.n}</b>{n.note && <small>{n.note}</small>}</span>
            </label>
          </li>
        ))}
      </ul>
      <div className="own-do">
        <button className="primary" onClick={onNext}>{t("꽂으러 가기")}</button>
        <button onClick={() => void copy()}>{t("목록 복사")}</button>
      </div>
      {copied !== null && <p className="touch-hint" role="status">{copied ? t("복사했습니다.") : t("복사하지 못했습니다.")}</p>}
    </>
  );
}

/** Some parts stand for several real ones: the steps are not all there is to do. */
function NotSold({ project }: { project: Project }) {
  const kinds = [...new Set(project.parts.map((p) => p.kind))].filter((k) => REAL[k]?.model);
  return <>{kinds.map((k) => <p key={k} className="touch-hint all wrong" data-testid="real-model">{t("이 회로는 그대로 꽂아 만들 수 없습니다. ‘{name}’ 하나를 파는 곳이 없어서, 여러 부품으로 직접 만들어야 합니다.", { name: PART_BY_KIND[k].name })} {REAL[k].note}</p>)}</>;
}

/** Both hands are busy: the screen stays on. */
function useAwake() {
  useEffect(() => {
    let lock: WakeLockSentinel | undefined;
    let there = true;
    const ask = () => {
      if (document.visibilityState !== "visible") return;
      navigator.wakeLock?.request("screen").then((l) => {
        if (there) lock = l;
        else void l.release();
      }, () => {});
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      there = false;
      document.removeEventListener("visibilitychange", ask);
      void lock?.release();
    };
  }, []);
}

const say = (s: Step) =>
  s.kind === "check" ? t("+ 선을 꽂기 전에 확인하기") : s.kind === "more" ? s.title : s.kind === "wire" ? (s.color ? t("{color} 선", { color: s.color }) : t("선")) + `: ${s.from} → ${s.to}` : s.kind === "place" ? t("{name} 꽂기", { name: s.name }) : t("{name} 옆에 놓기", { name: s.name });

function Plug({ project, steps, done, onMark, onAgain, onNext }: { project: Project; steps: Step[]; done: Set<string>; onMark: (key: string, yes: boolean) => void; onAgain: () => void; onNext: () => void }) {
  useAwake();
  const first = steps.findIndex((s) => !done.has(s.key));
  const [at, setAt] = useState(first < 0 ? steps.length : first);
  const [began] = useState(at);
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const count = steps.filter((s) => done.has(s.key)).length;
  const top = useRef<HTMLDivElement>(null);
  const go = (i: number) => {
    setAt(i);
    top.current?.scrollIntoView({ block: "nearest" });
  };
  if (!steps.length) return <p className="touch-hint all">{t("꽂을 부품이나 선이 없습니다. 보드만 PC에 이으면 됩니다.")} <button onClick={onNext}>{t("프로그램 넣으러 가기")}</button></p>;
  const step = steps[at];
  return (
    <>
      <div className="real-progress" ref={top}>
        <progress max={steps.length} value={count} aria-label={t("꽂은 것")} />
        <span>{t("{all}개 가운데 {n}개", { all: steps.length, n: count })}</span>
      </div>
      {(at === 0 || at === began) && at < steps.length && <p className="touch-hint all wrong">{t("꽂는 동안에는 USB와 전원을 빼 두세요.")}</p>}
      {step?.kind === "check" ? (
        <section data-testid="real-step" data-kind="check">
          <small>{at + 1} / {steps.length}</small>
          <p className="touch-hint all">{t("전지나 5V 전원의 + 선만 남았습니다. 아래를 모두 보고 꽂으세요.")}</p>
          <Looks project={project} seen={seen} setSeen={setSeen} />
        </section>
      ) : step ? (
        <section className="real-step" data-testid="real-step" data-kind={step.kind}>
          <div aria-live="polite">
            <small>{at + 1} / {steps.length}</small>
            {step.kind === "wire" ? (
              <>
                <h3><i className="real-wire" style={{ background: step.wire.color }} /> {step.color ? t("{color} 선", { color: step.color }) : t("선")}</h3>
                <p className="real-ends"><b>{step.from}</b> <span aria-hidden="true">→</span> <b>{step.to}</b></p>
                {step.full && <p className="touch-hint all" data-testid="real-full">{step.full}</p>}
                {step.acts && <Acts acts={step.acts} />}
                {step.note ? <p className="touch-hint all wrong">{step.note}</p> : step.power && <p className="touch-hint all">{t("전원 선입니다. 다른 것을 모두 꽂은 뒤 마지막에 꽂습니다.")}</p>}
              </>
            ) : step.kind === "place" ? (
              <>
                <h3>{t("{name} 꽂기", { name: step.name })}</h3>
                <ul className="real-legs">{step.legs.map((l) => <li key={l.pin}><b>{l.pin}</b> → {l.hole}</li>)}</ul>
                {step.turn && <p className="touch-hint all">{step.turn}</p>}
                {step.add && <p className="touch-hint all wrong">{step.add}</p>}
              </>
            ) : step.kind === "more" ? (
              <>
                <h3>{step.title}</h3>
                <Acts acts={step.acts} />
                {step.note && <p className="touch-hint all">{step.note}</p>}
              </>
            ) : (
              <>
                <h3>{t("{name} 옆에 놓기", { name: step.name })}</h3>
                <p className="touch-hint all">{t("브레드보드에 꽂지 않고 선으로 잇는 부품입니다.")} {step.note}</p>
                {step.turn && <p className="touch-hint all">{step.turn}</p>}
                {step.add && <p className="touch-hint all wrong">{step.add}</p>}
              </>
            )}
          </div>
          {/* (In one box: held sideways, all of it is beside the words.) */}
          {step.kind !== "more" || step.at.length ? (
            <div>
              {step.kind === "wire" && step.differs && <p className="touch-hint all" data-testid="real-differs">{step.at[1].part === SUPPLY_5V && !step.acts ? t("따로 쓰는 5V 전원은 그림에 없습니다. 그림에는 이 선의 다른 쪽 끝만 표시했습니다.") : t("그림은 원래 회로입니다. 선은 그림이 아니라 글로 적힌 곳에 꽂으세요.")}</p>}
              <Drawing key={step.key} project={project} steps={steps} at={at} />
            </div>
          ) : null}
        </section>
      ) : (
        <Looks project={project} seen={seen} setSeen={setSeen} />
      )}
      <div className="own-do real-do">
        <button disabled={at === 0} onClick={() => go(at - 1)}>{t("‹ 이전")}</button>
        {step ? (
          done.has(step.key) ? (
            <>
              <button onClick={() => onMark(step.key, false)}>{t("표시 지우기")}</button>
              <button className="primary" onClick={() => go(at + 1)}>{t("다음 ›")}</button>
            </>
          ) : (
            <button
              className="primary"
              onClick={() => {
                onMark(step.key, true);
                go(at + 1);
              }}
            >
              {step.kind === "check" ? t("✓ 확인했어요") : step.kind === "stand" ? t("✓ 놓았어요") : t("✓ 꽂았어요")}
            </button>
          )
        ) : <button className="primary" onClick={onNext}>{t("프로그램 넣으러 가기")}</button>}
      </div>
      <details className="maker-start">
        <summary>{t("모든 순서 보기")}</summary>
        <ol className="real-all">
          {steps.map((s, i) => (
            <li key={s.key}><button aria-current={i === at ? "step" : undefined} onClick={() => go(i)}>{done.has(s.key) ? "✓ " : ""}{say(s)}</button></li>
          ))}
          <li><button aria-current={at === steps.length ? "step" : undefined} onClick={() => go(steps.length)}>{t("전원을 넣기 전에")}</button></li>
        </ol>
        {count > 0 && <button onClick={() => { onAgain(); go(0); }}>{t("표시를 모두 지우고 처음부터")}</button>}
      </details>
    </>
  );
}

/** What to do one after the other. */
const Acts = ({ acts }: { acts: Act[] }) => acts.length === 1 ? <p className="real-act">{acts[0].say}</p> : <ol className="real-acts" data-testid="real-acts">{acts.map((a) => <li key={a.say}>{a.say}</li>)}</ol>;

const noop = () => {};
const alone = (p: PinRef) => new Set([pinKey(p)]);

/** What is on the table by now, with this step's part or wire marked. */
function Drawing({ project, steps, at }: { project: Project; steps: Step[]; at: number }) {
  const step = steps[at] as Exclude<Step, { kind: "check" }>;
  const wire = step.kind === "wire" ? step.wire : null;
  const [look, setLook] = useState<"both" | "a" | "b">("both");
  const shown = useMemo((): Project => {
    const so = steps.slice(0, at + 1);
    const parts = new Set(so.flatMap((s) => ("part" in s ? [s.part.id] : [])));
    const wires = new Set(so.flatMap((s) => (s.kind === "wire" && s.at[1].part !== SUPPLY_5V ? [s.wire.id] : [])));
    const bench = (kind: string) => PART_BY_KIND[kind]?.category === "board" || kind.startsWith("breadboard");
    return { parts: project.parts.filter((p) => bench(p.kind) || parts.has(p.id)), wires: project.wires.filter((w) => wires.has(w.id)) };
  }, [project, steps, at]);
  const partOf = (id: string) => project.parts.find((p) => p.id === id)!;
  const point = (r: PinRef) => pinPosition(partOf(r.part), r.pin)!;
  // (The board's end is the second one named above.)
  // (A supply of its own is not in the drawing: that wire's other end is not the board's 5V.)
  const own = (s: Step) => s.kind === "wire" && s.at[1].part === SUPPLY_5V;
  const both = wire && (partOf(wire.a.part).kind === "nucleo-f401re" ? [wire.b, wire.a] : [wire.a, wire.b]);
  const ends = step.kind === "more" ? step.at : own(step) ? both!.slice(0, 1) : both;
  const box = useMemo(() => {
    const around = (ps: { x: number; y: number }[], by: number) => ({ x0: Math.min(...ps.map((p) => p.x)) - by, y0: Math.min(...ps.map((p) => p.y)) - by, x1: Math.max(...ps.map((p) => p.x)) + by, y1: Math.max(...ps.map((p) => p.y)) + by });
    if (ends) return look === "both" ? around([...ends.map(point), ...(ends.length > 1 ? wire?.points ?? [] : [])], ends.length > 1 && wire ? 3 : 6) : around([point(ends[look === "a" ? 0 : 1])], 6);
    const p = (step as Extract<Step, { kind: "place" | "stand" }>).part;
    const def = PART_BY_KIND[p.kind];
    return around([{ x: p.x, y: p.y }, { x: p.x + def.w, y: p.y + def.h }], look === "both" ? 5 : 1.5);
  }, [look, step]); // eslint-disable-line react-hooks/exhaustive-deps
  const marks = useMemo(
    () => new Set(ends ? ends.map(pinKey) : step.kind === "place" ? PART_BY_KIND[step.part.kind].pins.map((p) => `${step.part.id}:${p.id}`) : []),
    [step], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const views: [typeof look, string][] = step.kind === "more" || own(step) ? [] : ends ? [["both", t("선 전체")], ["a", t("한쪽 끝")], ["b", t("다른 쪽 끝")]] : [["both", t("둘레까지")], ["a", t("크게")]];
  return (
    <>
      <div className="real-drawing" data-testid="real-drawing">
        <Canvas project={shown} netOf={alone} marks={marks} selected={wire ? wire.id : "part" in step ? step.part.id : null} onSelect={noop} onMovePart={noop} onAddWire={noop} fitKey={1 + views.findIndex(([v]) => v === look)} box={box} operate said={t("회로 그림. 이 단계에서 꽂을 곳은 위에 글로 적혀 있습니다.")} />
      </div>
      {views.length > 0 && (
        <div className="segmented" role="group" aria-label={t("그림에서 볼 곳")}>
          {views.map(([v, label]) => <button key={v} className={look === v ? "on" : ""} aria-pressed={look === v} onClick={() => setLook(v)}>{label}</button>)}
        </div>
      )}
    </>
  );
}

function Looks({ project, seen, setSeen }: { project: Project; seen: Set<string>; setSeen: (f: (s: Set<string>) => Set<string>) => void }) {
  const looks = useMemo(() => beforePower(project), [project]);
  return (
    <section data-testid="real-looks">
      <h3>{t("전원을 넣기 전에")}</h3>
      {looks.filter((l) => l.ok !== null).map((l) => <p key={l.key} className={l.ok ? "touch-hint all" : "touch-hint all wrong"} data-ok={l.ok!}>{l.ok ? "✔ " : "✘ "}{l.say}</p>)}
      <p className="touch-hint all">{t("위는 회로 그림에서 본 것입니다. 실물이 그림과 같은지는 아래를 직접 보세요.")}</p>
      {looks.filter((l) => l.ok === null).map((l) => (
        <label key={l.key} className="task-choice">
          <input type="checkbox" checked={seen.has(l.key)} onChange={(e) => setSeen((s) => { const n = new Set(s); if (e.target.checked) n.add(l.key); else n.delete(l.key); return n; })} />
          <span>{l.say}</span>
        </label>
      ))}
    </section>
  );
}

function Flash({ project, elf, stale, fileName, onTrouble }: RealProps & { onTrouble: () => void }) {
  const wrong = useMemo(() => beforePower(project).filter((l) => l.ok === false), [project]);
  const [said, setSaid] = useState<{ ok: boolean; say: string } | null>(null);
  const save = async () => {
    try {
      const { binOf } = await import("./bin");
      const bin = binOf(elf!);
      await handOver(`${fileName}.bin`, new Blob([bin as BlobPart], { type: "application/octet-stream" }));
      setSaid({ ok: true, say: t("{name}.bin ({kb} KB)을 만들었습니다. 폰의 다운로드 폴더를 보세요.", { name: fileName, kb: (bin.length / 1024).toFixed(1) }) });
    } catch (e) {
      setSaid({ ok: false, say: (e as Error).message });
    }
  };
  return (
    <>
      {wrong.map((l) => <p key={l.key} className="touch-hint all wrong">✘ {l.say}</p>)}
      {!elf ? <p className="touch-hint all wrong">{t("아직 프로그램이 없습니다. 코드 탭에서 먼저 빌드하세요.")}</p> : (
        <>
          {stale && <p className="touch-hint all wrong">{t("코드를 고친 뒤 아직 빌드하지 않았습니다. 이 파일에는 고치기 전의 프로그램이 들어갑니다.")}</p>}
          <button className="primary" onClick={() => void save()}>{t("⬇ 보드에 넣을 파일(.bin) 만들기")}</button>
          {said && <p className={said.ok ? "touch-hint all" : "touch-hint all wrong"} role="status">{said.say}</p>}
        </>
      )}
      <h3>{t("PC에서 보드에 넣기")}</h3>
      <ol className="real-how">
        <li>{t("만든 파일을 PC로 보내세요. 메일, 메신저, 클라우드, USB 케이블 가운데 편한 것을 쓰면 됩니다.")}</li>
        <li>{t("보드의 USB 구멍과 PC를 데이터가 되는 케이블로 이으세요. PC에 NODE_F401RE라는 드라이브가 나타납니다.")}</li>
        <li>{t("받은 .bin 파일을 그 드라이브에 끌어다 놓으세요. 불 LD1이 깜빡이다 멈추면 다 들어간 것입니다.")}</li>
        <li>{t("프로그램이 저절로 시작합니다. 시작하지 않으면 검은 버튼(RESET)을 누르세요.")}</li>
        <li>{t("콘솔을 보려면 PC의 시리얼 프로그램에서 STLink Virtual COM Port를 115200으로 여세요.")}</li>
      </ol>
      <p className="touch-hint all">{t("전에 보드에 들어 있던 프로그램은 지워집니다. 폰을 보드에 바로 이어 넣는 방법은 확인하지 못했습니다.")}</p>
      <button onClick={onTrouble}>{t("넣었는데 안 돼요")}</button>
    </>
  );
}

function Trouble(props: RealProps & { onPlug: () => void }) {
  const { project, devices, onPlug } = props;
  const names = useMemo(() => partNames(project.parts), [project]);
  const list = useMemo(() => symptomsOf(project.parts, devices, names), [project, devices, names]);
  const [id, setId] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [found, setFound] = useState(false);
  const it = list.find((s) => s.id === id);
  if (!it)
    return (
      <>
        <p className="touch-hint all">{t("무엇이 안 되나요? 고르면 확인할 곳을 쉬운 것부터 하나씩 알려 줍니다.")}</p>
        <div className="real-symptoms">{list.map((s) => <button key={s.id} onClick={() => { setId(s.id); setAt(0); setFound(false); }}>{s.title}</button>)}</div>
      </>
    );
  const step = it.tries[at];
  return (
    <section data-testid="real-trouble">
      <h3>{it.title}</h3>
      {found ? <p role="status">{t("찾았군요! USB를 빼고 고친 뒤 다시 이어 보세요. 아직 안 되면 다음 것도 확인하세요.")}</p>
        : step ? (
          <div aria-live="polite">
            <small>{at + 1} / {it.tries.length}</small>
            <p className="real-try">{step.say}</p>
          </div>
        ) : <p role="status">{t("여기 있는 것은 모두 확인했습니다. 같은 부품이 하나 더 있으면 바꿔 끼워 보세요. 그래도 안 되면 보드와 배선을 사진으로 찍어 선생님께 보여 주세요.")}</p>}
      {!found && step && (step.pins?.length || step.part) ? <Compare key={at} {...props} step={step} /> : null}
      <div className="own-do real-do">
        {found ? <button className="primary" onClick={() => { setFound(false); setAt(at + 1); }}>{t("아직 안 돼요")}</button> : step && (
          <>
            <button className="primary" onClick={() => setAt(at + 1)}>{t("괜찮아요, 다음")}</button>
            <button onClick={() => setFound(true)}>{t("여기가 문제였어요")}</button>
          </>
        )}
        {!found && step?.wires && <button onClick={onPlug}>{t("꽂을 곳 다시 보기")}</button>}
        {at > 0 && !found && <button onClick={() => setAt(at - 1)}>{t("‹ 이전")}</button>}
        <button onClick={() => setId(null)}>{t("다른 증상")}</button>
      </div>
    </section>
  );
}

/** For how long a change is said, and how many of them in that time are a steady signal. */
const SEEN_MS = 1000;
const MANY = 12;

/** The same place in the simulator, now. */
function Compare({ step, project, running, now, pins, probes, volts, visuals, onRun, onWatch, onProbe, onVolts, onFrame, onPress, controls, liveProps }: RealProps & { step: Try }) {
  const [blinks] = useState(() => new Blinks());
  useEffect(() => onRun(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const part = project.parts.find((p) => p.id === step.part);
  const signal = (name: string) => nucleoSignal(name) ?? name;
  // An input is in no frame, for the program does not move it: its level is asked for.
  const asked = (step.pins ?? []).map(signal).join(" ");
  useEffect(() => {
    onProbe(asked.split(" ").filter(Boolean), "real");
    return () => onProbe([], "real");
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  const measured = (step.volts ?? []).map(signal).join(" ");
  useEffect(() => {
    onVolts(measured.split(" ").filter(Boolean), "real");
    return () => onVolts([], "real");
  }, [measured]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The pins that go up and down within a frame, frame after frame. */
  const fast = useRef(new Set<string>());
  const mixed = useRef(new Map<string, number>());
  const frames = (step.pins ?? []).flatMap((name) => {
    const [, port, n] = /^P([A-H])(\d+)$/.exec(signal(name)) ?? [];
    const f = pins?.find((p) => p.port === port && p.pin === Number(n));
    return f ? [{ name, f }] : [];
  });
  useEffect(() => {
    for (const { name, f } of frames) {
      blinks.add(name, f.level, now);
      const n = Math.max(0, Math.min(12, (mixed.current.get(name) ?? 0) + (f.duty > 0.005 && f.duty < 0.995 ? 2 : -1)));
      mixed.current.set(name, n);
      if (n >= 8) fast.current.add(name);
      else if (n <= 2) fast.current.delete(name);
    }
    const on = part && isOn(part.kind, visuals[part.id]);
    if (part && on !== null && on !== undefined) blinks.add(`part:${part.id}`, on, now);
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps
  // A turned knob's or a scanned key's pulses are over before one looks: when each input changed (every frame counts, not only those drawn).
  const changes = useRef(new Map<string, number[]>());
  const pulses = !!step.press && !!part && PART_BY_KIND[part.kind]?.pressable !== "button";
  useEffect(() => {
    if (!pulses) return;
    return onFrame((f) => {
      const at = performance.now();
      for (const p of f.frame.probes ?? []) {
        const n = p.dense ? MANY : p.edges.length;
        const kept = (changes.current.get(p.name) ?? []).filter((x) => at - x < SEEN_MS);
        if (n || kept.length) changes.current.set(p.name, [...kept, ...Array<number>(Math.min(n, MANY)).fill(at)]);
      }
    });
  }, [pulses, onFrame]);
  const HIGH = t("High (약 3.3V)");
  const voltWords = (name: string) => {
    const a = volts?.find((a) => a.name === `V(${signal(name)})`);
    return a ? t("약 {v} V", { v: (a.samples.at(-1)?.[1] ?? a.v0).toFixed(1) }) : t("전압을 재는 입력");
  };
  const pinWords = ({ name, f }: (typeof frames)[number]) => {
    if (step.volts?.includes(name) && !f.driven) return voltWords(name);
    // (A servo's pulses, 50 in a second: seen now and then, they would look like a slow blink.)
    if (fast.current.has(name)) return t("빠르게 바뀌는 중");
    const every = blinks.period(name);
    if (every !== null) return blinkWords(every);
    return f.level ? HIGH : t("Low (0V)");
  };
  const inputWords = (name: string) => {
    if (step.volts?.includes(name)) return voltWords(name);
    const p = probes?.find((p) => p.name === signal(name));
    if (!p) return "…";
    if (p.synth) return t("통신에 쓰는 핀");
    if (p.dense) return t("빠르게 바뀌는 중");
    const level = (p.edges.at(-1)?.[1] ?? p.level0) ? HIGH : t("Low (0V)");
    const recent = (changes.current.get(p.name) ?? []).filter((x) => performance.now() - x < SEEN_MS).length;
    return recent >= MANY ? t("빠르게 바뀌는 중") : recent ? t("{level} · 방금 바뀜", { level }) : level;
  };
  const def = part && PART_BY_KIND[part.kind];
  const words = def && stateWords(part.kind, visuals[part.id], { ...def.props, ...part.props, ...liveProps(part.id) }, def.ranges, blinks.period(`part:${part.id}`));
  return (
    <div className={`real-compare${pulses ? " worked" : ""}`} data-testid="real-compare">
      <b>{t("시뮬레이터에서는")}</b>
      {!running ? <p className="touch-hint all">{t("지금 멈춰 있습니다.")} <button onClick={onRun}>{t("▶ 실행")}</button></p> : (
        <dl className={(step.pins ?? []).length > 4 ? "many" : undefined}>
          {(step.pins ?? []).map((name) => {
            const x = frames.find((x) => x.name === name);
            return <div key={name}><dt>{name}</dt><dd>{x ? pinWords(x) : inputWords(name)}</dd></div>;
          })}
          {/* (Worked here, it is seen.) */}
          {words && !pulses && <div><dt>{t("부품")}</dt><dd>{words}</dd></div>}
        </dl>
      )}
      {running && step.press && part && def?.pressable === "button" && <HoldButton label={t("누르고 있기")} kind={def.name} onHold={(down) => onPress(part.id, down)} />}
      {running && step.press && part && def?.pressable !== "button" && controls(part.id)}
      <button onClick={onWatch}>{t("시뮬레이터에서 해 보기")}</button>
    </div>
  );
}
