// The console's numbers over time, one small graph for each (they have other
// units), under one another on one axis of time; and all of them as a CSV file.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { csvCell } from "../lessons/teacher";
import type { Runner } from "../sim/useRunner";
import { handOver } from "./handOver";
import { bounds, PrintedLog, thin } from "./series";

/** Collects from the start, whether it is looked at or not. */
export function usePrinted(runner: Runner): PrintedLog {
  const [log] = useState(() => new PrintedLog());
  const { onFrame, loadGen } = runner;
  useEffect(() => log.clear(), [log, loadGen]);
  useEffect(() => onFrame((e) => e.console && log.add(e.frame.timeMs, e.console)), [log, onFrame]);
  return log;
}

const SPANS = [10, 60, 0];
const HEIGHT = 72;
const TOP = 6;
/** Room for the axis values. */
const LEFT = 48;
const RIGHT = 8;

const short = (v: number) => (Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4))));

export function Plot({ log, name, now }: { log: PrintedLog; name: string; now: number }) {
  const [, tick] = useState(0);
  const [span, setSpan] = useState(10);
  /** Chosen by hand; null: the liveliest. */
  const [picked, setPicked] = useState<string[] | null>(null);
  /** Where the finger is, in time (ms). */
  const [at, setAt] = useState<number | null>(null);
  const [width, setWidth] = useState(320);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(timer);
  }, []);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(160, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [log.names.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = (picked ?? log.liveliest()).filter((n) => log.names.includes(n));
  const last = Math.max(now, log.rows.at(-1)?.at ?? 0);
  const first = log.rows[0]?.at ?? 0;
  const from = span ? Math.max(first, last - span * 1000) : first;
  const to = Math.max(last, from + 1000);
  const plot = width - LEFT - RIGHT;
  const x = (ms: number) => LEFT + ((ms - from) / (to - from)) * plot;
  const graphs = shown.map((n) => {
    const points = log.points(n, from);
    const [low, high] = bounds(points.map(([, v]) => v));
    const y = (v: number) => TOP + (1 - (v - low) / (high - low)) * (HEIGHT - 2 * TOP);
    const near = at === null || !points.length ? points.at(-1) : points.reduce((a, b) => (Math.abs(b[0] - at) < Math.abs(a[0] - at) ? b : a));
    return { n, points, low, high, y, near };
  });
  const seconds = (ms: number) => t("{n}초", { n: (ms / 1000).toFixed(to - from < 20_000 ? 1 : 0) });
  const aim = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.min(to, Math.max(from, from + ((e.clientX - r.left - LEFT) / plot) * (to - from))));
  };
  const save = () => void handOver(`${name}.csv`, new Blob([log.csv(csvCell)], { type: "text/csv" }));

  if (!log.names.length)
    return (
      <p className="touch-hint" data-testid="plot-empty">
        {t("콘솔에 숫자가 나오면 여기에 그래프로 그립니다. 코드에서 printf로 값을 찍어 보세요. 예:")} <code>{'printf("temp %.1f C\\r\\n", temp);'}</code>
      </p>
    );
  return (
    <div className="plot" data-testid="plot">
      <div className="chips" role="group" aria-label={t("그릴 값")}>
        {[...log.useful(), ...shown.filter((n) => !log.useful().includes(n))].map((n) => (
          <button key={n} className={shown.includes(n) ? "on" : ""} aria-pressed={shown.includes(n)} onClick={() => setPicked(shown.includes(n) ? shown.filter((x) => x !== n) : log.names.filter((x) => x === n || shown.includes(x)))}>
            {n}
          </button>
        ))}
      </div>
      <div className="plot-do">
        <span role="group" aria-label={t("보는 길이")} className="chips">
          {SPANS.map((s) => (
            <button key={s} className={span === s ? "on" : ""} aria-pressed={span === s} onClick={() => setSpan(s)}>
              {s === 60 ? t("1분") : s ? t("{n}초", { n: s }) : t("전체")}
            </button>
          ))}
        </span>
        <button onClick={save}>{t("CSV로 저장")}</button>
      </div>
      <div ref={box}>
        {!shown.length && <p className="touch-hint">{t("위에서 그릴 값을 고르세요.")}</p>}
        {graphs.map(({ n, points, low, high, y, near }) => (
          <figure key={n} data-series={n}>
            <figcaption>
              <span>{n}</span> <b data-testid="plot-value">{near ? short(near[1]) : "–"}</b>
              {at !== null && near && <small> {seconds(near[0])}</small>}
            </figcaption>
            <svg
              width={width}
              height={HEIGHT}
              role="img"
              aria-label={t("{name}의 그래프, {low}에서 {high}까지", { name: n, low: short(low), high: short(high) })}
              onPointerDown={aim}
              onPointerMove={(e) => (e.buttons || e.pointerType === "mouse") && aim(e)}
              onPointerLeave={() => setAt(null)}
              onPointerCancel={() => setAt(null)}
              onPointerUp={(e) => e.pointerType !== "mouse" && setAt(null)}
            >
              {[high, low].map((v) => (
                <g key={v}>
                  <line x1={LEFT} x2={width - RIGHT} y1={y(v)} y2={y(v)} className="plot-grid" />
                  <text x={LEFT - 6} y={y(v) + 4} textAnchor="end">{short(v)}</text>
                </g>
              ))}
              <polyline points={thin(points, plot).map(([ms, v]) => `${x(ms).toFixed(1)},${y(v).toFixed(1)}`).join(" ")} className="plot-line" />
              {at !== null && <line x1={x(at)} x2={x(at)} y1={0} y2={HEIGHT} className="plot-aim" />}
              {near && <circle cx={x(near[0])} cy={y(near[1])} r={4} className="plot-dot" />}
            </svg>
          </figure>
        ))}
        {shown.length > 0 && <div className="plot-time" style={{ marginLeft: LEFT, marginRight: RIGHT }}><span>{seconds(from)}</span><span>{seconds(to)}</span></div>}
      </div>
      {log.cut !== null && <p className="touch-hint" data-testid="plot-cut">{t("오래 기록해서 앞부분은 지워졌습니다. {n}초부터 남아 있습니다.", { n: (log.cut / 1000).toFixed(0) })}</p>}
      <button className="plot-clear" onClick={() => { log.clear(); setPicked(null); }}>{t("기록 지우기")}</button>
      <p className="touch-hint">{t("시간은 시뮬레이션 안의 시간입니다. 그래프를 누르면 그때의 값이 나옵니다.")}</p>
    </div>
  );
}
