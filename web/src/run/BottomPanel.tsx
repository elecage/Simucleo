import { lazy, memo, Suspense, useEffect, useState, type ReactNode } from "react";
import type { Runner } from "../sim/useRunner";
import { scopeThrottled, Waveform } from "./Waveform";
import type { ScopeSettings } from "./scopeSettings";
import { RtosView } from "./RtosView";
import { SourceView } from "./SourceView";
import type { SourceUpload } from "../upload/useSourceUpload";
import type { Attached } from "../upload/attach";
import type { CodePanelProps } from "../code/CodePanel";
import { t } from "../i18n";
import { DEFAULT_SETTINGS, SwvView, useSwvState } from "./SwvView";
import type { SwvSettings } from "./swv";
import { Console, Phone } from "./Terminals";
import { FlashView } from "./FlashView";
import { SfrView } from "./SfrView";
import { XmodemSend, type SendFile, type UploadedFile } from "./XmodemSend";

// M33: the code editor and CodeMirror load only when the tab is first opened.
const CodePanel = lazy(() => import("../code/CodePanel"));

/** A fixed tab, or `bt:<part id>` for an HC-05's phone. */
type Tab = "console" | "code" | "source" | "waveform" | "rtos" | "swv" | "flash" | "registers" | "sfr" | "memory" | `bt:${string}`;

/** What changes with every frame: a hidden tab does not redraw for these (M31). */
const LIVE: ReadonlySet<string> = new Set(["frame", "speed", "console", "bluetooth", "memory", "xmodem"]);

/**
 * For `memo`: a tab kept mounted while hidden (the source view, the
 * waveform view) redraws only when shown, or when something other than
 * the running simulation's live state changed (a breakpoint placed, a
 * pause, new firmware). Its frame listeners keep collecting meanwhile.
 */
export function sameWhileHidden<P extends { runner: Runner; active?: boolean }>(a: P, b: P): boolean {
  if (b.active || a.active !== b.active) return false;
  return onlyLiveChanged(a, b);
}
function onlyLiveChanged<P extends { runner: Runner }>(a: P, b: P): boolean {
  for (const k of Object.keys(b) as (keyof P)[]) if (k !== "runner" && a[k] !== b[k]) return false;
  for (const k of Object.keys(b.runner) as (keyof Runner)[]) {
    if (!LIVE.has(k) && a.runner[k] !== b.runner[k]) return false;
  }
  return true;
}
const KeptSource = memo(SourceView, sameWhileHidden);
const KeptWaveform = memo(
  Waveform,
  (a, b) =>
    sameWhileHidden(a, b) ||
    (!!a.active && !!b.active && b.runner.running && scopeThrottled(b.runner.running) && onlyLiveChanged(a, b)),
);

const hex = (v: number, w = 8) => "0x" + (v >>> 0).toString(16).toUpperCase().padStart(w, "0");

export function BottomPanel({
  runner,
  parts = [],
  scope,
  scopeSeq,
  onScope,
  status,
  upload,
  code,
  codeSources,
  codeTabSeq = 0,
  sendFiles = [],
}: {
  runner: Runner;
  parts?: { id: string; kind: string }[];
  /** The project's waveform settings (M25), see `Waveform`. */
  scope?: ScopeSettings;
  scopeSeq?: number;
  onScope?: (s: ScopeSettings) => void;
  /** Items at the right end of the tab row (the offline status, M29). */
  status?: ReactNode;
  /** Project folder / zip uploads (M39): the source tab comes to the front on each. */
  upload?: SourceUpload;
  /** The code tab (M33), without the runner. */
  code?: Omit<CodePanelProps, "runner">;
  /** The sources the loaded ELF was built from in the code tab (M33), for the source view. */
  codeSources?: Attached | null;
  /** Changes when the code tab should come to the front. */
  codeTabSeq?: number;
  /** M37: files the loaded example offers to send over XMODEM. */
  sendFiles?: SendFile[];
}) {
  const [tab, setTab] = useState<Tab>("console");
  // .bin files picked for XMODEM (kept while the console tab is closed).
  const [uploaded, setUploaded] = useState<UploadedFile[]>([]);
  // SWV (Serial Wire Viewer): on, its settings, and the trace so far (kept
  // while other tabs are open).
  const [swvOn, setSwvOn] = useState(false);
  const [swvSettings, setSwvSettings] = useState<SwvSettings>(DEFAULT_SETTINGS);
  const [swvState, clearSwv] = useSwvState(runner, swvOn);
  const { setSwv, ready: simReady } = runner;
  useEffect(() => {
    if (simReady) setSwv(swvOn ? swvSettings : null);
  }, [setSwv, simReady, swvOn, swvSettings]);
  const [codeOpened, setCodeOpened] = useState(false);
  useEffect(() => {
    if (tab === "code") setCodeOpened(true);
  }, [tab]);
  useEffect(() => {
    if (codeTabSeq > 0) setTab("code");
  }, [codeTabSeq]);
  const uploadSeq = upload?.seq ?? 0;
  useEffect(() => {
    if (uploadSeq > 0) setTab("source");
  }, [uploadSeq]);
  // The waveform view keeps its trigger and capture once opened.
  const [scopeOpened, setScopeOpened] = useState(false);
  useEffect(() => {
    if (tab === "waveform") setScopeOpened(true);
  }, [tab]);
  const phones = Object.keys(runner.bluetooth).sort();
  const btTabs: [Tab, string][] = phones.map((id) => [
    `bt:${id}`,
    phones.length > 1 ? t("블루투스 (HC-05 · {id})", { id }) : t("블루투스 (HC-05)"),
  ]);
  // The module was removed: back to the console.
  const btPart = tab.startsWith("bt:") ? tab.slice(3) : null;
  useEffect(() => {
    if (btPart && !runner.bluetooth[btPart]) setTab("console");
  }, [btPart, runner.bluetooth]);
  return (
    <section className="bottom">
      <nav className="tabs">
        {(
          [
            ["console", t("가상 콘솔 (USART2)")],
            ...btTabs,
            ...(code ? ([["code", t("코드")]] as [Tab, string][]) : []),
            ["source", t("소스 (디버그)")],
            ["waveform", t("파형 (프로브)")],
            ["rtos", "RTOS"],
            ["swv", "SWV"],
            ["flash", "FLASH"],
            ["registers", t("레지스터")],
            ["sfr", "SFR"],
            ["memory", t("메모리")],
          ] as [Tab, string][]
        ).map(([id, label]) => (
          <button key={id} className={tab === id ? "tab on" : "tab"} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
        {status}
      </nav>
      <div className="tab-body">
        {tab === "console" && (
          <Console runner={runner}>
            <XmodemSend
              runner={runner}
              files={sendFiles}
              uploaded={uploaded}
              onUpload={(f) => setUploaded((u) => [...u.filter((x) => x.name !== f.name), f])}
            />
          </Console>
        )}
        {btPart && runner.bluetooth[btPart] && <Phone runner={runner} part={btPart} />}
        {/* Kept mounted: breakpoints and added sources survive tab switches. */}
        {code && (tab === "code" || codeOpened) && (
          <div className="tab-keep" hidden={tab !== "code"}>
            <Suspense fallback={<p className="hint">{t("편집기를 불러오는 중…")}</p>}>
              <CodePanel runner={runner} {...code} visible={tab === "code"} />
            </Suspense>
          </div>
        )}
        <div className="tab-keep" hidden={tab !== "source"}>
          <KeptSource runner={runner} upload={upload} built={codeSources ?? null} active={tab === "source"} />
        </div>
        {(tab === "waveform" || scopeOpened) && (
          <div className="tab-keep" hidden={tab !== "waveform"}>
            <KeptWaveform
              runner={runner}
              active={tab === "waveform"}
              parts={parts}
              settings={scope}
              settingsSeq={scopeSeq}
              onSettings={onScope}
            />
          </div>
        )}
        {tab === "rtos" && <RtosView runner={runner} />}
        {tab === "registers" && <Registers runner={runner} />}
        {tab === "sfr" && <SfrView runner={runner} />}
        {tab === "memory" && <Memory runner={runner} />}
        {tab === "flash" && <FlashView runner={runner} />}
        {tab === "swv" && (
          <SwvView
            runner={runner}
            on={swvOn}
            setOn={setSwvOn}
            settings={swvSettings}
            setSettings={setSwvSettings}
            state={swvState}
            clear={clearSwv}
          />
        )}
      </div>
    </section>
  );
}

function Registers({ runner }: { runner: Runner }) {
  const f = runner.frame;
  if (!f) return <p className="hint">{t("펌웨어를 불러오면 레지스터가 보입니다.")}</p>;
  const names = ["R0", "R1", "R2", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "R10", "R11", "R12", "SP", "LR", "PC"];
  const x = f.xpsr >>> 0;
  const flags = ["N", "Z", "C", "V", "Q"].map((n, i) => (x & (1 << (31 - i)) ? n : n.toLowerCase())).join("");
  return (
    <div className="registers">
      <table>
        <tbody>
          {names.map((n, i) => (
            <tr key={n}>
              <th>{n}</th>
              <td>{hex(f.regs[i])}</td>
              <td className="dim">{i === 15 && f.function ? `<${f.function}>` : (f.regs[i] | 0).toString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table>
        <tbody>
          <tr><th>xPSR</th><td>{hex(x)}</td><td className="dim">{flags}</td></tr>
          <tr><th>MSP</th><td>{hex(f.msp)}</td><td /></tr>
          <tr><th>PSP</th><td>{hex(f.psp)}</td><td /></tr>
          <tr><th>{t("모드")}</th><td colSpan={2}>{f.exception ? `Handler (${f.exception})` : "Thread"}</td></tr>
          <tr><th>{t("클럭")}</th><td colSpan={2}>{(f.clockHz / 1e6).toFixed(1)} MHz</td></tr>
        </tbody>
      </table>
    </div>
  );
}

function Memory({ runner }: { runner: Runner }) {
  const [addrText, setAddrText] = useState("0x20000000");
  const addr = (parseInt(addrText, 16) || 0) >>> 0;
  const timeMs = runner.frame?.timeMs;
  const { readMemory } = runner;
  // Refresh with every frame while this tab is open.
  useEffect(() => {
    readMemory(addr & ~0xf, 256);
  }, [addr, timeMs, readMemory]);
  const mem = runner.memory;
  const rows = [];
  if (mem) {
    for (let r = 0; r < mem.bytes.length; r += 16) {
      const chunk = Array.from(mem.bytes.slice(r, r + 16));
      rows.push(
        <tr key={r}>
          <th>{hex(mem.addr + r)}</th>
          <td>{chunk.map((b) => b.toString(16).padStart(2, "0")).join(" ")}</td>
          <td className="dim">{chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : ".")).join("")}</td>
        </tr>,
      );
    }
  }
  return (
    <div className="memory">
      <label>
        {t("주소")}{" "}
        <input value={addrText} onChange={(e) => setAddrText(e.target.value)} aria-label={t("메모리 주소")} />
      </label>
      <span className="hint">{t(" 0x08000000 플래시 · 0x20000000 SRAM · 0x40000000 Peripheral")}</span>
      <table>
        <tbody>{rows}</tbody>
      </table>
    </div>
  );
}
