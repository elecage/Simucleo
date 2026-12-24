import { useCallback, useEffect, useState } from "react";
import type { Runner } from "../sim/useRunner";
import { usePerf } from "../sim/perfStore";
import { formatRatio } from "../sim/perf";
import { t } from "../i18n";
import { ExampleGallery } from "./ExampleGallery";
import { exampleText, groupExamples, type Example } from "./examples";

export type { Example };

const SPEEDS: [string, number][] = [
  ["×0.01", 0.01],
  ["×0.1", 0.1],
  ["×0.5", 0.5],
  [t("×1 실시간"), 1],
  ["×2", 2],
  ["×10", 10],
  [t("최대"), Infinity],
];

/** Example firmware bundled with the site (built in CI). */
export function useExamples(): Example[] {
  const [examples, setExamples] = useState<Example[]>([]);
  useEffect(() => {
    fetch("./examples/index.json")
      .then((r) => (r.ok ? r.json() : []))
      .then(setExamples, () => setExamples([]));
  }, []);
  return examples;
}

export function RunControls({
  runner,
  examples,
  onExampleProject,
  onUserLoad,
  pending = false,
}: {
  runner: Runner;
  examples: Example[];
  /** Load an example: its wiring, if it comes with one, and its firmware. */
  onExampleProject: (ex: Example) => void;
  /** Firmware uploaded here: newer than any load still on its way. */
  onUserLoad?: () => void;
  /** Other firmware is on its way: the loaded one belongs to the circuit before. */
  pending?: boolean;
}) {
  const [speedLabel, setSpeedLabel] = useState(t("×1 실시간"));
  const f = runner.frame;
  // What the screen shows (M31): the slower of the worker's pace and the page's.
  const shown = usePerf().ratio;
  const loaded = runner.firmware !== null;

  const loadExample = (file: string) => {
    const ex = examples.find((e) => e.file === file);
    if (ex) onExampleProject(ex);
  };
  const [gallery, setGallery] = useState(false);
  const closeGallery = useCallback(() => setGallery(false), []);

  const statusText = !runner.ready
    ? t("시뮬레이터 로딩 중…")
    : runner.loadError
      ? t("로드 실패: {error}", { error: runner.loadError })
      : loaded && f
        ? `${runner.firmware} · ${(f.timeMs / 1000).toFixed(3)} s · ${(f.clockHz / 1e6).toFixed(1)} MHz` +
          (runner.running ? t(" · 실제 {ratio}", { ratio: formatRatio(shown ?? runner.speed) }) : "")
        : t("펌웨어(ELF)를 올리거나 예제를 고르세요");
  return (
    <div className="run-controls">
      <label className="file-btn">
        {t("ELF 업로드")}
        <input
          type="file"
          accept=".elf"
          hidden
          data-testid="elf-input"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) {
              onUserLoad?.();
              runner.load(file.name, await file.arrayBuffer());
            }
            e.target.value = "";
          }}
        />
      </label>
      {examples.length > 0 && (
        <span className="example-pick">
          <button className="gallery-open" onClick={() => setGallery(true)} title={t("분류와 검색으로 예제 고르기")}>
            {t("📂 예제")}
          </button>
          <select
            aria-label={t("예제 펌웨어")}
            value=""
            onChange={(e) => loadExample(e.target.value)}
            title={t("이름으로 바로 고르기")}
          >
            <option value="">{t("바로 고르기…")}</option>
            {groupExamples(examples).map(([label, list]) => (
              <optgroup key={label} label={label}>
                {list.map((ex) => (
                  <option key={ex.file} value={ex.file} title={exampleText(ex).summary}>
                    {exampleText(ex).title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </span>
      )}
      {gallery && (
        <ExampleGallery
          examples={examples}
          onClose={closeGallery}
          onPick={(file) => {
            setGallery(false);
            loadExample(file);
          }}
        />
      )}
      {/* Run and Pause share one width, the wider label's (the other is laid
          out but hidden, and not part of the button's name): starting the
          simulation must not reflow the toolbar. */}
      {runner.running ? (
        <button className="run-toggle" onClick={() => runner.pause()}>
          <span>{t("⏸ 일시정지")}</span>
          <span className="ghost" aria-hidden="true">{t("▶ 실행")}</span>
        </button>
      ) : (
        <button className="run-toggle" onClick={runner.run} disabled={!loaded || pending || !!f?.stopped}>
          <span>{t("▶ 실행")}</span>
          <span className="ghost" aria-hidden="true">{t("⏸ 일시정지")}</span>
        </button>
      )}
      <button onClick={runner.reset} disabled={!loaded || pending} title={t("B2 RESET 버튼과 같습니다")}>
        {t("⟲ 리셋")}
      </button>
      <select
        aria-label={t("실행 속도")}
        value={speedLabel}
        onChange={(e) => {
          setSpeedLabel(e.target.value);
          runner.setSpeed(SPEEDS.find(([l]) => l === e.target.value)![1]);
        }}
      >
        {SPEEDS.map(([l]) => (
          <option key={l}>{l}</option>
        ))}
      </select>
      {/* One line, cut with "…" when the toolbar is narrow (the whole text is
          its tooltip): the clock and real-time ratio that appear once it runs
          must not wrap the toolbar onto another row. */}
      <span className="status run-status" data-testid="run-status" title={statusText}>
        {statusText}
      </span>
    </div>
  );
}
