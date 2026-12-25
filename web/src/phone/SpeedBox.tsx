// How fast the simulation goes on this phone, why it is behind, and
// performance mode (sim/perfStore.ts), which draws less.
import { t } from "../i18n";
import { formatRatio, type PerfMode } from "../sim/perf";
import { setPerfMode, usePerf } from "../sim/perfStore";
import { Back } from "./back";
import { behindBy } from "./speed";

const MODES: [PerfMode, string, string][] = [
  ["auto", t("자동"), t("늦어지면 화면을 덜 자주 그립니다.")],
  ["on", t("켜기"), t("언제나 화면을 가볍게 그립니다. 배터리도 덜 씁니다.")],
  ["off", t("끄기"), t("언제나 모든 장면을 그립니다.")],
];

export function SpeedBox({ running, onCheck, onClose }: { running: boolean; onCheck?: () => void; onClose: () => void }) {
  const perf = usePerf();
  const p = running ? perf : { ...perf, ratio: null };
  const why = behindBy(p);
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t("시뮬레이션 속도")}>
      <Back to={onClose} />
      <div className="overlay-box speed-box">
        <header>
          <b>{t("시뮬레이션 속도")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <p data-testid="speed-now">
          {p.ratio === null ? t("지금은 멈춰 있습니다. 실행하면 속도가 나옵니다.")
            : why === null ? t("실제 시간의 {ratio}로 돕니다. 제 속도입니다.", { ratio: formatRatio(p.ratio) })
            : t("실제 시간의 {ratio}로 돕니다. 1초가 {s}초쯤 걸립니다.", { ratio: formatRatio(p.ratio), s: (1 / Math.max(p.ratio, 0.01)).toFixed(1) })}
        </p>
        {why && (
          <p className="touch-hint">
            {why === "drawing" ? t("화면을 그리는 일이 많아서 늦습니다. 성능 모드를 켜면 빨라집니다.") : t("이 회로를 계산하는 일이 이 폰에는 많습니다. 화면을 덜 그려도 크게 빨라지지 않습니다. 다른 앱을 닫고, 절전 모드를 끄고 다시 해 보세요.")}{" "}
            {t("느리게 흘러도 결과와 채점은 같습니다.")}
          </p>
        )}
        <fieldset>
          <legend>{t("성능 모드")}{p.lite && ` · ${t("지금 켜져 있음")}`}</legend>
          {MODES.map(([mode, label, say]) => (
            <label key={mode} className="task-choice">
              <input type="radio" name="speed-mode" checked={p.mode === mode} onChange={() => setPerfMode(mode)} />
              <span>{label}<small>{say}</small></span>
            </label>
          ))}
        </fieldset>
        {onCheck && <button onClick={onCheck}>{t("📋 이 폰 점검하기")}</button>}
      </div>
    </div>
  );
}
