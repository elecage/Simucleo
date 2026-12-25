// What goes on inside the board: the desktop's RTOS, register, SFR, memory,
// SWV and FLASH tabs, one at a time. Only the one on screen is drawn (each
// asks the simulator for its values); the SWV trace goes on behind the others.
import { useEffect, useState, type ReactNode } from "react";
import { Memory, Registers } from "../run/CoreViews";
import { FlashView } from "../run/FlashView";
import { RtosView } from "../run/RtosView";
import { SfrView } from "../run/SfrView";
import { DEFAULT_SETTINGS, SwvView, useSwvState } from "../run/SwvView";
import type { SwvSettings } from "../run/swv";
import type { Runner } from "../sim/useRunner";
import { t } from "../i18n";

type View = "rtos" | "registers" | "sfr" | "memory" | "swv" | "flash";

/** The view an example's "해 보기" speaks of, if any. */
const named = (tips: string): View | null => (/\bSWV\b/.test(tips) ? "swv" : /\bSFR\b/.test(tips) ? "sfr" : /\bRTOS\b/.test(tips) ? "rtos" : null);

export default function Inside({ runner, active, tips, b1 }: { runner: Runner; active: boolean; tips: string; b1?: ReactNode }) {
  const rtos = !!runner.frame?.rtos;
  const [chosen, setChosen] = useState<View | null>(() => named(tips));
  const view = chosen ?? (rtos ? "rtos" : "registers");
  const [swvOn, setSwvOn] = useState(false);
  const [settings, setSettings] = useState<SwvSettings>(DEFAULT_SETTINGS);
  const [trace, clear] = useSwvState(runner, swvOn);
  const { setSwv, ready } = runner;
  useEffect(() => {
    if (ready) setSwv(swvOn ? settings : null);
  }, [setSwv, ready, swvOn, settings]);
  // The simulator outlives this screen: no trace for the next circuit.
  useEffect(() => () => setSwv(null), [setSwv]);

  const views: [View, string][] = [
    ...(rtos || view === "rtos" ? [["rtos", "RTOS"] as [View, string]] : []),
    ["registers", t("레지스터")],
    ["sfr", "SFR"],
    ["memory", t("메모리")],
    ["swv", "SWV"],
    ["flash", "FLASH"],
  ];
  return (
    <div className="inside brief" data-testid="inside">
      <div className="chips" role="group" aria-label={t("보드 속")}>
        {views.map(([id, label]) => (
          <button key={id} className={view === id ? "on" : ""} aria-pressed={view === id} onClick={() => setChosen(id)}>{label}</button>
        ))}
      </div>
      {active && (
        <div className="inside-view">
          {(view === "rtos" || view === "sfr") && b1}
          {view === "rtos" && <RtosView runner={runner} />}
          {view === "registers" && <Registers runner={runner} />}
          {view === "sfr" && <SfrView runner={runner} />}
          {view === "memory" && <Memory runner={runner} phone />}
          {view === "swv" && <SwvView runner={runner} on={swvOn} setOn={setSwvOn} settings={settings} setSettings={setSettings} state={trace} clear={clear} />}
          {view === "flash" && <FlashView runner={runner} />}
        </div>
      )}
    </div>
  );
}
