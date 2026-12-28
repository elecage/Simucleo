import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import type { Runner } from "../sim/useRunner";
import { KeptSource, KeptWaveform } from "./kept";
import type { ScopeSettings } from "./scopeSettings";
import { RtosView } from "./RtosView";
import type { SourceUpload } from "../upload/useSourceUpload";
import type { Attached } from "../upload/attach";
import type { CodePanelProps } from "../code/CodePanel";
import { t } from "../i18n";
import { DEFAULT_SETTINGS, SwvView, useSwvState } from "./SwvView";
import type { SwvSettings } from "./swv";
import { Console, Phone, Usb, usbTabs } from "./Terminals";
import { Memory, Registers } from "./CoreViews";
import { FlashView } from "./FlashView";
import { SfrView } from "./SfrView";
import { XmodemSend, type SendFile, type UploadedFile } from "./XmodemSend";

// M33: the code editor and CodeMirror load only when the tab is first opened.
const CodePanel = lazy(() => import("../code/CodePanel"));

/** A fixed tab, `bt:<part id>` for an HC-05's phone, or `usb:<part id>`. */
type Tab = "console" | "code" | "source" | "waveform" | "rtos" | "swv" | "flash" | "registers" | "sfr" | "memory" | `bt:${string}` | `usb:${string}`;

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
  const usbPart = tab.startsWith("usb:") ? tab.slice(4) : null;
  useEffect(() => {
    if (usbPart && !runner.usb[usbPart]) setTab("console");
  }, [usbPart, runner.usb]);
  return (
    <section className="bottom">
      <nav className="tabs">
        {(
          [
            ["console", t("가상 콘솔 (USART2)")],
            ...btTabs,
            ...usbTabs(runner),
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
        {usbPart && runner.usb[usbPart] && <Usb runner={runner} part={usbPart} />}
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
