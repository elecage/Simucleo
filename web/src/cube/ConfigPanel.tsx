// The configuration tool's window (M36), "⚙ 설정(.ioc)": pinout (LQFP64
// package and a list), clock tree, peripheral forms and a code generation
// preview, like STM32CubeMX's. It floats over the canvas (position: fixed),
// so the toolbar and the circuit never move. It edits a draft of the
// configuration; "코드 생성" writes the files into the code tab's project,
// keeping the USER CODE regions.
import { Back } from "../phone/back.ts";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CodeProject } from "../code/project.ts";
import { AHB_DIVS, APB_DIVS, computeClock, HSE_HZ, HSI_HZ, PLLP_VALUES, type ClockConfig, type ClockIssue } from "./clock.ts";
import {
  ADC_INJECTED_TRIGGERS,
  ADC_INTERNAL,
  ADC_TRIGGERS,
  assignPin,
  captureInputs,
  clone,
  defaultCapture,
  defaultChannel,
  defaultEncoder,
  disablePeripheralWithPins,
  enablePeripheralWithPins,
  hasErrors,
  I2CS,
  labelMacro,
  nucleoDefaults,
  peripherals,
  pwmInfo,
  SPIS,
  timChannels,
  TIMS,
  USARTS,
  usedIrqs,
  validate,
  type CubeConfig,
  type Issue,
  type PinConfig,
  hasEncoder,
  hasEtr,
  isOutput,
  iwdgMs,
  setDma,
  setSpi,
  setRtcClock,
  setTimChannel,
  SYSTEM_PERIPHERALS,
  type AdcRank,
  type AdcTrigger,
  type DmaConfig,
  type OcMode,
  type TimCapture,
  type TimChannel,
  type TimEncoder,
  wwdgMs,
  hasSlave,
  hasTrgo,
  bestPllI2s,
  dmaChoices,
  hasSignal,
  i2sRate,
  I2SS,
  sdioHz,
  setI2s,
  setSdio,
  setSignal,
  setUsb,
  USB,
  type I2sConfig,
  type I2sName,
  internalClock,
  itrSource,
  setTimSync,
  type SpiConfig,
  timInputs,
  maxPreempt,
  maxSub,
  nvicGroup,
  setNvicGroup,
  tickPriority,
  type NvicGroup,
  type EtrDivider,
  type SlaveMode,
  type TimName,
  type TimSlave,
  type Trgo,
  type TriggerSource,
} from "./config.ts";
import { DMA_REQUESTS } from "./dma.ts";
import { adcPin, boardNames, IO_PINS, ONBOARD, PACKAGE_PINS, peripheralOf, irqsOf, pinsFor, signalChoices, type PackagePin } from "./mcu.ts";
import { exportIoc, parseIoc } from "./ioc.ts";
import { DEFAULT_PACK, PACKS } from "./packs.ts";
import { applyRegeneration, newCubeProject, planRegeneration, projectConfig, type FileChange } from "./tree.ts";
import { diffLines, diffStats, foldDiff } from "./diff.ts";
import { wiringCheck, type WiredPins } from "./wiring.ts";
import { download } from "../editor/project.ts";
import { t } from "../i18n/index.ts";
import { ConfirmBox } from "../phone/ConfirmButton.tsx";
import "./cube.css";

export interface ConfigPanelProps {
  /** The project's code: a configuration-tool project is edited, anything else replaced. */
  code: CodeProject | undefined;
  /** Start from these settings (a new project) instead of the project's .ioc. */
  start?: CubeConfig;
  onApply: (p: CodeProject) => void;
  onClose: () => void;
  /** MCU pin → parts wired to it on the canvas (배선 대조). */
  wired?: WiredPins;
  /** Messages to show first (what an import left out). */
  notes?: string[];
  /** The phone screen: the pins as a list, questions on the page itself, closed once the code is made. */
  phone?: boolean;
}

type Tab = "pins" | "clock" | "peripherals" | "code";

const mhz = (hz: number) => `${+(hz / 1e6).toFixed(3)} MHz`;

export default function ConfigPanel({ code, start, onApply, onClose, wired, notes: notes0 = [], phone }: ConfigPanelProps) {
  const isCube = code?.template === "cube";
  const initial = useMemo(() => {
    if (start) return { config: clone(start), warnings: [] as string[] };
    if (isCube) return projectConfig(code!);
    return { config: nucleoDefaults(), warnings: [] as string[] };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [cfg, setCfg] = useState<CubeConfig>(() => ({ ...initial.config, drivers: initial.config.drivers || DEFAULT_PACK.id }));
  const [saved, setSaved] = useState(() => JSON.stringify(cfg));
  const [notes, setNotes] = useState<string[]>([...notes0, ...initial.warnings]);
  const [tab, setTab] = useState<Tab>("pins");
  const [done, setDone] = useState<string | null>(null);
  const tree = useMemo(() => computeClock(cfg.clock), [cfg.clock]);
  const issues = useMemo(() => validate(cfg, tree), [cfg, tree]);
  const wiring = useMemo(() => (wired ? wiringCheck(cfg, wired) : []), [cfg, wired]);
  const errors = issues.filter((i) => i.severity === "error").length;
  const warns = issues.length - errors;
  const dirty = JSON.stringify(cfg) !== saved || !isCube;
  const iocInput = useRef<HTMLInputElement>(null);

  const update = (f: (c: CubeConfig) => CubeConfig | void) =>
    setCfg((c0) => {
      const c = clone(c0);
      return f(c) ?? c;
    });

  const [asking, setAsking] = useState<{ question: string; yes: string; go: () => void } | null>(null);
  const ask = (question: string, yes: string, go: () => void) => {
    if (phone) setAsking({ question, yes, go });
    else if (window.confirm(question)) go();
  };

  const close = () => {
    if (isCube && JSON.stringify(cfg) !== saved) ask(t("설정을 바꾸고 아직 코드를 생성하지 않았습니다. 바꾼 설정을 버리고 닫을까요?"), t("버리고 닫기"), onClose);
    else onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target instanceof HTMLInputElement)) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const generateNow = () => {
    if (hasErrors(issues)) return;
    const make = (next: CodeProject) => {
      onApply(next);
      if (phone) return onClose();
      setSaved(JSON.stringify(cfg));
      setDone(t("코드를 생성했습니다 ({time}). 코드 탭에서 ▶ 빌드하세요.", { time: new Date().toLocaleTimeString() }));
    };
    if (isCube) make(applyRegeneration(code!, cfg));
    else if (code) ask(t("지금 코드 탭의 코드를 설정 도구 프로젝트로 바꿉니다(회로는 그대로). 계속할까요?"), t("바꾸기"), () => make(newCubeProject(cfg)));
    else make(newCubeProject(cfg));
  };

  const loadIoc = async (f: File) => {
    const r = parseIoc(await f.text());
    setCfg({ ...r.config, drivers: r.config.drivers || DEFAULT_PACK.id });
    setNotes([t("{name|을/를} 불러왔습니다.", { name: f.name }), ...r.warnings]);
    setTab("pins");
  };

  const project = (
    <>
        <label className="cube-name">
          {t("프로젝트")}{" "}
          <input aria-label={t("CubeIDE 프로젝트 이름")} value={cfg.projectName} onChange={(e) => update((c) => void (c.projectName = e.target.value))} size={14} />
        </label>
        <label>
          {t("드라이버")}{" "}
          <select aria-label={t("STM32CubeF4 버전")} value={cfg.drivers} onChange={(e) => update((c) => void (c.drivers = e.target.value))}>
            {PACKS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
    </>
  );
  const iocFiles = (
    <>
        <button onClick={() => iocInput.current?.click()} title={t("CubeMX .ioc 파일을 읽어 이 설정으로")}>
          {t(".ioc 불러오기")}
        </button>
        <input ref={iocInput} type="file" accept={phone ? undefined : ".ioc"} hidden data-testid="ioc-input" onChange={(e) => e.target.files?.[0] && void loadIoc(e.target.files[0])} />
        <button onClick={() => download(`${cfg.projectName || "simucleo"}.ioc`, new Blob([exportIoc(cfg)], { type: "text/plain" }))}>{t(".ioc 내보내기")}</button>
    </>
  );

  return (
    <div className={phone ? "cube-panel phone" : "cube-panel"} data-testid="config-panel" role="dialog" aria-label={t("설정 도구")}>
      <div className="cube-bar">
        <b>{phone ? t("⚙ 설정") : t("⚙ 설정 (.ioc)")}</b>
        {!phone && project}
        <span className={errors ? "cube-count bad" : warns ? "cube-count warn" : "cube-count ok"} data-testid="config-status">
          {errors ? t("오류 {n}", { n: errors }) : t("오류 없음")}
          {warns ? t(" · 경고 {n}", { n: warns }) : ""}
        </span>
        <span className="cube-spacer" />
        {!phone && iocFiles}
        <button className="primary" onClick={() => setTab("code")} title={t("바뀔 코드를 보고 생성합니다")}>
          {t("코드 생성…")}
        </button>
        <button onClick={close} aria-label={t("설정 도구 닫기")}>
          ✕
        </button>
      </div>
      <nav className="cube-tabs" role="tablist">
        {(
          [
            ["pins", t("핀 배치")],
            ["clock", t("클럭")],
            ["peripherals", t("주변장치")],
            ["code", t("코드 생성")],
          ] as [Tab, string][]
        ).map(([id, name]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "on" : ""} onClick={() => setTab(id)}>
            {name}
            {id === "clock" && tree.issues.some((i) => i.severity === "error") ? " ⚠" : ""}
          </button>
        ))}
      </nav>
      <div className="cube-body">
        {tab === "pins" && <PinTab cfg={cfg} setCfg={setCfg} issues={issues} wired={wired} phone={phone} />}
        {tab === "clock" && <ClockTab cfg={cfg} update={update} issues={tree.issues} />}
        {tab === "peripherals" && <PeripheralTab cfg={cfg} setCfg={setCfg} update={update} />}
        {tab === "code" && phone && (
          <div className="cube-files-bar">
            {project}
            {iocFiles}
          </div>
        )}
        {tab === "code" && <CodeTab code={code} cfg={cfg} canGenerate={!hasErrors(issues)} generate={generateNow} done={done} dirty={dirty} />}
      </div>
      <Problems issues={issues} wiring={wiring} notes={notes} onNotes={() => setNotes([])} />
      {phone && <Back to={close} />}
      {asking && (
        <ConfirmBox
          {...asking}
          onYes={() => {
            setAsking(null);
            asking.go();
          }}
          onNo={() => setAsking(null)}
        />
      )}
    </div>
  );
}

function Problems({ issues, wiring, notes, onNotes }: { issues: Issue[]; wiring: { pin: string; message: string }[]; notes: string[]; onNotes: () => void }) {
  if (!issues.length && !wiring.length && !notes.length) return <div className="cube-problems empty">{t("문제 없음")}</div>;
  return (
    <div className="cube-problems" data-testid="config-problems">
      <ul>
        {issues.map((i, k) => (
          <li key={`i${k}`} className={i.severity === "error" ? "p-error" : "p-warning"} data-where={i.where}>
            <b>{i.severity === "error" ? t("오류") : t("경고")}</b> {i.message}
          </li>
        ))}
        {wiring.map((w, k) => (
          <li key={`w${k}`} className="p-wiring" data-pin={w.pin}>
            <b>{t("배선 대조")}</b> {w.message}
          </li>
        ))}
        {notes.map((n, k) => (
          <li key={`n${k}`} className="p-note">
            <b>{t("알림")}</b> {n}
          </li>
        ))}
      </ul>
      {notes.length > 0 && (
        <button className="cube-dismiss" onClick={onNotes}>
          {t("알림 지우기")}
        </button>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ pins

const SIGNAL_LABEL: Record<string, string> = { GPIO_Input: t("GPIO 입력"), GPIO_Output: t("GPIO 출력"), GPIO_Analog: t("아날로그") };
const signalText = (s: string) => SIGNAL_LABEL[s] ?? (/^GPXTI(\d+)$/.test(s) ? `EXTI${s.slice(5)}` : s);

function pinClass(pin: PackagePin, cfg: CubeConfig, issues: Issue[]): string {
  if (pin.kind !== "io") return `pkg-pin ${pin.kind}`;
  const v = cfg.pins[pin.name];
  const bad = issues.filter((i) => i.where.split(", ").includes(pin.name));
  if (bad.some((i) => i.severity === "error")) return "pkg-pin io bad";
  if (!v) return "pkg-pin io";
  if (bad.length) return "pkg-pin io warn";
  return /^(SYS_|RCC_)/.test(v.signal) ? "pkg-pin io fixed" : "pkg-pin io set";
}

/** Pin `n` (1–64) of the LQFP64: position of its lead, and which side. */
function leadAt(n: number): { x: number; y: number; side: "l" | "b" | "r" | "t" } {
  const B0 = 120;
  const B1 = 360;
  const step = (B1 - B0 - 24) / 15;
  const i = (n - 1) % 16;
  const along = B0 + 12 + i * step;
  if (n <= 16) return { x: B0, y: along, side: "l" };
  if (n <= 32) return { x: along, y: B1, side: "b" };
  if (n <= 48) return { x: B1, y: B1 - (along - B0), side: "r" };
  return { x: B1 - (along - B0), y: B0, side: "t" };
}

function PackageView({ cfg, issues, selected, onPick }: { cfg: CubeConfig; issues: Issue[]; selected: string | null; onPick: (pin: string, at: { x: number; y: number }) => void }) {
  const L = 16;
  return (
    <svg className="pkg" viewBox="0 0 480 480" role="img" aria-label={t("STM32F401RETx LQFP64 핀 배치")}>
      <rect x={120} y={120} width={240} height={240} rx={6} className="pkg-body" />
      <circle cx={136} cy={136} r={5} className="pkg-dot" />
      <text x={240} y={232} className="pkg-name">
        STM32F401RETx
      </text>
      <text x={240} y={252} className="pkg-sub">
        LQFP64
      </text>
      {PACKAGE_PINS.map((p) => {
        const a = leadAt(p.number);
        const horiz = a.side === "l" || a.side === "r";
        const dx = a.side === "l" ? -L : a.side === "r" ? 0 : -4;
        const dy = a.side === "t" ? -L : a.side === "b" ? 0 : -4;
        const v = cfg.pins[p.name];
        const txt = v ? (v.label ? labelMacro(v.label) : signalText(v.signal)) : "";
        const out = a.side === "l" ? -L - 3 : a.side === "r" ? L + 3 : a.side === "t" ? -L - 3 : L + 3;
        const tx = horiz ? a.x + out : a.x;
        const ty = horiz ? a.y : a.y + out;
        const rot = horiz ? 0 : -90;
        const anchor = a.side === "l" || a.side === "b" ? "end" : "start";
        const pick = (e: React.MouseEvent) => {
          if (p.kind !== "io") return;
          const r = (e.currentTarget as SVGElement).ownerSVGElement!.getBoundingClientRect();
          onPick(p.name, { x: e.clientX - r.left, y: e.clientY - r.top });
        };
        return (
          <g key={p.number} className={pinClass(p, cfg, issues) + (selected === p.name ? " sel" : "")} data-pin={p.kind === "io" ? p.name : undefined} onClick={pick}>
            <title>{`${p.number}: ${p.name}${v ? ` — ${v.signal}${v.label ? ` (${v.label})` : ""}` : ""}${boardNames(p.name).length ? ` · ${boardNames(p.name).join(" · ")}` : ""}${ONBOARD[p.name] ? ` · ${ONBOARD[p.name]}` : ""}`}</title>
            <rect x={a.x + dx} y={a.y + dy} width={horiz ? L : 8} height={horiz ? 8 : L} />
            <text
              className="pkg-pin-name"
              transform={`translate(${horiz ? a.x + (a.side === "l" ? 3 : -3) : a.x} ${horiz ? a.y : a.y + (a.side === "t" ? 3 : -3)}) rotate(${rot})`}
              textAnchor={a.side === "l" || a.side === "b" ? "start" : "end"}
              dominantBaseline="central"
            >
              {p.name}
            </text>
            {txt && (
              <text className="pkg-pin-sig" transform={`translate(${tx} ${ty}) rotate(${rot})`} textAnchor={anchor} dominantBaseline="central">
                {txt}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

function PinTab({ cfg, setCfg, issues, wired, phone }: { phone?: boolean; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; issues: Issue[]; wired?: WiredPins }) {
  const [sel, setSel] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ pin: string; x: number; y: number } | null>(null);
  const [view, setView] = useState<"package" | "list">(phone ? "list" : "package");
  const [filter, setFilter] = useState<"all" | "used">("all");
  const [find, setFind] = useState("");
  const shown = (p: PackagePin) => {
    if (p.kind !== "io" || (filter === "used" && !cfg.pins[p.name])) return false;
    const q = find.trim().toUpperCase();
    // `D7` is the pin printed so, not D7 of another name too.
    return !q || p.name.startsWith(q) || boardNames(p.name).some((n) => n.toUpperCase().split(/\W+/).includes(q));
  };
  const assign = (pin: string, signal: string | null) => {
    setCfg(assignPin(cfg, pin, signal));
    setMenu(null);
    setSel(pin);
  };
  return (
    <div className="cube-pins">
      <div className="cube-pins-left">
        {!phone && <div className="cube-seg">
          <button aria-pressed={view === "package"} onClick={() => setView("package")}>
            {t("패키지")}
          </button>
          <button aria-pressed={view === "list"} onClick={() => setView("list")}>
            {t("목록")}
          </button>
        </div>}
        {view === "package" ? (
          <div className="pkg-wrap" onClick={(e) => e.target === e.currentTarget && setMenu(null)}>
            <PackageView
              cfg={cfg}
              issues={issues}
              selected={sel}
              onPick={(pin, at) => {
                setSel(pin);
                setMenu({ pin, ...at });
              }}
            />
            {menu && (
              <div className="pin-menu" style={{ left: Math.min(menu.x, 330), top: Math.min(menu.y, 300) }} data-testid="pin-menu" role="menu" aria-label={t("{pin} 신호", { pin: menu.pin })}>
                <div className="pin-menu-title">
                  {menu.pin} {boardNames(menu.pin).join(" · ")}
                </div>
                <button role="menuitem" onClick={() => assign(menu.pin, null)} data-signal="">
                  {t("Reset_State (해제)")}
                </button>
                {signalChoices(menu.pin).map((s) => (
                  <button
                    role="menuitem"
                    key={s.signal}
                    data-signal={s.signal}
                    className={cfg.pins[menu.pin]?.signal === s.signal ? "on" : ""}
                    disabled={s.kind === "rcc" && !/^RCC_OSC_/.test(s.signal)}
                    onClick={() => assign(menu.pin, s.signal)}
                    title={s.unsupported ? t("코드 생성은 아직 지원하지 않습니다(설정만 저장)") : undefined}
                  >
                    {s.signal}
                    {s.unsupported ? t(" (미지원)") : ""}
                  </button>
                ))}
                <button className="pin-menu-x" onClick={() => setMenu(null)} aria-label={t("닫기")}>
                  ✕
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="pin-list">
            <label>
              <input type="checkbox" checked={filter === "used"} onChange={(e) => setFilter(e.target.checked ? "used" : "all")} /> {t("쓰는 핀만")}
            </label>
            {phone && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={t("핀 찾기 (예: PA5, D13)")} aria-label={t("핀 찾기")} />}
            <table>
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t("핀")}</th>
                  <th>{t("보드")}</th>
                  <th>{t("신호")}</th>
                  <th>{t("라벨")}</th>
                </tr>
              </thead>
              <tbody>
                {PACKAGE_PINS.filter(shown).map((p) => (
                  <tr key={p.name} className={sel === p.name ? "sel" : ""} onClick={(e) => setSel(phone && sel === p.name && !(e.target instanceof HTMLSelectElement) ? null : p.name)} data-row={p.name}>
                    <td>{p.number}</td>
                    <td>{p.name}</td>
                    <td className="dim">{boardNames(p.name).join(" ")}</td>
                    <td>
                      <select aria-label={t("{pin} 신호", { pin: p.name })} value={cfg.pins[p.name]?.signal ?? ""} onChange={(e) => assign(p.name, e.target.value || null)}>
                        <option value="">—</option>
                        {signalChoices(p.name).map((s) => (
                          <option key={s.signal} value={s.signal}>
                            {s.signal}
                            {s.unsupported ? t(" (미지원)") : ""}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>{cfg.pins[p.name]?.label ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {(sel || !phone) && <div className="cube-pins-right">{sel ? <PinEditor pin={sel} cfg={cfg} setCfg={setCfg} wired={wired} /> : <p className="dim">{t("핀을 누르면 신호를 고르고 설정합니다. 초록은 쓰는 핀, 빨강은 오류.")}</p>}</div>}
    </div>
  );
}

function PinEditor({ pin, cfg, setCfg, wired }: { pin: string; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; wired?: WiredPins }) {
  const v = cfg.pins[pin];
  const set = (patch: Partial<PinConfig>) => {
    const c = clone(cfg);
    c.pins[pin] = { ...c.pins[pin], ...patch };
    if (patch.label === "") delete c.pins[pin].label;
    setCfg(c);
  };
  const n = PACKAGE_PINS.find((p) => p.name === pin)!.number;
  const parts = wired?.[pin]?.filter((p) => p.kind !== "resistor") ?? [];
  return (
    <div className="pin-editor" data-testid="pin-editor" data-editing={pin}>
      <h4>
        {pin} <span className="dim">{t("(핀 {n})", { n })}</span>
      </h4>
      <p className="dim">
        {[...boardNames(pin), ONBOARD[pin]].filter(Boolean).join(" · ") || t("보드 헤더에 없음")}
        {parts.length ? t(" · 회로: {parts}", { parts: parts.map((p) => `${p.name}(${p.part}.${p.pin})`).join(", ") }) : ""}
      </p>
      <label>
        {t("신호")}{" "}
        <select aria-label={t("{pin} 신호 고르기", { pin })} value={v?.signal ?? ""} onChange={(e) => setCfg(assignPin(cfg, pin, e.target.value || null))}>
          <option value="">{t("Reset_State (해제)")}</option>
          {signalChoices(pin).map((s) => (
            <option key={s.signal} value={s.signal}>
              {s.signal}
              {s.unsupported ? t(" (미지원)") : ""}
            </option>
          ))}
        </select>
      </label>
      {v && (
        <>
          <label>
            {t("라벨")}{" "}
            <input aria-label={t("{pin} 라벨", { pin })} value={v.label ?? ""} placeholder={t("예: LD2")} onChange={(e) => set({ label: e.target.value })} />
            {v.label && <span className="dim"> → {labelMacro(v.label)}_Pin</span>}
          </label>
          {/^GPIO_(Input|Output)$|^GPXTI/.test(v.signal) && (
            <label>
              {t("풀업/풀다운")}{" "}
              <select aria-label={t("{pin} 풀업", { pin })} value={v.pull ?? "none"} onChange={(e) => set({ pull: e.target.value as PinConfig["pull"] })}>
                <option value="none">{t("없음")}</option>
                <option value="up">{t("풀업")}</option>
                <option value="down">{t("풀다운")}</option>
              </select>
            </label>
          )}
          {v.signal === "GPIO_Output" && (
            <>
              <label>
                {t("처음 출력")}{" "}
                <select aria-label={t("{pin} 처음 출력", { pin })} value={v.high ? "1" : "0"} onChange={(e) => set({ high: e.target.value === "1" })}>
                  <option value="0">Low</option>
                  <option value="1">High</option>
                </select>
              </label>
              <label>
                {t("출력 방식")}{" "}
                <select aria-label={t("{pin} 출력 방식", { pin })} value={v.openDrain ? "od" : "pp"} onChange={(e) => set({ openDrain: e.target.value === "od" })}>
                  <option value="pp">{t("푸시풀")}</option>
                  <option value="od">{t("오픈 드레인")}</option>
                </select>
              </label>
            </>
          )}
          {(v.signal === "GPIO_Output" || /^(USART|SPI|I2C|I2S|SDIO|USB_OTG_FS_D|TIM)/.test(v.signal)) && (
            <label>
              {t("속도")}{" "}
              <select aria-label={t("{pin} 속도", { pin })} value={v.speed ?? (/^TIM|^GPIO|^I2S/.test(v.signal) ? "low" : "very_high")} onChange={(e) => set({ speed: e.target.value as PinConfig["speed"] })}>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
                <option value="very_high">Very High</option>
              </select>
            </label>
          )}
          {/^GPXTI/.test(v.signal) && (
            <label>
              {t("인터럽트")}{" "}
              <select aria-label={t("{pin} 에지", { pin })} value={v.edge ?? "rising"} onChange={(e) => set({ edge: e.target.value as PinConfig["edge"] })}>
                <option value="rising">{t("상승 에지")}</option>
                <option value="falling">{t("하강 에지")}</option>
                <option value="both">{t("양쪽 에지")}</option>
              </select>
            </label>
          )}
          {peripheralOf(v.signal) && <p className="dim">{t("{p}의 설정은 주변장치 탭에서.", { p: peripheralOf(v.signal)! })}</p>}
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ clock

function ClockTab({ cfg, update, issues }: { cfg: CubeConfig; update: (f: (c: CubeConfig) => void) => void; issues: ClockIssue[] }) {
  const k = cfg.clock;
  const ck = computeClock(k);
  const bad = (n: ClockIssue["node"]) =>
    issues.find((i) => i.node === n && i.severity === "error") ?? issues.find((i) => i.node === n) ?? (n === "pllP" && k.sysclk === "PLL" ? issues.find((i) => i.node === "sysclk") : undefined);
  const box = (node: ClockIssue["node"] | null, title: string, value: ReactNode, children?: ReactNode) => {
    const b = node ? bad(node) : undefined;
    return (
      <div className={`ck-box${b ? (b.severity === "error" ? " bad" : " warn") : ""}`} data-node={node ?? undefined} title={b?.message}>
        <div className="ck-title">{title}</div>
        <div className="ck-val">{value}</div>
        {children}
      </div>
    );
  };
  const set = (f: (c: ClockConfig) => void) => update((c) => void f(c.clock));
  const num = (label: string, v: number, min: number, max: number, f: (n: number) => void) => (
    <input aria-label={label} type="number" min={min} max={max} value={v} onChange={(e) => f(Number(e.target.value))} />
  );
  return (
    <div className="ck">
      <div className="ck-row">
        <div className="ck-col">
          {box(null, "HSI", mhz(HSI_HZ), <span className="dim">{t("내부 RC")}</span>)}
          {box(
            "hse",
            "HSE",
            k.hse === "off" ? t("꺼짐") : mhz(HSE_HZ),
            <select aria-label="HSE" value={k.hse} onChange={(e) => update((c) => {
              c.clock.hse = e.target.value as ClockConfig["hse"];
              // HSE takes PH0/PH1 (OSC_IN/OSC_OUT), as in CubeMX's RCC mode.
              if (c.clock.hse === "off") for (const q of ["PH0", "PH1"]) { if (/^RCC_OSC_/.test(c.pins[q]?.signal ?? "")) delete c.pins[q]; }
              else { c.pins.PH0 = { signal: "RCC_OSC_IN" }; c.pins.PH1 = { signal: "RCC_OSC_OUT" }; }
            })}>
              <option value="off">{t("끄기")}</option>
              <option value="bypass">{t("바이패스 (ST-LINK 8 MHz)")}</option>
              <option value="crystal">{t("크리스털")}</option>
            </select>,
          )}
        </div>
        <span className="ck-arrow">→</span>
        <div className="ck-col">
          {box(
            null,
            t("PLL 소스"),
            k.pllSource,
            <select aria-label={t("PLL 소스")} value={k.pllSource} onChange={(e) => set((c) => void (c.pllSource = e.target.value as ClockConfig["pllSource"]))}>
              <option value="HSI">HSI</option>
              <option value="HSE">HSE</option>
            </select>,
          )}
          <label className="ck-check">
            <input type="checkbox" checked={k.pllOn} onChange={(e) => set((c) => void (c.pllOn = e.target.checked))} /> {t("PLL 켜기")}
          </label>
        </div>
        <span className="ck-arrow">→</span>
        {box("pllM", "÷ M", <>{num("PLLM", k.pllM, 2, 63, (n) => set((c) => void (c.pllM = n)))}</>)}
        <span className="ck-arrow">→</span>
        {box("vcoIn", t("VCO 입력"), mhz(ck.vcoIn), <span className="dim">0.95–2.1 MHz</span>)}
        <span className="ck-arrow">→</span>
        {box("pllN", "× N", <>{num("PLLN", k.pllN, 50, 432, (n) => set((c) => void (c.pllN = n)))}</>)}
        <span className="ck-arrow">→</span>
        {box("vcoOut", t("VCO 출력"), mhz(ck.vcoOut), <span className="dim">192–432 MHz</span>)}
        <span className="ck-arrow">→</span>
        <div className="ck-col">
          {box(
            "pllP",
            "÷ P → PLLCLK",
            mhz(ck.pllP),
            <select aria-label="PLLP" value={k.pllP} onChange={(e) => set((c) => void (c.pllP = Number(e.target.value)))}>
              {PLLP_VALUES.map((p) => (
                <option key={p} value={p}>
                  /{p}
                </option>
              ))}
            </select>,
          )}
          {box(
            k.usb48 ? "usb" : "pllQ",
            "÷ Q → 48 MHz",
            mhz(ck.pllQ),
            <>
              {num("PLLQ", k.pllQ, 2, 15, (n) => set((c) => void (c.pllQ = n)))}
              <label className="ck-check">
                <input type="checkbox" checked={k.usb48} onChange={(e) => set((c) => void (c.usb48 = e.target.checked))} /> {t("USB 48 MHz 확인")}
              </label>
            </>,
          )}
        </div>
      </div>
      {k.i2sN !== undefined && (
        <div className="ck-row">
          {box(null, "PLLI2S", mhz(ck.vcoIn), <span className="dim">{t("주 PLL의 소스 ÷ M을 함께 사용")}</span>)}
          <span className="ck-arrow">→</span>
          {box("i2sN", "× N", <>{num("PLLI2SN", k.i2sN, 50, 432, (n) => set((c) => void (c.i2sN = n)))}</>)}
          <span className="ck-arrow">→</span>
          {box("i2sVco", t("VCO 출력"), mhz(ck.i2sVco), <span className="dim">192–432 MHz</span>)}
          <span className="ck-arrow">→</span>
          {box("i2sR", "÷ R", <>{num("PLLI2SR", k.i2sR ?? 2, 2, 7, (n) => set((c) => void (c.i2sR = n)))}</>)}
          <span className="ck-arrow">→</span>
          {box("i2s", t("I2S 클럭 (최대 192)"), mhz(ck.i2s))}
        </div>
      )}
      <div className="ck-row">
        {box(
          "sysclk",
          t("SYSCLK 선택"),
          mhz(ck.sysclk),
          <div className="ck-radio" role="radiogroup" aria-label={t("SYSCLK 소스")}>
            {(["HSI", "HSE", "PLL"] as const).map((s) => (
              <label key={s}>
                <input type="radio" name="sysclk" checked={k.sysclk === s} onChange={() => set((c) => void (c.sysclk = s))} /> {s === "PLL" ? "PLLCLK" : s}
              </label>
            ))}
          </div>,
        )}
        <span className="ck-arrow">→</span>
        {box(
          "hclk",
          "AHB ÷ → HCLK",
          mhz(ck.hclk),
          <select aria-label={t("AHB 분주")} value={k.ahbDiv} onChange={(e) => set((c) => void (c.ahbDiv = Number(e.target.value)))}>
            {AHB_DIVS.map((d) => (
              <option key={d} value={d}>
                /{d}
              </option>
            ))}
          </select>,
        )}
        <span className="ck-arrow">→</span>
        <div className="ck-col">
          {box(
            "apb1",
            t("APB1 ÷ → PCLK1 (최대 42)"),
            mhz(ck.pclk1),
            <>
              <select aria-label={t("APB1 분주")} value={k.apb1Div} onChange={(e) => set((c) => void (c.apb1Div = Number(e.target.value)))}>
                {APB_DIVS.map((d) => (
                  <option key={d} value={d}>
                    /{d}
                  </option>
                ))}
              </select>
              <span className="dim"> {t("타이머 {f}", { f: mhz(ck.tim1) })}</span>
            </>,
          )}
          {box(
            "apb2",
            t("APB2 ÷ → PCLK2 (최대 84)"),
            mhz(ck.pclk2),
            <>
              <select aria-label={t("APB2 분주")} value={k.apb2Div} onChange={(e) => set((c) => void (c.apb2Div = Number(e.target.value)))}>
                {APB_DIVS.map((d) => (
                  <option key={d} value={d}>
                    /{d}
                  </option>
                ))}
              </select>
              <span className="dim"> {t("타이머 {f}", { f: mhz(ck.tim2) })}</span>
            </>,
          )}
        </div>
        <span className="ck-arrow" />
        <div className="ck-col">
          {box(
            "latency",
            t("플래시 대기"),
            `${ck.latency} WS`,
            <select aria-label={t("플래시 대기")} value={k.latency ?? "auto"} onChange={(e) => set((c) => void (c.latency = e.target.value === "auto" ? null : Number(e.target.value)))}>
              <option value="auto">{t("자동 ({n})", { n: ck.minLatency })}</option>
              {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>,
          )}
          {box(
            null,
            t("전압 스케일"),
            `Scale ${k.vos}`,
            <select aria-label={t("전압 스케일")} value={k.vos} onChange={(e) => set((c) => void (c.vos = Number(e.target.value) as 2 | 3))}>
              <option value={2}>Scale 2 (≤ 84 MHz)</option>
              <option value={3}>Scale 3 (≤ 60 MHz)</option>
            </select>,
          )}
        </div>
      </div>
      <p className="dim">{t("SysTick·Cortex 클럭 = HCLK ({f}). 숫자를 고치면 바로 다시 계산하고, 한도를 넘는 값은 빨간 상자와 아래 목록으로 알려 줍니다.", { f: mhz(ck.hclk) })}</p>
    </div>
  );
}

// ------------------------------------------------------------------ peripherals

const PERI_GROUPS: [string, string[]][] = [
  [t("연결", undefined, "category"), [...USARTS, ...I2CS, ...SPIS, ...I2SS, "SDIO", USB]],
  [t("타이머"), [...TIMS]],
  [t("아날로그"), ["ADC1"]],
  [t("시스템"), ["GPIO", "NVIC", "SYS", ...SYSTEM_PERIPHERALS]],
];

function PeripheralTab({ cfg, setCfg, update }: { cfg: CubeConfig; setCfg: (c: CubeConfig) => void; update: (f: (c: CubeConfig) => void) => void }) {
  const [sel, setSel] = useState<string>(() => peripherals(cfg)[0] ?? "GPIO");
  const on = new Set([...peripherals(cfg), "GPIO", "NVIC", "SYS"]);
  return (
    <div className="cube-peri">
      <nav className="peri-list" aria-label={t("주변장치")}>
        {PERI_GROUPS.map(([g, list]) => (
          <div key={g}>
            <div className="peri-group">{g}</div>
            {list.map((p) => (
              <button key={p} className={(sel === p ? "on " : "") + (on.has(p) ? "used" : "")} onClick={() => setSel(p)} data-peripheral={p}>
                {on.has(p) && !["GPIO", "NVIC", "SYS"].includes(p) ? "✓ " : ""}
                {p}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <div className="peri-form" data-testid="peripheral-form" data-peripheral={sel}>
        <PeripheralForm p={sel} cfg={cfg} setCfg={setCfg} update={update} />
      </div>
    </div>
  );
}

function Enable({ p, cfg, setCfg, hint }: { p: string; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; hint?: string }) {
  const on = peripherals(cfg).includes(p);
  return (
    <label className="peri-enable">
      <input type="checkbox" aria-label={t("{p} 사용", { p })} checked={on} onChange={(e) => setCfg(e.target.checked ? enablePeripheralWithPins(cfg, p) : disablePeripheralWithPins(cfg, p))} /> {t("{p} 사용", { p })}
      {hint && <span className="dim"> {hint}</span>}
    </label>
  );
}

/** A number of a form. */
function Num({ label, name, value, onChange, min = 0, max }: { label: string; name: string; value: number; onChange: (n: number) => void; min?: number; max?: number }) {
  return (
    <label>
      {label} <input aria-label={name} type="number" min={min} max={max} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

/** A timer input's filter: 0 (off) to 15. */
const Filter = ({ of, value, onChange }: { of: string; value: number | undefined; onChange: (n: number | undefined) => void }) => (
  <Num label={t("입력 필터")} name={t("{p} 입력 필터", { p: of })} value={value ?? 0} max={15} onChange={(n) => onChange(n || undefined)} />
);

const EdgeOptions = () => (
  <>
    <option value="rising">{t("상승")}</option>
    <option value="falling">{t("하강")}</option>
    <option value="both">{t("양쪽")}</option>
  </>
);

/** The DMA streams of a peripheral. */
function DmaOf({ p, cfg, setCfg }: { p: string; cfg: CubeConfig; setCfg: (c: CubeConfig) => void }) {
  return (
    <>
      <h5>DMA</h5>
      {dmaChoices(cfg, p).map((r) => {
        const d = cfg.dma?.[r];
        const what = r === p ? t("변환 결과") : /_RX$/.test(r) ? t("수신") : t("송신");
        return (
          <div key={r} className="peri-grid" data-dma={r}>
            <label>
              <input type="checkbox" aria-label={`${r} DMA`} checked={!!d} onChange={(e) => setCfg(setDma(cfg, r, e.target.checked ? {} : null))} /> {r} ({what})
            </label>
            {d && (
              <>
                <label>
                  {t("스트림")}{" "}
                  <select aria-label={t("{p} DMA 스트림", { p: r })} value={d.stream} onChange={(e) => setCfg(setDma(cfg, r, { stream: e.target.value }))}>
                    {DMA_REQUESTS[r].map(([s, ch]) => (
                      <option key={s} value={s}>
                        {s} ({t("채널 {n}", { n: ch })})
                      </option>
                    ))}
                  </select>
                </label>
                {p !== "SDIO" && (
                  <label>
                    <input type="checkbox" aria-label={t("{p} DMA 순환", { p: r })} checked={d.circular} onChange={(e) => setCfg(setDma(cfg, r, { circular: e.target.checked }))} /> {t("순환(Circular)")}
                  </label>
                )}
                <label>
                  {t("우선순위")}{" "}
                  <select aria-label={t("{p} DMA 우선순위", { p: r })} value={d.priority} onChange={(e) => setCfg(setDma(cfg, r, { priority: e.target.value as DmaConfig["priority"] }))}>
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                    <option value="very_high">Very High</option>
                  </select>
                </label>
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

const TRIGGER_LABEL: Record<TriggerSource, string> = { itr0: "ITR0", itr1: "ITR1", itr2: "ITR2", itr3: "ITR3", ti1fp1: "TI1FP1 (CH1)", ti2fp2: "TI2FP2 (CH2)", ti1f_ed: "TI1F_ED (CH1)", etrf: "ETRF (ETR)" };

/** Clock source, slave mode, trigger source and TRGO of a timer (CubeMX's Mode panel). */
function TimSync({ name, cfg, setCfg, update }: { name: TimName; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; update: (f: (c: CubeConfig) => void) => void }) {
  const v = cfg.tim[name]!;
  const s = v.slave;
  const triggers = (Object.keys(TRIGGER_LABEL) as TriggerSource[]).filter((x) => (/^itr/.test(x) ? itrSource(name, x) : x === "etrf" ? hasEtr(name) : true) && !(x === "ti1f_ed" && s?.mode === "gated"));
  const slave = (change: Partial<TimSlave>, more: { encoder?: undefined } = {}) => {
    const next: TimSlave = { mode: "trigger", trigger: "ti1fp1", edge: "rising", ...s, ...change };
    if (next.mode === "gated" && next.trigger === "ti1f_ed") next.trigger = "ti1fp1";
    if (next.trigger !== "etrf") delete next.divider;
    if (/^itr/.test(next.trigger) || !next.filter) delete next.filter;
    if (next.edge === "both" && (next.trigger === "etrf" || next.mode === "gated")) next.edge = "rising";
    setCfg(setTimSync(cfg, name, { slave: next, ...more, ...(next.mode === "external1" ? { etrClock: undefined } : {}) }));
  };
  const divider = (value: EtrDivider, set: (d: EtrDivider) => void, label: string) => (
    <label>
      {t("ETR 분주")}{" "}
      <select aria-label={label} value={value} onChange={(e) => set(Number(e.target.value) as EtrDivider)}>
        {[1, 2, 4, 8].map((d) => (
          <option key={d} value={d}>
            /{d}
          </option>
        ))}
      </select>
    </label>
  );
  const etrPin = timInputs(name, v).includes(`${name}_ETR`);
  const etrSig = `${name}_ETR`;
  const etrAt = Object.entries(cfg.pins).find(([, x]) => x.signal === etrSig)?.[0] ?? "";
  return (
    <>
      <h5>{t("클럭과 트리거")}</h5>
      <div className="peri-grid">
        <label>
          {t("클럭 소스")}{" "}
          <select
            aria-label={t("{p} 클럭 소스", { p: name })}
            value={v.encoder ? "enc" : v.etrClock ? "etr2" : s?.mode === "external1" ? "ext1" : "int"}
            onChange={(e) => {
              const x = e.target.value;
              if (x === "enc") setCfg(setTimSync(cfg, name, { encoder: defaultEncoder(), etrClock: undefined }));
              else if (x === "ext1") slave({ mode: "external1" }, { encoder: undefined });
              else setCfg(setTimSync(cfg, name, { encoder: undefined, etrClock: x === "etr2" ? { edge: "rising", divider: 1 } : undefined, ...(s?.mode === "external1" ? { slave: undefined } : {}) }));
            }}
          >
            <option value="int">{t("내부 클럭")}</option>
            <option value="ext1">{t("외부 클럭 모드 1 (트리거 입력)")}</option>
            {hasEtr(name) && <option value="etr2">{t("외부 클럭 모드 2 (ETR 핀)")}</option>}
            {hasEncoder(name) && <option value="enc">{t("엔코더 (CH1·CH2)")}</option>}
          </select>
        </label>
        {v.etrClock && (
          <>
            <label>
              {t("에지")}{" "}
              <select aria-label={t("{p} 클럭 에지", { p: name })} value={v.etrClock.edge} onChange={(e) => update((c) => void (c.tim[name]!.etrClock!.edge = e.target.value as "rising"))}>
                <option value="rising">{t("상승")}</option>
                <option value="falling">{t("하강")}</option>
              </select>
            </label>
            {divider(v.etrClock.divider, (d) => update((c) => void (c.tim[name]!.etrClock!.divider = d)), t("{p} 클럭 ETR 분주", { p: name }))}
            <Filter of={t("{p} 클럭", { p: name })} value={v.etrClock.filter} onChange={(n) => setCfg(setTimSync(cfg, name, { etrClock: withFilter(v.etrClock!, n) }))} />
          </>
        )}
        {v.encoder && <EncoderForm name={name} e={v.encoder} set={(encoder) => setCfg(setTimSync(cfg, name, { encoder }))} />}
        {s?.mode !== "external1" && !v.encoder && (
          <label>
            {t("슬레이브 모드")}{" "}
            <select aria-label={t("{p} 슬레이브 모드", { p: name })} value={s?.mode ?? ""} onChange={(e) => (e.target.value ? slave({ mode: e.target.value as SlaveMode }) : setCfg(setTimSync(cfg, name, { slave: undefined })))}>
              <option value="">{t("끄기")}</option>
              <option value="reset">{t("리셋: 트리거마다 0부터")}</option>
              <option value="gated">{t("게이트: 입력이 켜진 동안만 세기")}</option>
              <option value="trigger">{t("트리거: 입력이 오면 세기 시작")}</option>
            </select>
          </label>
        )}
        {s && (
          <>
            <label>
              {t("트리거 소스")}{" "}
              <select aria-label={t("{p} 트리거 소스", { p: name })} value={s.trigger} onChange={(e) => slave({ trigger: e.target.value as TriggerSource })}>
                {triggers.map((x) => (
                  <option key={x} value={x}>
                    {TRIGGER_LABEL[x]}
                    {/^itr/.test(x) ? ` (${itrSource(name, x)})` : ""}
                  </option>
                ))}
              </select>
            </label>
            {!/^itr|_ed$/.test(s.trigger) && (
              <label>
                {s.mode === "gated" ? t("레벨") : t("에지")}{" "}
                <select aria-label={t("{p} 트리거 에지", { p: name })} value={s.edge} onChange={(e) => slave({ edge: e.target.value as TimSlave["edge"] })}>
                  <option value="rising">{s.mode === "gated" ? "High" : t("상승")}</option>
                  <option value="falling">{s.mode === "gated" ? "Low" : t("하강")}</option>
                  {s.trigger !== "etrf" && s.mode !== "gated" && <option value="both">{t("양쪽")}</option>}
                </select>
              </label>
            )}
            {!/^itr/.test(s.trigger) && <Filter of={t("{p} 트리거", { p: name })} value={s.filter} onChange={(filter) => slave({ filter })} />}
            {s.trigger === "etrf" && divider(s.divider ?? 1, (d) => slave({ divider: d }), t("{p} 트리거 ETR 분주", { p: name }))}
          </>
        )}
        {etrPin && (
          <label>
            {t("ETR 핀")}{" "}
            <select
              aria-label={t("{sig} 핀", { sig: etrSig })}
              value={etrAt}
              onChange={(e) => {
                let c = cfg;
                if (etrAt) c = assignPin(c, etrAt, null);
                if (e.target.value) c = assignPin(c, e.target.value, etrSig, c.pins[e.target.value]?.label);
                setCfg(c);
              }}
            >
              <option value="">{t("끄기")}</option>
              {pinsFor(etrSig).map((q) => (
                <option key={q} value={q}>
                  {q} {boardNames(q)[0] ?? ""}
                  {cfg.pins[q] && cfg.pins[q].signal !== etrSig ? ` (${cfg.pins[q].signal})` : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {hasTrgo(name) && (
          <label>
            {t("TRGO 출력")}{" "}
            <select aria-label={t("{p} TRGO", { p: name })} value={v.trgo ?? "reset"} onChange={(e) => update((c) => void (c.tim[name]!.trgo = e.target.value === "reset" ? undefined : (e.target.value as Trgo)))}>
              <option value="reset">{t("리셋(UG)")}</option>
              <option value="enable">{t("카운터 켜짐(CEN)")}</option>
              <option value="update">{t("업데이트")}</option>
              <option value="oc1">{t("CH1 비교 펄스")}</option>
              <option value="oc1ref">OC1REF</option>
              <option value="oc2ref">OC2REF</option>
              <option value="oc3ref">OC3REF</option>
              <option value="oc4ref">OC4REF</option>
            </select>
          </label>
        )}
      </div>
      {v.encoder && <p className="dim">{t("USER CODE에서 HAL_TIM_Encoder_Start(&htim{n}, TIM_CHANNEL_ALL)로 시작합니다. 위치는 __HAL_TIM_GET_COUNTER(&htim{n})이고, 주기(ARR)를 넘으면 0으로 돌아갑니다.", { n: name.slice(3) })}</p>}
      {(s || v.etrClock) && (
        <p className="dim">
          {s?.mode === "trigger"
            ? t("입력이 오면 하드웨어가 카운터를 켭니다. PWM 채널은 USER CODE에서 HAL_TIM_PWM_Start()로 먼저 켜 둡니다.")
            : t("USER CODE에서 HAL_TIM_Base_Start(&htim{n})로 카운터를 켭니다. 센 값은 __HAL_TIM_GET_COUNTER(&htim{n})입니다.", { n: name.slice(3) })}
        </p>
      )}
    </>
  );
}

/** `filter` set, or left out when it is 0. */
function withFilter<T extends { filter?: number }>(x: T, filter: number | undefined): T {
  const { filter: _, ...rest } = x;
  return (filter ? { ...rest, filter } : rest) as T;
}

function EncoderForm({ name, e, set }: { name: TimName; e: TimEncoder; set: (e: TimEncoder) => void }) {
  return (
    <>
      <label>
        {t("세는 에지")}{" "}
        <select aria-label={t("{p} 엔코더 모드", { p: name })} value={e.count} onChange={(x) => set({ ...e, count: x.target.value as TimEncoder["count"] })}>
          <option value="ti12">{t("CH1·CH2 모두 (4체배)")}</option>
          <option value="ti1">{t("CH1만 (2체배)")}</option>
          <option value="ti2">{t("CH2만 (2체배)")}</option>
        </select>
      </label>
      {([["edge1", 1], ["edge2", 2]] as const).map(([k, n]) => (
        <label key={k}>
          {t("CH{n} 극성", { n })}{" "}
          <select aria-label={t("{p} 엔코더 CH{n} 극성", { p: name, n })} value={e[k]} onChange={(x) => set({ ...e, [k]: x.target.value })}>
            <option value="rising">{t("그대로")}</option>
            <option value="falling">{t("반전")}</option>
          </select>
        </label>
      ))}
      <Filter of={t("{p} 엔코더", { p: name })} value={e.filter} onChange={(n) => set(withFilter(e, n))} />
    </>
  );
}

const OC_LABEL: Record<OcMode, string> = { timing: t("출력 비교: 인터럽트만"), active: t("출력 비교: 일치하면 High"), inactive: t("출력 비교: 일치하면 Low"), toggle: t("출력 비교: 일치할 때마다 토글") };

/** One channel of a timer: its pin, what it does and that mode's values. */
function ChannelRow({ name, i, cfg, setCfg, tree }: { name: TimName; i: number; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; tree: ReturnType<typeof computeClock> }) {
  const v = cfg.tim[name]!;
  const sig = `${name}_CH${i + 1}`;
  const ch = v.channels[i];
  const info = pwmInfo(cfg, name, i, tree);
  const trigger = timInputs(name, v).includes(sig);
  const captured = captureInputs(name, v).includes(sig);
  const x = ch?.capture ?? defaultCapture();
  const mode = !ch ? "" : ch.mode === "pwm" ? String(ch.pwmMode) : ch.mode === "oc" ? `oc:${ch.ocMode ?? "timing"}` : x.indirect ? "ic:indirect" : "ic";
  const set = (next: TimChannel | null) => setCfg(setTimChannel(cfg, name, i, next));
  const capture = (change: Partial<TimCapture>) => set({ ...ch!, capture: withFilter({ ...x, ...change }, "filter" in change ? change.filter : x.filter) });
  const choose = (m: string) => {
    const base: TimChannel = { ...defaultChannel(), pulse: ch?.pulse ?? 0, polarity: ch?.polarity ?? "high" };
    if (!m) set(null);
    else if (m === "1" || m === "2") set({ ...base, pwmMode: Number(m) as 1 | 2 });
    else if (m.startsWith("oc:")) set({ ...base, mode: "oc", ocMode: m.slice(3) as OcMode });
    else set({ ...defaultChannel(), mode: "ic", capture: m === "ic" ? defaultCapture() : { ...defaultCapture(), indirect: true } });
  };
  const other = (i ^ 1) + 1;
  const pinSelect = (s: string) => {
    const pin = Object.entries(cfg.pins).find(([, pv]) => pv.signal === s)?.[0] ?? "";
    return (
      <select
        aria-label={t("{sig} 핀", { sig: s })}
        value={pin}
        onChange={(e) => {
          let c = cfg;
          // Moving a pin must not lose what the channel does.
          const channels = v.channels;
          if (pin) c = assignPin(c, pin, null);
          if (e.target.value) {
            c = assignPin(c, e.target.value, s, c.pins[e.target.value]?.label);
            if (pin) (c = clone(c)).tim[name]!.channels = channels;
          }
          setCfg(c);
        }}
      >
        <option value="">{t("끄기")}</option>
        {pinsFor(s).map((q) => (
          <option key={q} value={q}>
            {q} {boardNames(q)[0] ?? ""}
            {cfg.pins[q] && cfg.pins[q].signal !== s ? ` (${cfg.pins[q].signal})` : ""}
          </option>
        ))}
      </select>
    );
  };
  return (
    <tr data-channel={i + 1}>
      <td>CH{i + 1}</td>
      <td>
        {pinSelect(sig)}
        {name === "TIM1" && i < 3 && (
          <>
            {" "}
            CH{i + 1}N {pinSelect(`${sig}N`)}
          </>
        )}
      </td>
      {trigger && <td className="dim">{v.encoder ? t("엔코더 입력") : t("트리거 입력")}</td>}
      {!(v.encoder && i < 2) && (
        <td>
          <select aria-label={t("{sig} 모드", { sig })} value={mode} onChange={(e) => choose(e.target.value)}>
            <option value="">{t("끄기")}</option>
            {!trigger && (!captured || isOutput(v, i + 1)) && (
              <>
                <option value={1}>PWM1</option>
                <option value={2}>PWM2</option>
                {(Object.keys(OC_LABEL) as OcMode[]).map((m) => (
                  <option key={m} value={`oc:${m}`}>
                    {OC_LABEL[m]}
                  </option>
                ))}
              </>
            )}
            <option value="ic">{t("입력 캡처")}</option>
            {v.channels.length > 1 && !isOutput(v, other) && <option value="ic:indirect">{t("입력 캡처: CH{n}의 핀", { n: other })}</option>}
          </select>
        </td>
      )}
      {ch && ch.mode !== "ic" && (
        <>
          <td>
            {ch.mode === "pwm" ? t("펄스") : t("비교 값")} <input aria-label={t("{sig} 펄스", { sig })} type="number" min={0} value={ch.pulse} onChange={(e) => set({ ...ch, pulse: Number(e.target.value) })} />
          </td>
          {ch.ocMode !== "timing" && (
            <td>
              <select aria-label={t("{sig} 극성", { sig })} value={ch.polarity} onChange={(e) => set({ ...ch, polarity: e.target.value as "high" })}>
                <option value="high">High</option>
                <option value="low">Low</option>
              </select>
            </td>
          )}
          <td className="dim">{info ? `${info.hz.toFixed(info.hz < 10 ? 2 : 0)} Hz · ${(info.duty * 100).toFixed(1)}%` : ""}</td>
        </>
      )}
      {ch?.mode === "ic" && (
        <>
          <td>
            <select aria-label={t("{sig} 캡처 에지", { sig })} value={x.edge} onChange={(e) => capture({ edge: e.target.value as TimCapture["edge"] })}>
              <EdgeOptions />
            </select>
          </td>
          <td>
            <select aria-label={t("{sig} 캡처 분주", { sig })} value={x.divider} onChange={(e) => capture({ divider: Number(e.target.value) as EtrDivider })}>
              {[1, 2, 4, 8].map((d) => (
                <option key={d} value={d}>
                  {t("에지 {n}번마다", { n: d })}
                </option>
              ))}
            </select>
          </td>
          <td>
            <Filter of={sig} value={x.filter} onChange={(filter) => capture({ filter })} />
          </td>
        </>
      )}
    </tr>
  );
}

function AdcTriggerForm({ name, value, sources, none, set }: { name: string; value: AdcTrigger | undefined; sources: string[]; none: string; set: (t: AdcTrigger | undefined) => void }) {
  const text = (s: string) => {
    const ext = /IT(\d+)$/i.exec(s);
    const m = /^T(\d)_(TRGO|CC(\d))$/.exec(s);
    return ext ? `EXTI${ext[1]}` : m ? `TIM${m[1]} ${m[3] ? `CH${m[3]}` : "TRGO"}` : s;
  };
  return (
    <>
      <label>
        {t("시작")}{" "}
        <select aria-label={t("{p} 트리거", { p: name })} value={value?.source ?? ""} onChange={(e) => set(e.target.value ? { source: e.target.value, edge: value?.edge ?? "rising" } : undefined)}>
          <option value="">{none}</option>
          {sources.map((s) => (
            <option key={s} value={s}>
              {text(s)}
            </option>
          ))}
        </select>
      </label>
      {value && (
        <label>
          {t("에지")}{" "}
          <select aria-label={t("{p} 트리거 에지", { p: name })} value={value.edge} onChange={(e) => set({ ...value, edge: e.target.value as AdcTrigger["edge"] })}>
            <EdgeOptions />
          </select>
        </label>
      )}
    </>
  );
}

/** The conversions of an ADC group: order, sampling time, and moving one to the other group. */
function AdcRanks({ ranks, injected, change, move }: { ranks: AdcRank[]; injected?: boolean; change: (r: AdcRank[]) => void; move: (i: number) => void }) {
  return (
    <ol className="adc-ranks" data-group={injected ? "injected" : "regular"}>
      {ranks.map((r, i) => {
        const ch = ADC_INTERNAL[r.channel]?.name ?? `IN${r.channel}`;
        return (
          <li key={r.channel}>
            {ch} {adcPin(r.channel) ? `(${adcPin(r.channel)}) ` : ""}
            <select aria-label={t("IN{ch} 샘플링", { ch: r.channel })} value={r.sampling} onChange={(e) => change(ranks.map((x, j) => (j === i ? { ...x, sampling: Number(e.target.value) } : x)))}>
              {[3, 15, 28, 56, 84, 112, 144, 480].map((s) => (
                <option key={s} value={s}>
                  {t("{n} 사이클", { n: s })}
                </option>
              ))}
            </select>{" "}
            <button disabled={i === 0} onClick={() => change([...ranks.slice(0, i - 1), r, ranks[i - 1], ...ranks.slice(i + 1)])} aria-label={t("위로")}>
              ↑
            </button>{" "}
            <button onClick={() => move(i)}>{injected ? t("일반 변환으로") : t("주입 변환으로")}</button>
          </li>
        );
      })}
    </ol>
  );
}

function SystemForm({ p, cfg, setCfg, update }: { p: string; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; update: (f: (c: CubeConfig) => void) => void }) {
  const tree = computeClock(cfg.clock);
  const { rtc, iwdg, wwdg } = cfg;
  const hint: Record<string, string> = {
    CRC: t("CRC-32(0x04C11DB7)를 하드웨어로 계산"),
    RTC: t("날짜와 시각, 알람, 깨우기 타이머"),
    IWDG: t("프로그램이 멈추면 리셋 (LSI 32 kHz)"),
    WWDG: t("너무 이르거나 늦게 갱신하면 리셋 (PCLK1)"),
  };
  const lines = (list: string[]) => list.map((irq) => <Nvic key={irq} irq={irq} cfg={cfg} update={update} />);
  const two = (label: string, name: string, value: number, max: number, set: (n: number) => void, min = 0) => <Num label={label} name={name} value={value} min={min} max={max} onChange={set} />;
  return (
    <>
      <h4>{p}</h4>
      <Enable p={p} cfg={cfg} setCfg={setCfg} hint={hint[p]} />
      {p === "CRC" && cfg.crc && <p className="dim">{t("USER CODE에서 HAL_CRC_Calculate(&hcrc, 버퍼, 워드 수)로 계산합니다.")}</p>}
      {p === "IWDG" && iwdg && (
        <>
          <div className="peri-grid">
            <label>
              {t("분주")}{" "}
              <select aria-label={t("{p} 분주", { p })} value={iwdg.prescaler} onChange={(e) => update((c) => void (c.iwdg!.prescaler = Number(e.target.value)))}>
                {[4, 8, 16, 32, 64, 128, 256].map((d) => (
                  <option key={d} value={d}>
                    /{d}
                  </option>
                ))}
              </select>
            </label>
            {two(t("리로드"), t("{p} 리로드", { p }), iwdg.reload, 4095, (n) => update((c) => void (c.iwdg!.reload = n)))}
            <span className="dim">{t("제한 시간 {ms} ms", { ms: +iwdgMs(iwdg).toFixed(1) })}</span>
          </div>
          <p className="dim">{t("MX_IWDG_Init()부터 세기 시작합니다. while (1) 안에서 HAL_IWDG_Refresh(&hiwdg)를 호출하세요.")}</p>
        </>
      )}
      {p === "WWDG" && wwdg && (
        <>
          <div className="peri-grid">
            <label>
              {t("분주")}{" "}
              <select aria-label={t("{p} 분주", { p })} value={wwdg.prescaler} onChange={(e) => update((c) => void (c.wwdg!.prescaler = Number(e.target.value) as 1))}>
                {[1, 2, 4, 8].map((d) => (
                  <option key={d} value={d}>
                    /{d}
                  </option>
                ))}
              </select>
            </label>
            {two(t("윈도"), t("{p} 윈도", { p }), wwdg.window, 127, (n) => update((c) => void (c.wwdg!.window = n)), 64)}
            {two(t("카운터"), t("{p} 카운터", { p }), wwdg.counter, 127, (n) => update((c) => void (c.wwdg!.counter = n)), 64)}
            <span className="dim">{t("갱신은 {from}–{to} ms 사이", { from: wwdgMs(wwdg, tree.pclk1).from.toFixed(1), to: wwdgMs(wwdg, tree.pclk1).to.toFixed(1) })}</span>
            {lines(["WWDG"])}
          </div>
          <p className="dim">{t("이 시간 안에 while (1)에서 HAL_WWDG_Refresh(&hwwdg)를 호출하세요. HAL_Delay()가 길면 리셋됩니다.")}</p>
        </>
      )}
      {p === "RTC" && rtc && (
        <>
          <div className="peri-grid">
            <label>
              {t("클럭")}{" "}
              <select aria-label={t("{p} 클럭", { p })} value={rtc.clock} onChange={(e) => setCfg(setRtcClock(cfg, e.target.value as "LSE"))}>
                <option value="LSE">{t("LSE 32.768 kHz (보드의 수정 X2)")}</option>
                <option value="LSI">{t("LSI 약 32 kHz (내장, 정확하지 않음)")}</option>
              </select>
            </label>
            {two(t("비동기 분주"), t("{p} 비동기 분주", { p }), rtc.asyncPrediv, 127, (n) => update((c) => void (c.rtc!.asyncPrediv = n)))}
            {two(t("동기 분주"), t("{p} 동기 분주", { p }), rtc.syncPrediv, 32767, (n) => update((c) => void (c.rtc!.syncPrediv = n)))}
            <label>
              {t("시작 날짜")}{" "}
              <input
                aria-label={t("{p} 시작 날짜", { p })}
                type="date"
                min="2000-01-01"
                max="2099-12-31"
                value={`20${rtc.date.map((n) => String(n).padStart(2, "0")).join("-")}`}
                onChange={(e) => {
                  const m = /^20(\d\d)-(\d\d)-(\d\d)$/.exec(e.target.value);
                  if (m) update((c) => void (c.rtc!.date = [Number(m[1]), Number(m[2]), Number(m[3])]));
                }}
              />
            </label>
            <label>
              {t("시작 시각")}{" "}
              <input
                aria-label={t("{p} 시작 시각", { p })}
                type="time"
                step={1}
                value={rtc.time.map((n) => String(n).padStart(2, "0")).join(":")}
                onChange={(e) => {
                  const m = /^(\d\d):(\d\d)(?::(\d\d))?$/.exec(e.target.value);
                  if (m) update((c) => void (c.rtc!.time = [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]));
                }}
              />
            </label>
          </div>
          <h5>{t("깨우기와 알람")}</h5>
          <div className="peri-grid">
            <label>
              <input
                type="checkbox"
                aria-label={t("깨우기 타이머")}
                checked={!!rtc.wakeup}
                onChange={(e) =>
                  update((c) => {
                    if (e.target.checked) {
                      c.rtc!.wakeup = 1;
                      c.nvic.RTC_WKUP = { enabled: true, preempt: 0, sub: 0 };
                    } else {
                      delete c.rtc!.wakeup;
                      delete c.nvic.RTC_WKUP;
                    }
                  })
                }
              />{" "}
              {t("깨우기 타이머")}
            </label>
            {rtc.wakeup !== undefined && two(t("주기(초)"), t("깨우기 주기"), rtc.wakeup, 65536, (n) => update((c) => void (c.rtc!.wakeup = n)), 1)}
            <label>
              <input
                type="checkbox"
                aria-label={t("알람 A")}
                checked={!!rtc.alarm}
                onChange={(e) =>
                  update((c) => {
                    if (e.target.checked) {
                      c.rtc!.alarm = { hours: null, minutes: null, seconds: 0 };
                      c.nvic.RTC_Alarm = { enabled: true, preempt: 0, sub: 0 };
                    } else {
                      delete c.rtc!.alarm;
                      delete c.nvic.RTC_Alarm;
                    }
                  })
                }
              />{" "}
              {t("알람 A")}
            </label>
            {rtc.alarm && (
              <>
                <label>
                  {t("시")}{" "}
                  <select aria-label={t("알람 시")} value={rtc.alarm.hours ?? ""} onChange={(e) => update((c) => void (c.rtc!.alarm!.hours = e.target.value === "" ? null : Number(e.target.value)))}>
                    <option value="">{t("매시")}</option>
                    {Array.from({ length: 24 }, (_, n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {t("분")}{" "}
                  <select aria-label={t("알람 분")} value={rtc.alarm.minutes ?? ""} onChange={(e) => update((c) => void (c.rtc!.alarm!.minutes = e.target.value === "" ? null : Number(e.target.value)))}>
                    <option value="">{t("매분")}</option>
                    {Array.from({ length: 60 }, (_, n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                {two(t("초"), t("알람 초"), rtc.alarm.seconds, 59, (n) => update((c) => void (c.rtc!.alarm!.seconds = n)))}
              </>
            )}
          </div>
          <div className="peri-grid">{lines(irqsOf("RTC"))}</div>
          <p className="dim">{t("리셋할 때마다 시작 시각으로 돌아갑니다. 시각을 유지하려면 USER CODE Check_RTC_BKUP에서 백업 레지스터를 확인하고 return 하세요.")}</p>
        </>
      )}
    </>
  );
}

function PinsOf({ p, cfg }: { p: string; cfg: CubeConfig }) {
  const pins = Object.entries(cfg.pins).filter(([, v]) => peripheralOf(v.signal) === p);
  if (!pins.length) return null;
  return <p className="dim">{t("핀: {list}", { list: pins.map(([pin, v]) => `${v.signal} → ${pin}${boardNames(pin).length ? ` (${boardNames(pin)[0]})` : ""}`).join(", ") })}</p>;
}

const I2S_RATES = [8000, 11025, 16000, 22050, 32000, 44100, 48000, 96000, 192000];

/** I2S2 and I2S3: SPI2 and SPI3 as audio interfaces, clocked by PLLI2S. */
function I2sForm({ name, cfg, setCfg, update, tree }: { name: I2sName; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; update: (f: (c: CubeConfig) => void) => void; tree: ReturnType<typeof computeClock> }) {
  const v = cfg.i2s?.[name];
  const p = name;
  const change = (x: Partial<I2sConfig>) => setCfg(setI2s(cfg, name, x));
  const master = !!v?.mode.startsWith("master");
  const mck = `${name}_MCK`;
  const real = v && master ? i2sRate(v, hasSignal(cfg, mck), tree.i2s) : null;
  return (
    <>
      <h4>{p}</h4>
      <Enable p={p} cfg={cfg} setCfg={setCfg} hint={t("{spi|과/와} 같은 회로", { spi: `SPI${p[3]}` })} />
      <PinsOf p={p} cfg={cfg} />
      {v && (
        <div className="peri-grid">
          <label>
            {t("모드")}{" "}
            <select aria-label={t("{p} 모드", { p })} value={v.mode} onChange={(e) => change({ mode: e.target.value as "master_tx" })}>
              <option value="master_tx">{t("마스터 송신 (스피커)")}</option>
              <option value="master_rx">{t("마스터 수신 (마이크)")}</option>
              <option value="slave_tx">{t("슬레이브 송신")}</option>
              <option value="slave_rx">{t("슬레이브 수신")}</option>
            </select>
          </label>
          <label>
            <input type="checkbox" aria-label={t("{p} 전이중", { p })} checked={!!v.fullDuplex} onChange={(e) => change({ fullDuplex: e.target.checked })} /> {t("전이중 (ext_SD)")}
          </label>
          <label>
            {t("규격")}{" "}
            <select aria-label={t("{p} 규격", { p })} value={v.standard} onChange={(e) => change({ standard: e.target.value as "philips" })}>
              <option value="philips">I2S Philips</option>
              <option value="msb">{t("MSB 정렬")}</option>
              <option value="lsb">{t("LSB 정렬")}</option>
              <option value="pcm_short">PCM Short</option>
              <option value="pcm_long">PCM Long</option>
            </select>
          </label>
          <label>
            {t("데이터")}{" "}
            <select aria-label={t("{p} 데이터 크기", { p })} value={v.format} onChange={(e) => change({ format: e.target.value as "16b" })}>
              <option value="16b">{t("16비트")}</option>
              <option value="16b_extended">{t("32비트 프레임에 16비트")}</option>
              <option value="24b">{t("32비트 프레임에 24비트")}</option>
              <option value="32b">{t("32비트")}</option>
            </select>
          </label>
          {master && (
            <label>
              {t("샘플링 주파수")}{" "}
              <input aria-label={t("{p} 샘플링 주파수", { p })} type="number" min={8000} max={192000} list="i2s-rates" value={v.freq} onChange={(e) => change({ freq: Number(e.target.value) })} /> Hz
              <datalist id="i2s-rates">
                {I2S_RATES.map((f) => (
                  <option key={f} value={f} />
                ))}
              </datalist>
            </label>
          )}
          {real && real.hz > 0 && (
            <span className="dim" data-testid="i2s-rate">
              {t("실제 {hz} Hz, 오차 {err}%", { hz: real.hz.toFixed(1), err: (Math.abs(real.hz / v.freq - 1) * 100).toFixed(2) })}
            </span>
          )}
          {master && (
            <button title={t("샘플링 주파수에 가장 가까운 PLLI2S의 N과 R을 선택합니다")} onClick={() => update((c) => void Object.assign(c.clock, bestPllI2s(c)))}>
              {t("PLLI2S 자동 계산")}
            </button>
          )}
          {master && (
            <label>
              <input type="checkbox" aria-label={`${p} MCLK`} checked={hasSignal(cfg, mck)} onChange={(e) => setCfg(setSignal(cfg, mck, p === "I2S2" ? "PC6" : "PC7", e.target.checked))} /> {t("마스터 클럭 출력(MCK)")}
            </label>
          )}
          <label>
            CPOL{" "}
            <select aria-label={`${p} CPOL`} value={v.cpol} onChange={(e) => change({ cpol: Number(e.target.value) as 0 })}>
              <option value={0}>0 (Low)</option>
              <option value={1}>1 (High)</option>
            </select>
          </label>
          <Nvic irq={`SPI${p[3]}`} cfg={cfg} update={update} />
        </div>
      )}
      {v && <DmaOf p={p} cfg={cfg} setCfg={setCfg} />}
      {v && (
        <p className="dim">
          {v.fullDuplex
            ? t("소리는 USER CODE에서 HAL_I2SEx_TransmitReceive_DMA()로 송수신합니다.")
            : v.mode.endsWith("_tx")
              ? t("소리는 USER CODE에서 HAL_I2S_Transmit_DMA()로 출력합니다. 예제 hal-i2s-speaker를 참고하세요.")
              : t("소리는 USER CODE에서 HAL_I2S_Receive_DMA()로 읽습니다. 예제 hal-i2s-mic를 참고하세요.")}
        </p>
      )}
    </>
  );
}

function Nvic({ irq, cfg, update, label }: { irq: string; cfg: CubeConfig; update: (f: (c: CubeConfig) => void) => void; label?: string }) {
  const n = cfg.nvic[irq];
  const g = nvicGroup(cfg);
  return (
    <div className="peri-nvic">
      <label>
        <input
          type="checkbox"
          aria-label={t("{irq}_IRQn 인터럽트", { irq })}
          checked={!!n?.enabled}
          onChange={(e) => update((c) => void (c.nvic[irq] = { enabled: e.target.checked, preempt: c.nvic[irq]?.preempt ?? 0, sub: c.nvic[irq]?.sub ?? 0 }))}
        />{" "}
        {t("{name} 인터럽트", { name: label ?? `${irq}_IRQn` })}
      </label>
      {n?.enabled && (
        <label>
          {" "}
          {t("우선순위")}{" "}
          <select aria-label={t("{irq} 우선순위", { irq })} value={n.preempt} onChange={(e) => update((c) => void (c.nvic[irq].preempt = Number(e.target.value)))}>
            {Array.from({ length: maxPreempt(g) + 1 }, (_, i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
      )}
      {n?.enabled && g < 4 && (
        <label>
          {" "}
          {t("서브 우선순위")}{" "}
          <select aria-label={t("{irq} 서브 우선순위", { irq })} value={n.sub} onChange={(e) => update((c) => void (c.nvic[irq].sub = Number(e.target.value)))}>
            {Array.from({ length: maxSub(g) + 1 }, (_, i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

function PeripheralForm({ p, cfg, setCfg, update }: { p: string; cfg: CubeConfig; setCfg: (c: CubeConfig) => void; update: (f: (c: CubeConfig) => void) => void }) {
  const tree = computeClock(cfg.clock);
  if ((USARTS as readonly string[]).includes(p)) {
    const u = cfg.usart[p as (typeof USARTS)[number]];
    const name = p as (typeof USARTS)[number];
    return (
      <>
        <h4>{t("{p} (UART 비동기)", { p })}</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint={p === "USART2" ? t("PA2/PA3 = ST-LINK 가상 COM(콘솔)") : undefined} />
        <PinsOf p={p} cfg={cfg} />
        {u && (
          <div className="peri-grid">
            <label>
              {t("보레이트")} <input aria-label={t("{p} 보레이트", { p })} type="number" value={u.baud} onChange={(e) => update((c) => void (c.usart[name]!.baud = Number(e.target.value)))} /> bps
            </label>
            <label>
              {t("워드 길이")}{" "}
              <select aria-label={t("{p} 워드 길이", { p })} value={u.wordLength} onChange={(e) => update((c) => void (c.usart[name]!.wordLength = Number(e.target.value) as 8 | 9))}>
                <option value={8}>{t("8비트 (패리티 포함)")}</option>
                <option value={9}>{t("9비트 (패리티 포함)")}</option>
              </select>
            </label>
            <label>
              {t("패리티")}{" "}
              <select aria-label={t("{p} 패리티", { p })} value={u.parity} onChange={(e) => update((c) => void (c.usart[name]!.parity = e.target.value as "none"))}>
                <option value="none">{t("없음")}</option>
                <option value="even">{t("짝수")}</option>
                <option value="odd">{t("홀수")}</option>
              </select>
            </label>
            <label>
              {t("정지 비트")}{" "}
              <select aria-label={t("{p} 정지 비트", { p })} value={u.stopBits} onChange={(e) => update((c) => void (c.usart[name]!.stopBits = Number(e.target.value) as 1 | 2))}>
                <option value={1}>1</option>
                <option value={2}>2</option>
              </select>
            </label>
            <label>
              {t("방향")}{" "}
              <select aria-label={t("{p} 방향", { p })} value={u.direction} onChange={(e) => update((c) => void (c.usart[name]!.direction = e.target.value as "tx_rx"))}>
                <option value="tx_rx">{t("송수신")}</option>
                <option value="tx">{t("송신만")}</option>
                <option value="rx">{t("수신만")}</option>
              </select>
            </label>
            <Nvic irq={p} cfg={cfg} update={update} />
          </div>
        )}
        {u && <DmaOf p={p} cfg={cfg} setCfg={setCfg} />}
      </>
    );
  }
  if ((I2CS as readonly string[]).includes(p)) {
    const v = cfg.i2c[p as (typeof I2CS)[number]];
    const name = p as (typeof I2CS)[number];
    return (
      <>
        <h4>{p}</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint={p === "I2C1" ? "PB8/PB9 = D15/D14" : undefined} />
        <PinsOf p={p} cfg={cfg} />
        {v && (
          <div className="peri-grid">
            <label>
              {t("속도")}{" "}
              <select aria-label={t("{p} 속도", { p })} value={v.speed} onChange={(e) => update((c) => void (c.i2c[name]!.speed = Number(e.target.value)))}>
                <option value={100000}>{t("표준 100 kHz")}</option>
                <option value={400000}>{t("빠른 400 kHz")}</option>
              </select>
            </label>
            {v.speed > 100000 && (
              <label>
                {t("듀티")}{" "}
                <select aria-label={t("{p} 듀티", { p })} value={v.duty} onChange={(e) => update((c) => void (c.i2c[name]!.duty = e.target.value as "2"))}>
                  <option value="2">Tlow/Thigh = 2</option>
                  <option value="16_9">16/9</option>
                </select>
              </label>
            )}
            <label>
              {t("자기 주소(7비트)")} <input aria-label={t("{p} 주소", { p })} type="number" min={0} max={127} value={v.ownAddress} onChange={(e) => update((c) => void (c.i2c[name]!.ownAddress = Number(e.target.value)))} />
            </label>
            <Nvic irq={`${p}_EV`} cfg={cfg} update={update} label={t("{p} 이벤트", { p })} />
            <Nvic irq={`${p}_ER`} cfg={cfg} update={update} label={t("{p} 오류", { p })} />
          </div>
        )}
        {v && <DmaOf p={p} cfg={cfg} setCfg={setCfg} />}
      </>
    );
  }
  if ((SPIS as readonly string[]).includes(p)) {
    const v = cfg.spi[p as (typeof SPIS)[number]];
    const name = p as (typeof SPIS)[number];
    const bus = p === "SPI1" ? tree.pclk2 : tree.pclk1;
    return (
      <>
        <h4>{p}</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint={p === "SPI1" ? t("PA5/PA6/PA7 = D13/D12/D11 (PA5는 LD2와 같은 핀)") : undefined} />
        <PinsOf p={p} cfg={cfg} />
        {v && (
          <div className="peri-grid">
            <label>
              {t("모드")}{" "}
              <select aria-label={t("{p} 모드", { p })} value={`${v.mode}:${v.direction}`} onChange={(e) => {
                const [mode, direction] = e.target.value.split(":") as [SpiConfig["mode"], SpiConfig["direction"]];
                setCfg(setSpi(cfg, name, { mode, direction }));
              }}>
                <option value="master:2lines">{t("전이중 마스터")}</option>
                <option value="master:tx_only">{t("송신 전용 마스터")}</option>
                <option value="master:rx_only">{t("수신 전용 마스터")}</option>
                <option value="master:1line">{t("단선 양방향 마스터")}</option>
                <option value="slave:2lines">{t("전이중 슬레이브")}</option>
                <option value="slave:tx_only">{t("송신 전용 슬레이브")}</option>
                <option value="slave:rx_only">{t("수신 전용 슬레이브")}</option>
                <option value="slave:1line">{t("단선 양방향 슬레이브")}</option>
              </select>
            </label>
            <label>
              {t("데이터")}{" "}
              <select aria-label={t("{p} 데이터 크기", { p })} value={v.dataSize} onChange={(e) => update((c) => void (c.spi[name]!.dataSize = Number(e.target.value) as 8))}>
                <option value={8}>{t("8비트")}</option>
                <option value={16}>{t("16비트")}</option>
              </select>
            </label>
            <label>
              {t("분주")}{" "}
              <select aria-label={t("{p} 분주", { p })} value={v.prescaler} onChange={(e) => update((c) => void (c.spi[name]!.prescaler = Number(e.target.value)))}>
                {[2, 4, 8, 16, 32, 64, 128, 256].map((d) => (
                  <option key={d} value={d}>
                    /{d} = {mhz(bus / d)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              CPOL{" "}
              <select aria-label={`${p} CPOL`} value={v.cpol} onChange={(e) => update((c) => void (c.spi[name]!.cpol = Number(e.target.value) as 0))}>
                <option value={0}>0 (Low)</option>
                <option value={1}>1 (High)</option>
              </select>
            </label>
            <label>
              CPHA{" "}
              <select aria-label={`${p} CPHA`} value={v.cpha} onChange={(e) => update((c) => void (c.spi[name]!.cpha = Number(e.target.value) as 0))}>
                <option value={0}>{t("0 (첫 에지)")}</option>
                <option value={1}>{t("1 (둘째 에지)")}</option>
              </select>
            </label>
            <label>
              {t("비트 순서")}{" "}
              <select aria-label={t("{p} 비트 순서", { p })} value={v.firstBit} onChange={(e) => update((c) => void (c.spi[name]!.firstBit = e.target.value as "msb"))}>
                <option value="msb">{t("MSB 먼저")}</option>
                <option value="lsb">{t("LSB 먼저")}</option>
              </select>
            </label>
            <label>
              NSS{" "}
              <select aria-label={`${p} NSS`} value={v.nss ?? "soft"} onChange={(e) => setCfg(setSpi(cfg, name, { nss: e.target.value === "soft" ? undefined : (e.target.value as "input") }))}>
                <option value="soft">{v.mode === "master" ? t("소프트웨어 (CS는 GPIO로)") : t("소프트웨어 (항상 선택됨)")}</option>
                {v.mode === "master" ? <option value="output">{t("하드웨어 출력 (켜져 있는 동안 Low)")}</option> : <option value="input">{t("하드웨어 입력 (Low일 때 선택)")}</option>}
              </select>
            </label>
            <label>
              <input type="checkbox" aria-label={`${p} CRC`} checked={v.crc !== undefined} onChange={(e) => setCfg(setSpi(cfg, name, { crc: e.target.checked ? 7 : undefined }))} /> CRC
            </label>
            {v.crc !== undefined && (
              <label>
                {t("CRC 다항식")}{" "}
                <input type="number" min={1} max={65535} step={2} aria-label={t("{p} CRC 다항식", { p })} value={v.crc} onChange={(e) => setCfg(setSpi(cfg, name, { crc: Number(e.target.value) }))} />
              </label>
            )}
            <Nvic irq={p} cfg={cfg} update={update} />
          </div>
        )}
        {v && <DmaOf p={p} cfg={cfg} setCfg={setCfg} />}
      </>
    );
  }
  if ((I2SS as readonly string[]).includes(p)) return <I2sForm name={p as I2sName} cfg={cfg} setCfg={setCfg} update={update} tree={tree} />;
  if (p === "SDIO") {
    const v = cfg.sdio;
    return (
      <>
        <h4>SDIO</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint={t("SD 카드를 1비트나 4비트 버스로 연결")} />
        <PinsOf p={p} cfg={cfg} />
        {v && (
          <div className="peri-grid">
            <label>
              {t("버스 폭")}{" "}
              <select aria-label={t("SDIO 버스 폭")} value={v.bus} onChange={(e) => setCfg(setSdio(cfg, { bus: Number(e.target.value) as 1 }))}>
                <option value={1}>{t("1비트")}</option>
                <option value={4}>{t("4비트")}</option>
              </select>
            </label>
            <Num label={t("클럭 분주")} name={t("SDIO 클럭 분주")} value={v.clockDiv} max={255} onChange={(n) => setCfg(setSdio(cfg, { clockDiv: n }))} />
            <span className="dim">SDIO_CK = {mhz(sdioHz(v, tree))}</span>
            <Nvic irq="SDIO" cfg={cfg} update={update} />
          </div>
        )}
        {v && <DmaOf p={p} cfg={cfg} setCfg={setCfg} />}
        {v && <p className="dim">{t("카드가 없거나 배선이 잘못되면 MX_SDIO_SD_Init()에서 Error_Handler()로 이동합니다(실제 보드와 같음). 파일 시스템(FatFs)은 예제 hal-sdio-fatfs를 참고하세요.")}</p>}
      </>
    );
  }
  if (p === USB) {
    const v = cfg.usb;
    return (
      <>
        <h4>{p}</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint="PA11 = DM, PA12 = DP" />
        <PinsOf p={p} cfg={cfg} />
        {v && (
          <div className="peri-grid">
            <label>
              {t("모드")}{" "}
              <select aria-label={t("{p} 모드", { p })} value={v.mode} onChange={(e) => setCfg(setUsb(cfg, { mode: e.target.value as "device" }))}>
                <option value="device">{t("디바이스 (Device_Only)")}</option>
                <option value="host">{t("호스트 (Host_Only)")}</option>
              </select>
            </label>
            {v.mode === "device" && (
              <label>
                <input type="checkbox" aria-label={t("VBUS 감지")} checked={hasSignal(cfg, `${USB}_VBUS`)} onChange={(e) => setCfg(setSignal(cfg, `${USB}_VBUS`, "PA9", e.target.checked))} /> {t("VBUS 감지 (PA9)")}
              </label>
            )}
            <span className="dim">{t("PLLQ 출력 {f} (48 MHz여야 함)", { f: mhz(tree.pllQ) })}</span>
            <Nvic irq="OTG_FS" cfg={cfg} update={update} />
          </div>
        )}
        {v && (
          <p className="dim">
            {v.mode === "device"
              ? t("HAL의 PCD 초기화까지만 생성합니다. ST의 USB 미들웨어는 포함되어 있지 않으므로 디스크립터와 클래스 코드는 직접 작성하세요(예제 hal-usb-cdc).")
              : t("HAL의 HCD 초기화까지만 생성합니다. ST의 USB 미들웨어는 포함되어 있지 않으므로 열거와 클래스 코드는 직접 작성하세요(예제 hal-usb-host-keyboard).")}
          </p>
        )}
      </>
    );
  }
  if ((TIMS as readonly string[]).includes(p)) {
    const name = p as TimName;
    const v = cfg.tim[name];
    const clk = /^TIM[2-5]$/.test(p) ? tree.tim1 : tree.tim2;
    return (
      <>
        <h4>{p}</h4>
        <Enable p={p} cfg={cfg} setCfg={setCfg} hint={t("내부 클럭 {f}", { f: mhz(clk) })} />
        {v && (
          <>
            <div className="peri-grid">
              <label>
                {t("분주(PSC)")} <input aria-label={t("{p} 분주", { p })} type="number" min={0} max={65535} value={v.prescaler} onChange={(e) => update((c) => void (c.tim[name]!.prescaler = Number(e.target.value)))} />
              </label>
              <label>
                {t("주기(ARR)")} <input aria-label={t("{p} 주기", { p })} type="number" min={0} value={v.period} onChange={(e) => update((c) => void (c.tim[name]!.period = Number(e.target.value)))} />
              </label>
              <label>
                {t("세기")}{" "}
                <select aria-label={t("{p} 세기", { p })} value={v.counterMode} onChange={(e) => update((c) => void (c.tim[name]!.counterMode = e.target.value as "up"))}>
                  <option value="up">{t("위로")}</option>
                  <option value="down">{t("아래로")}</option>
                  <option value="center1">{t("가운데 정렬 {n}", { n: 1 })}</option>
                  <option value="center2">{t("가운데 정렬 {n}", { n: 2 })}</option>
                  <option value="center3">{t("가운데 정렬 {n}", { n: 3 })}</option>
                </select>
              </label>
              <label>
                <input type="checkbox" checked={v.autoReloadPreload} onChange={(e) => update((c) => void (c.tim[name]!.autoReloadPreload = e.target.checked))} /> {t("ARR 프리로드")}
              </label>
              <label>
                <input type="checkbox" checked={!!v.onePulse} onChange={(e) => update((c) => void (c.tim[name]!.onePulse = e.target.checked || undefined))} /> {t("한 번만 세기(One Pulse)")}
              </label>
              {internalClock(v) && <span className="dim">
                {t("업데이트 {hz} Hz", { hz: (clk / (v.prescaler + 1) / (v.period + 1) / (v.counterMode.startsWith("center") ? 2 : 1)).toFixed(3) })}
              </span>}
              {name === "TIM1" && <Num label={t("데드타임(DTG)")} name={t("{p} 데드타임", { p })} value={v.deadTime ?? 0} max={255} onChange={(n) => update((c) => void (n ? (c.tim[name]!.deadTime = n) : delete c.tim[name]!.deadTime))} />}
              {irqsOf(name).map((irq) => (
                <Nvic key={irq} irq={irq} cfg={cfg} update={update} label={name === "TIM1" ? undefined : t("{irq}_IRQn (업데이트·채널)", { irq })} />
              ))}
            </div>
            {hasSlave(p) && <TimSync name={name} cfg={cfg} setCfg={setCfg} update={update} />}
            <h5>{t("채널")}</h5>
            <table className="peri-ch">
              <tbody>
                {Array.from({ length: timChannels(p) }, (_, i) => (
                  <ChannelRow key={i} name={name} i={i} cfg={cfg} setCfg={setCfg} tree={tree} />
                ))}
              </tbody>
            </table>
            <p className="dim">{t("PWM은 USER CODE에서 HAL_TIM_PWM_Start(&htim{n}, TIM_CHANNEL_x)로 시작합니다.", { n: p.slice(3) })}</p>
            {v.channels.some((ch) => ch && ch.mode !== "pwm") && <p className="dim">{t("출력 비교는 HAL_TIM_OC_Start_IT(), 입력 캡처는 HAL_TIM_IC_Start_IT()로 시작합니다. 결과는 HAL_TIM_OC_DelayElapsedCallback()과 HAL_TIM_IC_CaptureCallback()에서 처리합니다.")}</p>}
          </>
        )}
      </>
    );
  }
  if (p === "ADC1") {
    const v = cfg.adc.ADC1;
    return (
      <>
        <h4>ADC1</h4>
        <p className="dim">{t("채널을 고르면 그 핀이 ADC1_INx가 됩니다. 순서(랭크)대로 변환합니다.")}</p>
        <div className="adc-ch">
          {Array.from({ length: 16 }, (_, ch) => {
            const pin = adcPin(ch)!;
            const used = cfg.pins[pin]?.signal === `ADC1_IN${ch}`;
            return (
              <label key={ch} title={boardNames(pin).join(" · ")}>
                <input type="checkbox" aria-label={`ADC1 IN${ch}`} checked={used} onChange={(e) => setCfg(assignPin(cfg, pin, e.target.checked ? `ADC1_IN${ch}` : null))} /> IN{ch} ({pin}
                {boardNames(pin)[0] && !boardNames(pin)[0].startsWith("CN") ? ` ${boardNames(pin)[0]}` : ""})
              </label>
            );
          })}
          {Object.entries(ADC_INTERNAL).map(([n, { name }]) => {
            const ch = Number(n);
            const used = [...(v?.ranks ?? []), ...(v?.injected?.ranks ?? [])].some((r) => r.channel === ch);
            return (
              <label key={n}>
                <input
                  type="checkbox"
                  aria-label={`ADC1 ${name}`}
                  checked={used}
                  onChange={(e) => {
                    const on = e.target.checked;
                    const c = on ? enablePeripheralWithPins(cfg, "ADC1") : clone(cfg);
                    const a = c.adc.ADC1!;
                    if (on) a.ranks.push({ channel: ch, sampling: 480 });
                    else {
                      a.ranks = a.ranks.filter((r) => r.channel !== ch);
                      if (a.injected) a.injected.ranks = a.injected.ranks.filter((r) => r.channel !== ch);
                      if (!a.injected?.ranks.length) delete a.injected;
                    }
                    if (a.ranks.length > 1) a.scan = true;
                    setCfg(a.ranks.length || a.injected ? c : disablePeripheralWithPins(c, "ADC1"));
                  }}
                />{" "}
                {name} ({t("내부")})
              </label>
            );
          })}
        </div>
        {v && (
          <>
            <div className="peri-grid">
              <label>
                {t("분해능")}{" "}
                <select aria-label={t("ADC1 분해능")} value={v.resolution} onChange={(e) => update((c) => void (c.adc.ADC1!.resolution = Number(e.target.value) as 12))}>
                  {[12, 10, 8, 6].map((r) => (
                    <option key={r} value={r}>
                      {t("{n}비트", { n: r })}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input type="checkbox" checked={v.scan} onChange={(e) => update((c) => void (c.adc.ADC1!.scan = e.target.checked))} /> {t("스캔")}
              </label>
              <label>
                <input type="checkbox" checked={v.continuous} onChange={(e) => update((c) => void (c.adc.ADC1!.continuous = e.target.checked))} /> {t("연속 변환")}
              </label>
              <label>
                EOC{" "}
                <select aria-label="ADC1 EOC" value={v.eocEachConversion ? "each" : "seq"} onChange={(e) => update((c) => void (c.adc.ADC1!.eocEachConversion = e.target.value === "each"))}>
                  <option value="each">{t("변환마다")}</option>
                  <option value="seq">{t("순서 끝에")}</option>
                </select>
              </label>
              <AdcTriggerForm name="ADC1" value={v.trigger} sources={ADC_TRIGGERS} none={t("소프트웨어 (HAL_ADC_Start)")} set={(x) => update((c) => void (x ? (c.adc.ADC1!.trigger = x) : delete c.adc.ADC1!.trigger))} />
              <Nvic irq="ADC" cfg={cfg} update={update} />
            </div>
            <h5>{t("랭크")}</h5>
            <AdcRanks
              ranks={v.ranks}
              change={(ranks) => update((c) => void (c.adc.ADC1!.ranks = ranks))}
              move={(i) =>
                update((c) => {
                  const a = c.adc.ADC1!;
                  const [r] = a.ranks.splice(i, 1);
                  (a.injected ??= { ranks: [] }).ranks.push(r);
                  if (a.injected.ranks.length > 1) a.scan = true;
                })
              }
            />
            {v.injected && (
              <>
                <h5>{t("주입 변환 (일반 변환에 끼어드는 변환, 4개까지)")}</h5>
                <div className="peri-grid">
                  <AdcTriggerForm name={t("ADC1 주입")} value={v.injected.trigger} sources={ADC_INJECTED_TRIGGERS} none={t("소프트웨어 (HAL_ADCEx_InjectedStart)")} set={(x) => update((c) => void (x ? (c.adc.ADC1!.injected!.trigger = x) : delete c.adc.ADC1!.injected!.trigger))} />
                  <label>
                    <input type="checkbox" checked={!!v.injected.auto} onChange={(e) => update((c) => void (e.target.checked ? (c.adc.ADC1!.injected!.auto = true) : delete c.adc.ADC1!.injected!.auto))} /> {t("일반 변환 뒤에 자동(JAUTO)")}
                  </label>
                </div>
                <AdcRanks
                  injected
                  ranks={v.injected.ranks}
                  change={(ranks) => update((c) => void (c.adc.ADC1!.injected!.ranks = ranks))}
                  move={(i) =>
                    update((c) => {
                      const a = c.adc.ADC1!;
                      a.ranks.push(...a.injected!.ranks.splice(i, 1));
                      if (!a.injected!.ranks.length) delete a.injected;
                      if (a.ranks.length > 1) a.scan = true;
                    })
                  }
                />
              </>
            )}
            <DmaOf p="ADC1" cfg={cfg} setCfg={setCfg} />
          </>
        )}
      </>
    );
  }
  if ((SYSTEM_PERIPHERALS as readonly string[]).includes(p)) return <SystemForm p={p} cfg={cfg} setCfg={setCfg} update={update} />;
  if (p === "GPIO") {
    const gpio = IO_PINS.filter((q) => /^(GPIO_|GPXTI)/.test(cfg.pins[q]?.signal ?? ""));
    return (
      <>
        <h4>GPIO</h4>
        {!gpio.length && <p className="dim">{t("GPIO로 설정한 핀이 없습니다. 핀 배치 탭에서 핀을 누르세요.")}</p>}
        {gpio.map((q) => (
          <div key={q} className="gpio-row">
            <PinEditor pin={q} cfg={cfg} setCfg={setCfg} />
          </div>
        ))}
      </>
    );
  }
  if (p === "NVIC") {
    const irqs = usedIrqs(cfg);
    return (
      <>
        <h4>NVIC</h4>
        <label>
          {t("우선순위 그룹")}{" "}
          <select aria-label={t("우선순위 그룹")} value={nvicGroup(cfg)} onChange={(e) => update((c) => setNvicGroup(c, Number(e.target.value) as NvicGroup))}>
            {([4, 3, 2, 1, 0] as const).map((g) => (
              <option key={g} value={g}>
                {t("그룹 {group}: 선점 0–{pre}, 서브 0–{sub}", { group: g, pre: maxPreempt(g), sub: maxSub(g) })}
              </option>
            ))}
          </select>
        </label>
        {maxPreempt(nvicGroup(cfg)) === 0 && <p className="dim">{t("선점 비트가 없어 인터럽트가 서로 끼어들지 못합니다. 인터럽트 안에서 HAL_Delay()를 호출하면 멈춥니다.")}</p>}
        {irqs.map((i) => (
          <Nvic key={i} irq={i} cfg={cfg} update={update} />
        ))}
        <div className="peri-nvic">
          {t("SysTick (HAL 시간)")}{" "}
          <select aria-label={t("SysTick 우선순위")} value={tickPriority(cfg)} onChange={(e) => update((c) => void (Number(e.target.value) === maxPreempt(nvicGroup(c)) ? delete c.nvic.SysTick : (c.nvic.SysTick = { enabled: true, preempt: Number(e.target.value), sub: 0 })))}>
            {Array.from({ length: maxPreempt(nvicGroup(cfg)) + 1 }, (_, i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </div>
      </>
    );
  }
  // SYS
  return (
    <>
      <h4>SYS</h4>
      <label>
        {t("디버그")}{" "}
        <select
          aria-label={t("디버그")}
          value={cfg.sys.debug}
          onChange={(e) => {
            let c = clone(cfg);
            c.sys.debug = e.target.value as "serial_wire";
            if (c.sys.debug === "serial_wire") {
              c = assignPin(c, "PA13", "SYS_JTMS-SWDIO", c.pins.PA13?.label ?? "TMS");
              c = assignPin(c, "PA14", "SYS_JTCK-SWCLK", c.pins.PA14?.label ?? "TCK");
            } else {
              for (const q of ["PA13", "PA14"]) if (/^SYS_/.test(c.pins[q]?.signal ?? "")) delete c.pins[q];
            }
            setCfg(c);
          }}
        >
          <option value="serial_wire">Serial Wire (SWD, ST-LINK)</option>
          <option value="none">{t("없음")}</option>
        </select>
      </label>
      <p className="dim">{t("시간 기준: SysTick. PA13/PA14를 다른 용도로 쓰면 ST-LINK 디버깅이 끊깁니다.")}</p>
    </>
  );
}

// ------------------------------------------------------------------ code generation

function CodeTab({ code, cfg, canGenerate, generate, done, dirty }: { code: CodeProject | undefined; cfg: CubeConfig; canGenerate: boolean; generate: () => void; done: string | null; dirty: boolean }) {
  const isCube = code?.template === "cube";
  const plan: FileChange[] = useMemo(() => planRegeneration(isCube ? code! : { template: "cube", files: [] }, cfg), [code, cfg, isCube]);
  const [sel, setSel] = useState<string>("Core/Src/main.c");
  const ch = plan.find((p) => p.path === sel) ?? plan[0];
  const lines = useMemo(() => (ch ? foldDiff(diffLines(ch.before ?? "", ch.after)) : []), [ch]);
  const lost = plan.reduce((s, p) => s + p.lostEdits, 0);
  return (
    <div className="cube-code">
      <div className="cube-code-left">
        <p>
          {isCube ? t("설정대로 다시 생성합니다. USER CODE BEGIN/END 사이의 코드는 그대로 남깁니다.") : t("이 설정으로 새 프로젝트(Core/, Drivers/는 고른 STM32CubeF4 버전)를 만들어 코드 탭에 엽니다.")}
        </p>
        <ul className="cube-files" aria-label={t("바뀌는 파일")}>
          {plan.map((p) => {
            const st = diffStats(diffLines(p.before ?? "", p.after));
            const same = p.before === p.after;
            return (
              <li key={p.path}>
                <button className={p.path === ch?.path ? "on" : ""} onClick={() => setSel(p.path)} data-file={p.path}>
                  {p.path.replace(/^Core\//, "")}{" "}
                  <span className={same ? "dim" : "chg"}>{p.before === null ? t("새 파일") : same ? t("같음") : `+${st.added} −${st.removed}`}</span>
                  {p.kept.length > 0 && <span className="keep"> {t("USER CODE {n}곳 유지", { n: p.kept.length })}</span>}
                  {p.orphaned.length > 0 && <span className="orphan"> {t("없어진 영역 {n}", { n: p.orphaned.length })}</span>}
                  {p.lostEdits > 0 && <span className="lost"> {t("영역 밖 수정 {n}줄 사라짐", { n: p.lostEdits })}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        {lost > 0 && <p className="error">{t("USER CODE 영역 밖에서 고친 {n}줄은 다시 생성하면 사라집니다(CubeMX와 같음). 남기려면 영역 안으로 옮기세요.", { n: lost })}</p>}
        {plan.some((p) => p.orphaned.length) && <p className="warn">{t('설정에서 없어진 영역의 코드는 파일 끝 "USER CODE BEGIN Orphaned"에 #if 0으로 옮겨 둡니다.')}</p>}
        <button className="primary" onClick={generate} disabled={!canGenerate || (!dirty && plan.every((p) => p.before === p.after))} data-testid="generate">
          {isCube ? t("코드 생성") : t("프로젝트 만들기")}
        </button>
        {!canGenerate && <p className="error">{t("오류를 먼저 고치세요(아래 목록).")}</p>}
        {done && <p className="ok" data-testid="generated">{done}</p>}
      </div>
      <div className="cube-diff" data-testid="diff">
        {ch && (
          <pre>
            {lines.map((l, i) =>
              l.kind === "skip" ? (
                <div key={i} className="d-skip">
                  {t("⋯ 같은 줄 {n}개", { n: l.count })}
                </div>
              ) : (
                <div key={i} className={`d-${l.kind}`}>
                  <span className="d-sign">{l.kind === "add" ? "+" : l.kind === "del" ? "−" : " "}</span>
                  {l.text}
                </div>
              ),
            )}
          </pre>
        )}
      </div>
    </div>
  );
}

