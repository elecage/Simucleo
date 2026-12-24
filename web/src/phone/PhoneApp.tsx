// The phone screen: pick an example, see its whole circuit run, and operate
// it with a finger. The parts to operate are drawn again below, enlarged:
// fitted to a phone, a whole circuit's knobs and keys are too small to hit.
// Same simulator, parts and examples as the desktop screen (../App).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Canvas } from "../editor/Canvas";
import { defaultProject, pinKey, toCircuit, type PinRef, type PlacedPart, type Project } from "../editor/model";
import { fromBase64, parse, type Loaded } from "../editor/project";
import { t } from "../i18n";
import { LangSelect } from "../i18n/LangSelect";
import { PART_BY_KIND } from "../parts";
import { PITCH, type VisualState } from "../parts/types";
import { PwaStatus, startPwa, UpdateBanner } from "../PwaUi";
import { ExampleGallery } from "../run/ExampleGallery";
import { exampleText, type Example } from "../run/examples";
import { useExamples } from "../run/RunControls";
import { XmodemSend, type SendFile, type UploadedFile } from "../run/XmodemSend";
import { Console, Phone as BtPhone } from "../run/Terminals";
import { decodeShare, findFragment, type Received } from "../share/link";
import { ReceiveDialog } from "../share/ReceiveDialog";
import { unlockAudio, useBuzzerAudio } from "../sim/audio";
import { partAction, partVisuals } from "../sim/partState";
import { formatRatio } from "../sim/perf";
import { usePerf } from "../sim/perfStore";
import { useRunner, type Runner } from "../sim/useRunner";
import { enlargeable, operable, touchHints } from "./operable";
import { switchView } from "./view";

/** Smallest key or handle of an enlarged part (px); a touch between two goes to the nearer. */
const KEY_PX = 30;
const noop = () => {};
const onlyPin = (p: PinRef) => new Set([pinKey(p)]);
/** The address of an open example (`#ex=<name>`): a reload and the back button keep working. */
const EX = /^#ex=([A-Za-z0-9_-]+)$/;

interface Tip {
  text: string;
  /** Needs a tab or an edit this screen does not have. */
  pc: boolean;
}

interface Opened {
  /** Tells one opened circuit from the next. */
  id: number;
  title: string;
  /** What to operate, from the example's texts. */
  tryIt: Tip[];
  /** Files the example sends over the console (XMODEM). */
  files?: SendFile[];
  /** The firmware never reads B1. */
  noB1?: boolean;
  project: Project;
  notes: string[];
}

export function PhoneApp() {
  const runner = useRunner();
  const examples = useExamples();
  const [opened, setOpened] = useState<Opened | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [incoming, setIncoming] = useState<{ received?: Received; error?: string } | null>(null);
  const { load, halt, unload, run, setWiring, ready, loadGen } = runner;

  /** Numbers what is opened: a slower load must not land on a newer one. */
  const gen = useRef(0);
  /** Run as soon as the firmware is in (the wiring went to the simulator before it). */
  const runWhenLoaded = useRef(false);

  const open = useCallback(
    async (l: Loaded, title: string, ex?: Example) => {
      const mine = ++gen.current;
      // The last program goes out now: it must not run on this circuit while its own is on the way.
      unload();
      setError(null);
      runWhenLoaded.current = false;
      const tips = ex ? exampleText(ex).tryIt.map((text, i) => ({ text, pc: !!ex.pcOnly?.includes(i) })) : [];
      setOpened({
        id: mine,
        title,
        tryIt: [...tips.filter((x) => !x.pc), ...tips.filter((x) => x.pc)],
        files: ex?.files,
        noB1: ex?.b1 === false,
        project: l.project,
        notes: l.notes,
      });
      const fw = l.firmware;
      if (!fw) {
        if (l.project.code) setError(t("이 회로의 코드는 아직 빌드되지 않았습니다. PC 화면에서 열어 빌드하세요."));
        return;
      }
      let bytes: ArrayBuffer | null = null;
      if (fw.data) bytes = fromBase64(fw.data).buffer as ArrayBuffer;
      else if (fw.example) {
        bytes = await fetch(`./examples/${fw.example}`).then((r) => (r.ok ? r.arrayBuffer() : null), () => null);
        if (mine !== gen.current) return;
      }
      if (!bytes) {
        setError(t("펌웨어를 받지 못했습니다. 인터넷 연결을 확인하고 다시 여세요."));
        return;
      }
      runWhenLoaded.current = true;
      load(fw.name, bytes, fw.example);
    },
    [load, unload],
  );

  useEffect(() => {
    if (loadGen === 0 || !runWhenLoaded.current) return;
    runWhenLoaded.current = false;
    run();
  }, [loadGen, run]);

  const openExample = useCallback(
    async (ex: Example) => {
      const mine = ++gen.current;
      const { title } = exampleText(ex);
      const firmware = { name: ex.name, example: ex.file };
      if (!ex.project) return void open({ project: defaultProject(), firmware, notes: [] }, title, ex);
      try {
        const r = await fetch(`./examples/${ex.project}`);
        if (!r.ok) throw new Error(String(r.status));
        const l = parse(await r.text());
        if (mine === gen.current) void open({ ...l, firmware: l.firmware ?? firmware }, title, ex);
      } catch {
        if (mine !== gen.current) return;
        history.replaceState(null, "", location.pathname + location.search);
        setOpened(null);
        setError(t("예제를 받지 못했습니다. 인터넷 연결을 확인하고 다시 고르세요."));
      }
    },
    [open],
  );

  // ------------------------------------------------ the address is the page
  const cameFromList = useRef(false);
  const close = useCallback(() => {
    ++gen.current;
    runWhenLoaded.current = false;
    halt();
    setOpened(null);
  }, [halt]);
  useEffect(() => {
    if (!examples.length) return;
    const read = () => {
      const name = EX.exec(location.hash)?.[1];
      const ex = name && examples.find((e) => e.name === name);
      if (ex) void openExample(ex);
      else if (!findFragment(location.hash)) close();
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, [examples, openExample, close]);
  useEffect(() => {
    const read = () => {
      if (!findFragment(location.hash)) return;
      decodeShare(location.hash, PART_BY_KIND).then(
        (received) => setIncoming({ received }),
        (e: Error) => setIncoming({ error: e.message }),
      );
    };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
  }, []);
  const clearHash = () => history.replaceState(null, "", location.pathname + location.search);
  const back = () => {
    if (cameFromList.current && location.hash) {
      cameFromList.current = false;
      history.back();
    } else {
      clearHash();
      close();
    }
  };

  const project = opened?.project;
  useEffect(() => {
    if (ready && project) setWiring(toCircuit(project));
  }, [ready, project, setWiring]);

  return (
    <div className="mobile">
      <div className="mobile-list" inert={opened !== null}>
        <ExampleGallery
          examples={examples}
          onPick={(file) => {
            const ex = examples.find((e) => e.file === file);
            if (!ex) return;
            cameFromList.current = true;
            location.hash = `ex=${ex.name}`;
          }}
          onClose={noop}
          page={
            <span className="mobile-brand">
              <b>Simucleo</b>
              <LangSelect />
              <button onClick={() => switchView("pc")}>{t("PC 화면")}</button>
            </span>
          }
        />
        <footer className="mobile-foot">
          <Offline />
        </footer>
        {error && !opened && <p className="mobile-error" role="alert">{error}</p>}
      </div>
      {opened && (
        <Bench
          // A fresh screen (tab, tip, view) for each project.
          key={opened.id}
          runner={runner}
          opened={opened}
          error={runner.loadError ? t("로드 실패: {error}", { error: runner.loadError }) : error}
          // Only this one's: a control let go as the screen closes must not write to the next.
          setProject={(f) => setOpened((o) => (o?.id === opened.id ? { ...o, project: f(o.project) } : o))}
          onBack={back}
        />
      )}
      <UpdateBanner running={runner.running} />
      {incoming && (
        <ReceiveDialog
          incoming={incoming}
          current={{ name: "", parts: 0, wires: 0, dirty: false }}
          lessonTitle={null}
          onOpen={() => {
            const r = incoming.received;
            clearHash();
            setIncoming(null);
            if (r) void open(r.loaded, r.loaded.name ?? t("프로젝트"));
          }}
          onCancel={() => {
            clearHash();
            setIncoming(null);
          }}
          onSaveCurrent={noop}
        />
      )}
    </div>
  );
}

/**
 * Keeping the app for offline use downloads every example (tens of MB), so
 * here it waits for a tap; a phone that did it before goes on by itself.
 */
function Offline() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.getRegistration().then((r) => {
      if (!r) return;
      startPwa();
      setOn(true);
    }, noop);
  }, []);
  if (on) return <PwaStatus />;
  return (
    <button
      onClick={() => {
        startPwa();
        setOn(true);
      }}
    >
      {t("⬇ 인터넷 없이 쓰기 (모든 예제 받기, 와이파이 권장)")}
    </button>
  );
}

type Tab = "operate" | "console" | `bt:${string}`;

interface BenchProps {
  runner: Runner;
  opened: Opened;
  error: string | null;
  setProject: (f: (p: Project) => Project) => void;
  onBack: () => void;
}

/** An open circuit: the whole of it on top, what to operate below (beside it when held sideways). */
function Bench({ runner, opened, error, setProject, onBack }: BenchProps) {
  const { project, tryIt } = opened;
  const [tab, setTab] = useState<Tab>("operate");
  const [folded, setFolded] = useState(false);
  const [dark, setDark] = useState(false);
  const [sound, setSound] = useState(false);
  const [fitKey, setFitKey] = useState(1);
  const [uploaded, setUploaded] = useState<UploadedFile[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  /** The big button held down: its part is marked in the circuit. */
  const [held, setHeld] = useState<string | null>(null);
  const ratio = usePerf().ratio;

  const board = project.parts.find((p) => p.kind === "nucleo-f401re");
  const visuals = useMemo(() => partVisuals(runner.frame, board?.id), [runner.frame, board?.id]);
  useBuzzerAudio(visuals, project.parts, sound && runner.running);
  const { press, reset, rotate, running, pause, run } = runner;
  const onAction = useMemo(() => partAction({ press, reset, rotate }), [press, reset, rotate]);
  const onPropChange = (id: string, key: string, value: number) =>
    setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, props: { ...q.props, [key]: value } } : q)) }));

  const hold = (id: string, target: string) => (down: boolean) => {
    press(target, down);
    setHeld(down ? id : null);
  };

  // A phone in the pocket: stop, and go on when it is looked at again.
  const resume = useRef(false);
  useEffect(() => {
    const change = () => {
      if (document.hidden) {
        resume.current = running;
        if (running) pause();
      } else if (resume.current) {
        resume.current = false;
        run();
      }
    };
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, [running, pause, run]);

  const found = operable(project.parts, PART_BY_KIND);
  const { buttons } = found;
  const panels = [...found.panels, ...found.screens];
  // Any other part tapped in the circuit joins them while it is shown.
  const tapped = project.parts.find((p) => p.id === chosen);
  if (tapped && !panels.includes(tapped)) panels.push(tapped);
  const panel = tapped ?? panels[0];
  const f = runner.frame;
  const loaded = runner.firmware !== null;
  const alerts = [error, f?.stopped && `${t("펌웨어가 멈췄습니다.")} ${f.stopped}`, ...opened.notes, ...(f?.circuitWarnings ?? [])].filter(Boolean) as string[];
  const phones = Object.keys(runner.bluetooth).sort();
  const btPart = tab.startsWith("bt:") ? tab.slice(3) : null;
  const tabs: [Tab, string][] = [
    ["operate", t("조작")],
    ["console", t("콘솔")],
    ...phones.map((id): [Tab, string] => [`bt:${id}`, phones.length > 1 ? t("블루투스 {id}", { id }) : t("블루투스")]),
  ];

  return (
    <div className={`bench${folded ? " folded" : tab === "operate" && !panels.length ? " short" : ""}`} data-testid="bench">
      <header>
        <button className="icon" onClick={onBack} aria-label={t("예제 목록으로")}>‹</button>
        <b className="bench-title">{opened.title}</b>
        <button className="icon" onClick={runner.reset} disabled={!loaded} aria-label={t("리셋")}>↺</button>
        <button className="primary run" onClick={() => (running ? pause() : run())} disabled={!loaded}>
          {running ? t("⏸ 일시정지") : t("▶ 실행")}
        </button>
        {tryIt.length > 0 && <Tips tips={tryIt} />}
      </header>

      <div className="bench-circuit">
        <Canvas
          project={project}
          netOf={onlyPin}
          selected={held ?? (tab === "operate" && !folded ? (panel?.id ?? null) : null)}
          onSelect={(id) => {
            const part = project.parts.find((p) => p.id === id);
            if (!part || !enlargeable(part, PART_BY_KIND) || buttons.includes(part)) return;
            setChosen(part.id);
            setTab("operate");
          }}
          onMovePart={noop}
          onAddWire={noop}
          onPropChange={onPropChange}
          onPartAction={onAction}
          visuals={visuals}
          fitKey={fitKey}
          dark={dark}
          operate
        />
        <span className="bench-status" data-testid="bench-status">
          {!runner.ready || (!loaded && !error)
            ? t("불러오는 중…")
            : f
              ? `${(f.timeMs / 1000).toFixed(1)} s${running && ratio !== null ? ` · ${formatRatio(ratio)}` : ""}`
              : ""}
        </span>
        {alerts.length > 0 && (
          <div className="bench-alerts" role="alert">
            {alerts.map((a) => <p key={a}>{a}</p>)}
          </div>
        )}
      </div>

      <section className="bench-panel">
        <nav className="bench-tabs">
          <div className="tab-row">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              className={tab === id && !folded ? "on" : ""}
              aria-pressed={tab === id && !folded}
              onClick={() => {
                setTab(id);
                setFolded(false);
              }}
            >
              {label}
            </button>
          ))}
          </div>
          <div className="bench-tools">
            <button className="icon" onClick={() => setFitKey((k) => k + 1)} aria-label={t("회로 전체 보기")}>⤢</button>
            <button className="icon" onClick={() => setDark(!dark)} aria-pressed={dark} aria-label={dark ? t("불 켜기") : t("불 끄기")}>
              {dark ? "💡" : "🌙"}
            </button>
            <button
              className="icon"
              onClick={() => {
                unlockAudio();
                setSound(!sound);
              }}
              aria-pressed={sound}
              aria-label={sound ? t("소리 끄기") : t("소리 켜기")}
            >
              {sound ? "🔊" : "🔇"}
            </button>
          </div>
          <button className="fold" onClick={() => setFolded(!folded)} aria-expanded={!folded} aria-label={folded ? t("아래 창 펴기") : t("아래 창 접기")}>
            {folded ? "▴" : "▾"}
          </button>
        </nav>
        {!folded && (
          <div className="bench-body">
            {tab === "operate" && (
              <>
                <div className="big-buttons">
                  {buttons.map((p) => (
                    <HoldButton key={p.id} label={p.id} kind={PART_BY_KIND[p.kind].name} onHold={hold(p.id, p.id)} />
                  ))}
                  {board && !opened.noB1 && <HoldButton label="B1" kind={t("보드의 파란 버튼")} blue onHold={hold(board.id, "B1")} />}
                </div>
                {panels.length > 0 && (
                  <>
                    {panels.length > 1 && (
                      <div className="chips" role="group" aria-label={t("조작할 부품")}>
                        {panels.map((p) => (
                          <button key={p.id} className={p.id === panel.id ? "on" : ""} aria-pressed={p.id === panel.id} onClick={() => setChosen(p.id)}>
                            {partLabel(p, panels)}
                          </button>
                        ))}
                      </div>
                    )}
                    <Hints key={`hint-${panel.id}`} hints={touchHints(PART_BY_KIND[panel.kind])} />
                    <Ranges key={`range-${panel.id}`} part={panel} onPropChange={onPropChange} />
                    <Enlarged key={panel.id} part={panel} project={project} visuals={visuals} dark={dark} onPropChange={onPropChange} onAction={onAction} />
                  </>
                )}
              </>
            )}
            {tab === "console" && (
              <Console runner={runner}>
                {opened.files && (
                  <XmodemSend runner={runner} files={opened.files} uploaded={uploaded} onUpload={(f) => setUploaded((u) => [...u.filter((x) => x.name !== f.name), f])} />
                )}
              </Console>
            )}
            {btPart && runner.bluetooth[btPart] && <BtPhone runner={runner} part={btPart} />}
          </div>
        )}
      </section>
    </div>
  );
}

/** A part's name, with its id where the circuit has several of the kind. */
function partLabel(p: PlacedPart, all: PlacedPart[]): string {
  const name = PART_BY_KIND[p.kind].name;
  return all.filter((q) => q.kind === p.kind).length > 1 ? `${name} · ${p.id}` : name;
}

/** What to try, one at a time. */
function Tips({ tips }: { tips: Tip[] }) {
  const [i, setI] = useState(0);
  return (
    <button className="tip" data-testid="tip" onClick={() => setI((i + 1) % tips.length)} disabled={tips.length < 2}>
      <b>{t("해 보기")}{tips.length > 1 && ` ${i + 1}/${tips.length}`}</b> <span>{tips[i].pc && <em>{t("PC 화면에서")}</em>} {tips[i].text}</span>
      {tips.length > 1 && <i aria-hidden="true">›</i>}
    </button>
  );
}

/** How to work the enlarged part: two lines, all of it when tapped. */
function Hints({ hints }: { hints: string[] }) {
  const [all, setAll] = useState(false);
  if (!hints.length) return null;
  return (
    <p className={all ? "touch-hint all" : "touch-hint"} data-testid="touch-hint" onClick={() => setAll(!all)}>
      {hints.join(" ")}
    </p>
  );
}

/** The part's quantities as plain sliders: the only way for some parts, the exact one for the others (folded). */
function Ranges({ part, onPropChange }: { part: PlacedPart; onPropChange: (id: string, key: string, value: number) => void }) {
  const def = PART_BY_KIND[part.kind];
  /** The value a touch began at: put back when the touch turns out to scroll the panel. */
  const before = useRef<number | null>(null);
  if (!def.ranges) return null;
  const sliders = Object.entries(def.ranges).map(([key, r]) => {
    const value = Number(part.props[key] ?? def.props?.[key] ?? r.min);
    // A log scale runs over 0–1000 steps, as in the inspector.
    const pos = r.log ? (Math.log(Math.max(value, r.min) / r.min) / Math.log(r.max / r.min)) * 1000 : value;
    return (
      <label key={key} className="range">
        <span>{r.label}</span>
        <input
          type="range"
          min={r.log ? 0 : r.min}
          max={r.log ? 1000 : r.max}
          step={r.log ? 1 : r.step}
          value={pos}
          onPointerDown={() => (before.current = value)}
          onPointerCancel={() => before.current !== null && onPropChange(part.id, key, before.current)}
          onChange={(e) => {
            const v = Number(e.target.value);
            onPropChange(part.id, key, r.log ? Number((r.min * (r.max / r.min) ** (v / 1000)).toPrecision(3)) : v);
          }}
        />
        <b>{value} {r.unit}</b>
      </label>
    );
  });
  // Holding a sensor warms it a little: that alone does not reach every value.
  if (Object.values(def.controls ?? {}).every((c) => c.holdOnly)) return <div className="ranges">{sliders}</div>;
  return (
    <details className="ranges">
      <summary>{t("값을 정확히 맞추기")}</summary>
      {sliders}
    </details>
  );
}

/** One part alone, as large as the space allows: its controls fit a finger. */
function Enlarged({ part, project, visuals, dark, onPropChange, onAction }: {
  part: PlacedPart;
  project: Project;
  visuals: Record<string, VisualState>;
  dark: boolean;
  onPropChange: (id: string, key: string, value: number) => void;
  onAction: (part: string, action: string, down: boolean) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number>();
  // Small keys: high enough for a finger each (the panel then scrolls).
  useEffect(() => {
    const el = box.current!;
    const def = PART_BY_KIND[part.kind];
    const sizes = [...el.querySelectorAll<SVGGraphicsElement>("[data-drag], [data-action]")].map((k) => {
      const b = k.getBBox();
      return Math.min(b.width, b.height);
    });
    const smallest = Math.min(...sizes.filter((s) => s > 0));
    if (!Number.isFinite(smallest)) return;
    // No higher than the width allows: that would only add empty room.
    setHeight(Math.min(440, ((def.h + 3) * PITCH * KEY_PX) / smallest, (el.clientWidth * (def.h + 3)) / (def.w + 2)));
  }, [part.kind]);
  const alone = useMemo(() => ({ ...project, parts: [part], wires: [] }), [project, part]);
  return (
    <div ref={box} className="enlarged" data-testid="enlarged" data-part={part.id} style={{ minHeight: height }}>
      <Canvas
        project={alone}
        netOf={onlyPin}
        selected={null}
        onSelect={noop}
        onMovePart={noop}
        onAddWire={noop}
        onPropChange={onPropChange}
        onPartAction={onAction}
        visuals={visuals}
        fitKey={1}
        dark={dark}
        operate
        still
      />
    </div>
  );
}

/** A button held for as long as the finger (or the space bar) is down. */
function HoldButton({ label, kind, blue, onHold }: { label: ReactNode; kind: string; blue?: boolean; onHold: (down: boolean) => void }) {
  const [down, setDown] = useState(false);
  const held = useRef(false);
  const latest = useRef(onHold);
  latest.current = onHold;
  const set = (v: boolean) => {
    if (held.current === v) return;
    held.current = v;
    setDown(v);
    latest.current(v);
  };
  // Gone while held (another tab): let go.
  useEffect(() => () => {
    if (held.current) latest.current(false);
    held.current = false;
  }, []);
  return (
    <button
      className={`hold${down ? " down" : ""}${blue ? " blue" : ""}`}
      onPointerDown={(e) => {
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          // Not a live pointer (a synthetic event).
        }
        set(true);
      }}
      onPointerUp={() => set(false)}
      onPointerCancel={() => set(false)}
      onLostPointerCapture={() => set(false)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => (e.key === " " || e.key === "Enter") && set(true)}
      onKeyUp={() => set(false)}
      onBlur={() => set(false)}
    >
      <b>{label}</b>
      <span>{kind}</span>
    </button>
  );
}
