import { colorCode, formatOhms, parseOhms, TEMPCOS, TOLERANCES, type BandCount } from "./ohms";
import { LED_R, Light, lightColor } from "./light";
import { PITCH, type PartDef } from "./types";
import { t } from "../i18n";

const LED_COLORS: Record<string, string> = {
  red: "#ff2a2a", green: "#2aff5a", yellow: "#ffe02a", blue: "#3a7bff", white: "#ffffff",
};

/** What shines: the white LED slightly bluish, so it shows on white. */
const LED_LIGHT: Record<string, string> = { yellow: "#ffc400", white: "#cfe4ff" };

/** Red ring that blinks while a part carries too much current. */
const Overcurrent = ({ cx, cy, r }: { cx: number; cy: number; r: number }) => (
  <circle cx={cx} cy={cy} r={r} className="overcurrent" data-overcurrent="1">
    <title>{t("전류가 너무 큽니다 — 저항을 직렬로 넣으세요")}</title>
  </circle>
);

export const led5mm: PartDef = {
  kind: "led-5mm",
  name: "LED 5mm",
  category: "output",
  description: t("긴 다리(A, +)가 애노드. 저항과 직렬로 연결하세요."),
  w: 1,
  h: 3,
  pins: [
    { id: "A", x: 1, y: 3, label: t("Anode (+, 긴 다리)") },
    { id: "K", x: 0, y: 3, label: t("Cathode (−, 짧은 다리)") },
  ],
  props: { color: "red" },
  propOptions: { color: ["red", "green", "yellow", "blue", "white"] },
  render: (props, visual) => {
    const color = LED_COLORS[String(props.color)] ?? LED_COLORS.red;
    const b = visual.burnt ? 0 : visual.brightness ?? 0;
    return (
      <g data-brightness={b.toFixed(2)}>
        {visual.overcurrent && <Overcurrent cx={0.5 * PITCH} cy={0.6 * PITCH} r={1.4 * PITCH} />}
        {/* Cathode: short straight leg. Anode: the longer leg, drawn with a bend. */}
        <line x1={0} y1={1.5 * PITCH} x2={0} y2={3 * PITCH} className="lead" />
        <polyline
          points={`${PITCH},${1.5 * PITCH} ${PITCH},${1.9 * PITCH} ${1.35 * PITCH},${2.25 * PITCH} ${PITCH},${2.6 * PITCH} ${PITCH},${3 * PITCH}`}
          className="lead"
          fill="none"
        />
        <path
          d={`M ${-0.3 * PITCH} ${1.3 * PITCH} V ${0.3 * PITCH} A ${0.8 * PITCH} ${0.8 * PITCH} 0 0 1 ${1.3 * PITCH} ${0.3 * PITCH} V ${1.3 * PITCH} Z`}
          fill={color}
          className={visual.burnt ? "led-body burnt" : "led-body"}
          style={{ opacity: 0.55 + 0.45 * b }}
        />
        {/* Rim, flat on the cathode side like a real 5 mm LED. */}
        <path
          d={`M ${-0.3 * PITCH} ${1.3 * PITCH} H ${1.3 * PITCH} A ${0.25 * PITCH} ${0.1 * PITCH} 0 0 1 ${1.3 * PITCH} ${1.55 * PITCH} H ${-0.3 * PITCH} Z`}
          fill={color}
          className="led-body"
          style={{ opacity: 0.75 }}
        />
        <line x1={-0.3 * PITCH} y1={1.25 * PITCH} x2={-0.3 * PITCH} y2={1.6 * PITCH} className="led-flat" />
        <text x={1.6 * PITCH} y={2.95 * PITCH} className="polarity plus">+</text>
        <text x={-0.75 * PITCH} y={2.95 * PITCH} className="polarity minus">−</text>
        <Light x={0.5 * PITCH} y={0.45 * PITCH} r={LED_R} color={LED_LIGHT[String(props.color)] ?? color} level={b} rays />
      </g>
    );
  },
};

const BAND_HEX: Record<string, string> = {
  black: "#111", brown: "#7a3e12", red: "#d22", orange: "#f80", yellow: "#ee0",
  green: "#2a2", blue: "#24f", violet: "#a3f", grey: "#888", white: "#fff",
  gold: "#c9a227", silver: "#c0c0c0", pink: "#ff69b4",
};

export const resistor: PartDef = {
  kind: "resistor",
  name: t("저항"),
  category: "basic",
  w: 4,
  h: 0,
  pins: [
    { id: "1", x: 0, y: 0 },
    { id: "2", x: 4, y: 0 },
  ],
  description:
    t("색띠는 IEC 60062 규격: 3띠(유효숫자 2 + 승수, ±20%), 4띠(+ 오차), 5띠(유효숫자 3 + 승수 + 오차), 6띠(+ 온도계수). 왼쪽부터 읽고, 떨어져 있는 띠가 오차입니다."),
  props: { ohms: "220", bands: "4", tolerance: "5%", tempco: "100" },
  propOptions: {
    ohms: ["100", "220", "330", "470", "1k", "2.2k", "4.7k", "10k", "100k", "1M"],
    bands: ["3", "4", "5", "6"],
    tolerance: TOLERANCES,
    tempco: TEMPCOS,
  },
  render: (props) => {
    const r = parseOhms(props.ohms);
    const n = Number(props.bands) as BandCount;
    const bands: BandCount = n === 3 || n === 5 || n === 6 ? n : 4;
    const code = r ? colorCode(r, bands, String(props.tolerance), String(props.tempco)) : null;
    // Spread the bands over the body; the tolerance band stands apart.
    const k = code?.colors.length ?? 0;
    const gap = code && code.gapBefore >= 0 ? 0.5 : 0;
    const w = 0.2;
    const step = Math.min(0.45, (1.7 - w) / Math.max(1, k - 1 + gap));
    const precision = bands >= 5; // metal film: blue body
    return (
      <g data-bands={code?.colors.join(",") ?? "invalid"}>
        <line x1={0} y1={0} x2={4 * PITCH} y2={0} className="lead" />
        <rect
          x={0.9 * PITCH} y={-0.45 * PITCH} width={2.2 * PITCH} height={0.9 * PITCH} rx={4}
          className={precision ? "resistor-body film" : "resistor-body"}
        />
        {code?.colors.map((c, i) => (
          <rect
            key={i}
            x={(1.1 + i * step + (code.gapBefore >= 0 && i >= code.gapBefore ? gap * step : 0)) * PITCH}
            y={-0.45 * PITCH} width={w * PITCH} height={0.9 * PITCH}
            fill={BAND_HEX[c]}
          />
        ))}
        <text x={2 * PITCH} y={-0.75 * PITCH} textAnchor="middle" className={r ? "silk small value" : "silk small value bad"}>
          {r ? `${formatOhms(r)}${bands === 3 ? " ±20%" : ` ±${props.tolerance}`}` : `? ${String(props.ohms)}`}
        </text>
      </g>
    );
  },
};

export const tactSwitch: PartDef = {
  kind: "tact-switch",
  pressable: "button",
  name: t("택트 스위치"),
  category: "input",
  description: t("누르는 동안 위(1a·1b)와 아래(2a·2b)가 연결됩니다. 실행 중 클릭해서 누르세요. bounce를 on으로 바꾸면 실제 스위치처럼 누르고 뗄 때 접점이 몇 ms 동안 붙었다 떨어졌다 합니다(바운싱)."),
  // A 6 × 6 mm switch: legs 0.3" apart both ways, so it straddles the
  // breadboard's centre channel (1a·1b in row e, 2a·2b in row f) like a
  // real one (M38).
  w: 3,
  h: 3,
  pins: [
    { id: "1a", x: 0, y: 0 }, { id: "1b", x: 3, y: 0 },
    { id: "2a", x: 0, y: 3 }, { id: "2b", x: 3, y: 3 },
  ],
  buses: [["1a", "1b"], ["2a", "2b"]],
  props: { bounce: "off" },
  propOptions: { bounce: ["off", "on"] },
  render: (_props, visual) => (
    <g>
      <rect x={-0.2 * PITCH} y={-0.2 * PITCH} width={3.4 * PITCH} height={3.4 * PITCH} rx={2} className="btn-body" />
      <g data-action="press" className="board-button">
        <circle cx={1.5 * PITCH} cy={1.5 * PITCH} r={(visual.pressed ? 0.95 : 1.05) * PITCH} className="btn-cap" />
      </g>
    </g>
  ),
};

/**
 * The same switch as it is on the table, for "실물 보드로 만들기" only: its legs
 * are 4.5 mm (two holes) apart along the board, and the two that face each
 * other across the channel are the ones joined inside. The contacts keep
 * their numbers; what is where differs (src/phone/real/table.ts).
 */
export const tactSwitch6mm: PartDef = {
  ...tactSwitch,
  kind: "tact-switch-6mm",
  w: 2,
  pins: [
    { id: "1a", x: 0, y: 0 }, { id: "1b", x: 0, y: 3 },
    { id: "2a", x: 2, y: 0 }, { id: "2b", x: 2, y: 3 },
  ],
  render: () => (
    <g>
      <rect x={-0.2 * PITCH} y={-0.2 * PITCH} width={2.4 * PITCH} height={3.4 * PITCH} rx={2} className="btn-body" />
      <circle cx={PITCH} cy={1.5 * PITCH} r={0.8 * PITCH} className="btn-cap" />
    </g>
  ),
};

export const rgbLed: PartDef = {
  kind: "rgb-led",
  name: "RGB LED",
  category: "output",
  description: t("R·G·B 각각 저항을 거쳐 연결. 공통 단자(COM)는 캐소드형이면 GND, 애노드형이면 3V3."),
  w: 3,
  h: 3,
  pins: [
    { id: "R", x: 0, y: 3, label: "R" },
    { id: "COM", x: 1, y: 3, label: t("COM (공통, 가장 긴 다리)") },
    { id: "G", x: 2, y: 3, label: "G" },
    { id: "B", x: 3, y: 3, label: "B" },
  ],
  props: { common: "cathode" },
  propOptions: { common: ["cathode", "anode"] },
  render: (props, visual) => {
    const [r, g, b] = visual.channels ?? [0, 0, 0];
    const max = Math.max(r, g, b);
    const mix = `rgb(${Math.round(255 * (0.35 + 0.65 * r))}, ${Math.round(255 * (0.35 + 0.65 * g))}, ${Math.round(255 * (0.35 + 0.65 * b))})`;
    return (
      <g data-rgb={[r, g, b].map((x) => x.toFixed(2)).join(",")}>
        {[0, 1, 2, 3].map((i) => (
          <line key={i} x1={i * PITCH} y1={1.4 * PITCH} x2={i * PITCH} y2={3 * PITCH} className="lead" />
        ))}
        {["R", props.common === "anode" ? "+" : "−", "G", "B"].map((t, i) => (
          <text key={i} x={i * PITCH + 2} y={2.4 * PITCH} className={i === 1 ? "polarity pin-tag" : "silk small pin-tag"}>
            {t}
          </text>
        ))}
        {visual.overcurrent && <Overcurrent cx={1.5 * PITCH} cy={0.6 * PITCH} r={1.8 * PITCH} />}
        <path
          d={`M ${0.4 * PITCH} ${1.5 * PITCH} V ${0.4 * PITCH} A ${1.1 * PITCH} ${1.1 * PITCH} 0 0 1 ${2.6 * PITCH} ${0.4 * PITCH} V ${1.5 * PITCH} Z`}
          fill={max > 0 ? mix : "#e8eef2"}
          className="led-body"
          style={{ opacity: 0.6 + 0.4 * max }}
        />
        <Light x={1.5 * PITCH} y={0.55 * PITCH} r={1.2 * LED_R} color={lightColor(r, g, b)} level={max} rays />
      </g>
    );
  },
};

/** Sound waves next to a buzzer that is sounding. */
export const Waves = ({ x, y }: { x: number; y: number }) => (
  <g className="sound-waves">
    {[1, 2, 3].map((i) => (
      <path key={i} d={`M ${x + i * 3} ${y - i * 3} Q ${x + i * 5} ${y} ${x + i * 3} ${y + i * 3}`} />
    ))}
  </g>
);

function buzzer(kind: string, name: string, description: string): PartDef {
  return {
    kind,
    name,
    category: "output",
    description,
    w: 2,
    h: 3,
    pins: [
      { id: "+", x: 0, y: 3, label: t("+ (긴 다리)") },
      { id: "-", x: 2, y: 3, label: "−" },
    ],
    render: (_props, visual) => {
      const on = (visual.on ?? 0) > 0.02;
      return (
        <g data-sounding={on ? "1" : "0"} data-freq={visual.freq ? Math.round(visual.freq) : ""}>
          <line x1={0} y1={1.6 * PITCH} x2={0} y2={3 * PITCH} className="lead" />
          <line x1={2 * PITCH} y1={1.6 * PITCH} x2={2 * PITCH} y2={3 * PITCH} className="lead" />
          <circle cx={PITCH} cy={0.8 * PITCH} r={1.25 * PITCH} className="buzzer-body" />
          <circle cx={PITCH} cy={0.8 * PITCH} r={0.25 * PITCH} className="buzzer-hole" />
          <text x={-0.75 * PITCH} y={2.95 * PITCH} className="polarity plus">+</text>
          <text x={2.25 * PITCH} y={2.95 * PITCH} className="polarity minus">−</text>
          {on && <Waves x={2.4 * PITCH} y={0.8 * PITCH} />}
          {visual.freq !== undefined && (
            <text x={PITCH} y={-0.7 * PITCH} textAnchor="middle" className="silk small">{Math.round(visual.freq)} Hz</text>
          )}
        </g>
      );
    },
  };
}

export const buzzerActive = buzzer(
  "buzzer-active",
  t("능동 부저"),
  t("전원이 들어오면 스스로 일정한 음을 냅니다 (HIGH = 소리)."),
);
export const buzzerPassive = buzzer(
  "buzzer-passive",
  t("수동 부저"),
  t("주파수를 직접 만들어야 소리가 납니다 (PWM/토글). 음높이 = 신호 주파수."),
);
