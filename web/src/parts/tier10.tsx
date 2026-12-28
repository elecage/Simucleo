// Tier 10 parts (M40): modules for smart home, everyday and robot projects.
// Their models are in crates/circuit/src/tier10.rs. Each has a slider or a
// button on its drawing for the thing a person would do to it.
import type { ReactNode } from "react";
import { holdValues } from "./controls";
import tables from "./robot-tracks.json";
import { PITCH, type PartControl, type PartDef, type PinDef, type VisualState } from "./types";
import { t } from "../i18n";

const P = PITCH;
const num = (v: string | number | undefined, d = 0) => (v === undefined || Number.isNaN(Number(v)) ? d : Number(v));
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

const NoPower = ({ x, y }: { x: number; y: number }) => (
  <text x={x} y={y} textAnchor="middle" className="silk small unpowered" data-unpowered="1">
    {t("전원 부족")}
  </text>
);

/** Pins along the bottom edge from x0, their names as labels. */
const row = (ids: string[], x0: number, y: number, labels: Record<string, string> = {}): PinDef[] =>
  ids.map((id, i) => ({ id, x: x0 + i, y, label: labels[id] ?? id }));

/** `bare`: names on the canvas itself, below a part without a circuit board. */
const PinNames = ({ pins, y, bare }: { pins: PinDef[]; y: number; bare?: boolean }) => (
  <>
    {pins.map((p) => (
      <text key={p.id} x={p.x * P} y={y} textAnchor="middle" className={bare ? "silk module-label bare" : "silk module-label"}>
        {p.id}
      </text>
    ))}
  </>
);

// ------------------------------------------------------- slider on a part

interface Bar {
  prop: string;
  min: number;
  max: number;
  step: number;
  /** The prop that sets another end of the scale than `max`. */
  maxProp?: string;
  /** Track from x0 to x1 at y, in grid steps. */
  x0: number;
  x1: number;
  y: number;
}

const barMax = (b: Bar, props: Record<string, string | number>) => (b.maxProp ? num(props[b.maxProp], b.max) : b.max);

const barControl = (b: Bar): PartControl => ({
  hint: t("손잡이를 좌우로 끌어 값을 바꾸세요. 휠을 돌리면 조금씩 바뀝니다."),
  start(p, props) {
    const max = barMax(b, props);
    const at = (x: number) => {
      const v = b.min + (clamp(x / P, b.x0, b.x1) - b.x0) * ((max - b.min) / (b.x1 - b.x0));
      return { [b.prop]: Number((Math.round(v / b.step) * b.step).toFixed(4)) };
    };
    return { set: at(p.x), move: (q) => at(q.x) };
  },
  wheel(deltaY, props) {
    const v = num(props[b.prop], b.min) - Math.sign(deltaY) * b.step;
    return { [b.prop]: Number(clamp(v, b.min, barMax(b, props)).toFixed(4)) };
  },
});

function BarView({ bar, value, unit, held }: { bar: Bar; value: number; unit: string; held: boolean }) {
  const x = (bar.x0 + ((clamp(value, bar.min, bar.max) - bar.min) / (bar.max - bar.min)) * (bar.x1 - bar.x0)) * P;
  const y = bar.y * P;
  return (
    <g data-drag="value" data-value={value} className={held ? "value-bar held" : "value-bar"}>
      <rect x={(bar.x0 - 0.5) * P} y={y - 0.8 * P} width={(bar.x1 - bar.x0 + 1) * P} height={1.6 * P} fill="transparent" />
      <line x1={bar.x0 * P} y1={y} x2={bar.x1 * P} y2={y} className="bar-track" />
      <line x1={bar.x0 * P} y1={y} x2={x} y2={y} className="bar-fill" />
      <circle cx={x} cy={y} r={0.42 * P} className="bar-knob" />
      <text x={((bar.x0 + bar.x1) / 2) * P} y={y - 0.8 * P} textAnchor="middle" className="silk small value">
        {value} {unit}
      </text>
    </g>
  );
}

/** A module whose measured quantity is a slider under its drawing. */
export function sliderModule(o: {
  kind: string;
  name: string;
  category: PartDef["category"];
  description: string;
  pins: string[];
  pinLabels?: Record<string, string>;
  props: Record<string, string | number>;
  bar: { prop: string; min: number; max: number; step: number; label: string; unit: string; maxProp?: string };
  propOptions?: PartDef["propOptions"];
  ranges?: PartDef["ranges"];
  icon: (value: number, visual: VisualState) => ReactNode;
  /** Extra controls or drawings (a clap button). */
  extra?: (visual: VisualState) => ReactNode;
  pcb?: string;
}): PartDef {
  const [w, h] = [8, 9];
  const pins = row(o.pins, Math.floor((w - o.pins.length + 1) / 2), h, o.pinLabels);
  const bar: Bar = { ...o.bar, x0: 1, x1: 7, y: 1.6 };
  return {
    kind: o.kind,
    name: o.name,
    category: o.category,
    description: o.description,
    w,
    h,
    pins,
    props: o.props,
    propOptions: o.propOptions,
    ranges: { [o.bar.prop]: { min: o.bar.min, max: o.bar.max, step: o.bar.step, label: o.bar.label, unit: o.bar.unit }, ...o.ranges },
    controls: { value: barControl(bar) },
    render: (props, visual) => {
      const value = num(props[o.bar.prop], o.bar.min);
      return (
        <g>
          <rect x={0} y={0} width={w * P} height={8.4 * P} rx={2} className={`module-pcb ${o.pcb ?? ""}`} />
          <rect x={0.4 * P} y={0.2 * P} width={7.2 * P} height={2.1 * P} rx={2} className="bar-panel" />
          <BarView bar={{ ...bar, max: barMax(bar, props) }} value={value} unit={o.bar.unit} held={visual.control === "value"} />
          <g transform={`translate(${4 * P} ${4.8 * P})`}>{o.icon(value, visual)}</g>
          {o.extra?.(visual)}
          <PinNames pins={pins} y={8 * P} />
          {visual.unpowered && <NoPower x={4 * P} y={h * P + 10} />}
        </g>
      );
    },
  };
}

const I2C = ["VCC", "GND", "SCL", "SDA"];
const AO_DO = ["VCC", "GND", "DO", "AO"];
const DO_LABEL = { DO: t("DO (디지털 출력, 감지하면 Low)"), AO: t("AO (아날로그 출력)") };

export const soilMoisture = sliderModule({
  kind: "soil-moisture",
  name: t("토양 수분 센서"),
  category: "sensor",
  description: t("정전식 토양 수분 센서. AO 전압이 흙이 마르면 약 2.8 V, 물에 잠기면 약 1.2 V입니다(젖을수록 낮음). 3V3으로 쓰고 AO를 ADC 핀에 잇습니다. 그림의 손잡이를 끌어 흙의 수분을 바꿉니다."),
  pins: ["VCC", "GND", "AO"],
  pinLabels: { AO: DO_LABEL.AO },
  props: { moisture: 40 },
  bar: { prop: "moisture", min: 0, max: 100, step: 1, label: t("토양 수분"), unit: "%" },
  icon: (v) => (
    <>
      <path d="M -26 4 H 26 V 22 H -26 Z" fill={`hsl(28 45% ${42 - v * 0.24}%)`} />
      <path d="M -4 -14 H 4 V 14 L 0 20 L -4 14 Z" className="probe" />
      <path d="M 0 4 C -2 -6 -12 -8 -16 -16 C -6 -16 0 -10 0 0" className="leaf" opacity={0.35 + v / 160} />
    </>
  ),
  pcb: "dark",
});

export const gasMq2 = sliderModule({
  kind: "gas-mq2",
  name: t("가스·연기 센서 (MQ-2)"),
  category: "sensor",
  description: t("MQ-2 모듈. 속의 히터 때문에 5V 전원이 필요합니다. 가스나 연기가 짙을수록 AO 전압이 오르고, 가변저항으로 맞춘 기준(trigger, ppm)을 넘으면 DO가 Low가 됩니다. AO는 3.3 V를 넘을 수 있으니 분압해서 ADC에 잇거나 DO를 쓰세요. 그림의 손잡이로 농도를 바꿉니다."),
  pins: AO_DO,
  pinLabels: DO_LABEL,
  props: { ppm: 50, trigger: 1000 },
  bar: { prop: "ppm", min: 0, max: 5000, step: 10, label: t("가스 농도"), unit: "ppm" },
  ranges: { trigger: { min: 200, max: 5000, step: 50, label: t("DO 기준"), unit: "ppm" } },
  icon: (v, visual) => (
    <>
      <circle r={17} className="mq-can" />
      <circle r={13} className="mq-mesh" />
      <path d="M -8 -18 q -5 -6 0 -11 M 0 -18 q -5 -6 0 -11 M 8 -18 q -5 -6 0 -11" className="smoke" opacity={clamp(v / 2500, 0, 1)} />
      <circle cx={26} cy={14} r={2.5} fill={visual.on ? "#ef4444" : "#4b1d1d"} />
    </>
  ),
});

export const flameSensor = sliderModule({
  kind: "flame-sensor",
  name: t("불꽃 센서"),
  category: "sensor",
  description: t("불꽃이 내는 적외선을 봅니다. 불꽃이 셀수록 AO 전압이 낮아지고, 기준(trigger)을 넘으면 DO가 Low가 됩니다. 3V3이나 5V로 씁니다. 그림의 손잡이로 불꽃의 세기를 바꿉니다."),
  pins: AO_DO,
  pinLabels: DO_LABEL,
  props: { flame: 0, trigger: 30 },
  bar: { prop: "flame", min: 0, max: 100, step: 1, label: t("불꽃 세기"), unit: "%" },
  ranges: { trigger: { min: 5, max: 95, step: 5, label: t("DO 기준"), unit: "%" } },
  icon: (v, visual) => (
    <>
      <g transform={`translate(-12 14) scale(${0.35 + v / 70})`} opacity={v > 0 ? 1 : 0.15}>
        <path d="M 0 0 C -10 -3 -9 -12 -3 -19 C -3 -13 2 -14 2 -22 C 9 -14 10 -4 0 0" fill="#f97316" />
        <path d="M 0 0 C -5 -2 -4 -7 0 -11 C 4 -7 5 -2 0 0" fill="#fde047" />
      </g>
      <circle cx={18} cy={2} r={6} className="ir-dome" />
      <circle cx={28} cy={16} r={2.5} fill={visual.on ? "#ef4444" : "#4b1d1d"} />
    </>
  ),
});

export const soundSensor = sliderModule({
  kind: "sound-sensor",
  name: t("소리 센서"),
  category: "sensor",
  description: t("마이크 모듈. AO는 소리가 클수록 크게 흔들리고, 기준(trigger, dB)보다 크면 DO가 Low가 됩니다. '짝!'을 누르고 있는 동안 박수 소리(95 dB)가 납니다. 손잡이로 주변 소음을 바꿉니다."),
  pins: AO_DO,
  pinLabels: DO_LABEL,
  props: { level: 40, trigger: 75 },
  bar: { prop: "level", min: 30, max: 100, step: 1, label: t("주변 소음"), unit: "dB" },
  ranges: { trigger: { min: 40, max: 95, step: 1, label: t("DO 기준"), unit: "dB" } },
  icon: (_v, visual) => (
    <>
      <circle cx={-14} r={11} className="mq-can" />
      <circle cx={-14} r={8} fill="#111827" />
      <circle cx={-28} cy={18} r={2.5} fill={visual.on ? "#ef4444" : "#4b1d1d"} />
    </>
  ),
  extra: (visual) => (
    <g data-action="press" className={visual.action === "press" ? "part-button down" : "part-button"} aria-label={t("박수 치기")}>
      <rect x={4.2 * P} y={3.6 * P} width={3.2 * P} height={2.2 * P} rx={3} />
      <text x={5.8 * P} y={5.1 * P} textAnchor="middle">
        {t("짝!")}
      </text>
    </g>
  ),
});

export const waterSensor = sliderModule({
  kind: "water-sensor",
  name: t("물 감지 센서"),
  category: "sensor",
  description: t("구리 줄무늬가 물에 잠긴 만큼 AO 전압이 오르는 센서. 빗물, 누수, 수위 확인에 씁니다. 3V3으로 쓰고 AO를 ADC 핀에 잇습니다. 그림의 손잡이로 잠긴 정도를 바꿉니다."),
  pins: ["VCC", "GND", "AO"],
  pinLabels: { AO: DO_LABEL.AO },
  props: { level: 0 },
  bar: { prop: "level", min: 0, max: 100, step: 1, label: t("잠긴 정도"), unit: "%" },
  icon: (v) => (
    <>
      <rect x={-24} y={-20} width={48} height={42} fill="#b91c1c" />
      {[-20, -12, -4, 4, 12, 20].map((x) => (
        <line key={x} x1={x} y1={-17} x2={x} y2={20} stroke="#e8c88a" strokeWidth={2} />
      ))}
      <rect x={-28} y={22 - (v / 100) * 42} width={56} height={(v / 100) * 42} fill="#38bdf8" opacity={0.6} />
    </>
  ),
  pcb: "dark",
});

export const irObstacle = sliderModule({
  kind: "ir-obstacle",
  name: t("적외선 장애물 센서"),
  category: "sensor",
  description: t("적외선을 쏘고 되돌아오는 빛을 봅니다. 물체가 감지 거리(range)보다 가까우면 DO가 Low, 아니면 High입니다. 그림의 손잡이로 물체까지의 거리를 바꿉니다."),
  pins: ["VCC", "GND", "DO"],
  pinLabels: { DO: DO_LABEL.DO },
  props: { distance: 30, range: 10 },
  bar: { prop: "distance", min: 1, max: 50, step: 1, label: t("물체까지 거리"), unit: "cm" },
  ranges: { range: { min: 2, max: 30, step: 1, label: t("감지 거리"), unit: "cm" } },
  icon: (v, visual) => (
    <>
      <circle cx={-26} cy={-6} r={5} fill="#c7d2fe" />
      <circle cx={-26} cy={8} r={5} fill="#111827" />
      <line x1={-18} y1={1} x2={-14 + v * 0.8} y2={1} className="ir-beam" />
      <rect x={-14 + v * 0.8} y={-14} width={7} height={30} className="obstacle" />
      <circle cx={-14} cy={20} r={2.5} fill={visual.on ? "#22c55e" : "#14321f"} />
    </>
  ),
});

export const loadCell = sliderModule({
  kind: "hx711",
  name: t("무게 센서 (HX711)"),
  category: "sensor",
  description: t("5 kg 로드셀과 24비트 ADC HX711. DT가 Low가 되면 새 값이 준비되었다는 뜻입니다. SCK를 24번 올렸다 내리며 DT에서 MSB부터 읽고, 25번째 펄스로 다음 측정(채널 A, 128배)을 고릅니다. 초당 10번 측정합니다. 이 로드셀은 1 g에 약 420, 빈 접시에서 약 84000입니다: 실제 저울처럼 영점과 비율을 맞춰야 합니다. 그림의 손잡이로 접시의 무게를 바꿉니다."),
  pins: ["VCC", "GND", "SCK", "DT"],
  pinLabels: { SCK: t("SCK (클럭 입력)"), DT: t("DT (데이터 출력, 준비되면 Low)") },
  props: { grams: 0, full: "5000" },
  propOptions: { full: ["500", "1000", "2000", "5000"] },
  bar: { prop: "grams", min: 0, max: 5000, step: 5, label: t("무게"), unit: "g", maxProp: "full" },
  icon: (v) => (
    <>
      <rect x={-28} y={14} width={56} height={6} rx={2} className="obstacle" />
      <path d="M -24 6 H 24 L 18 12 H -18 Z" fill="#e5e7eb" stroke="#6b7280" />
      {v > 0 && <rect x={-4 - v / 500} y={4 - (8 + v / 300)} width={8 + v / 250} height={8 + v / 300} rx={1.5} fill="#b45309" />}
    </>
  ),
});

export const bh1750 = sliderModule({
  kind: "bh1750",
  name: t("디지털 조도 센서 (BH1750)"),
  category: "sensor",
  description: t("밝기를 룩스로 알려 주는 I2C 센서. 주소 0x23 (ADDR을 High로 하면 0x5C). 0x10(연속 고해상도)을 쓰고 180 ms 뒤 2바이트를 읽어 1.2로 나누면 lx입니다. 처음엔 꺼져 있습니다(0x01로 켬). 그림의 손잡이로 밝기를 바꿉니다."),
  pins: I2C,
  props: { lux: 300, address: "0x23" },
  propOptions: { address: ["0x23", "0x5C"] },
  bar: { prop: "lux", min: 0, max: 2000, step: 5, label: t("밝기"), unit: "lx" },
  icon: (v) => (
    <>
      <circle r={14} fill="#fde047" opacity={0.12 + clamp(v / 2000, 0, 1) * 0.88} />
      <rect x={-7} y={-6} width={14} height={12} className="chip" />
      <rect x={-3} y={-3} width={6} height={6} fill="#a78bfa" />
    </>
  ),
});

// ---------------------------------------------------- small switches

export const touchTtp223: PartDef = {
  kind: "touch-ttp223",
  pressable: "button",
  name: t("터치 센서 (TTP223)"),
  category: "input",
  description: t("손가락을 대면 DO가 High가 되는 정전식 터치 버튼. 3V3으로 씁니다. 기계식 버튼과 달리 떨림(채터링)이 없습니다. 가운데 원을 누르고 있으면 손을 댄 상태입니다."),
  w: 5,
  h: 7,
  pins: row(["VCC", "GND", "DO"], 1, 7, { DO: t("DO (출력, 만지면 High)") }),
  render: (_p, visual) => (
    <g>
      <rect x={0} y={0} width={5 * P} height={6.4 * P} rx={2} className="module-pcb danger" />
      <g data-action="press" className={visual.action === "press" ? "touch-pad down" : "touch-pad"} aria-label={t("만지기")}>
        <circle cx={2.5 * P} cy={2.7 * P} r={1.9 * P} />
        <circle cx={2.5 * P} cy={2.7 * P} r={1.1 * P} />
      </g>
      <circle cx={0.7 * P} cy={0.7 * P} r={2.4} fill={visual.on ? "#22c55e" : "#14321f"} />
      <PinNames pins={row(["VCC", "GND", "DO"], 1, 7)} y={6 * P} />
      {visual.unpowered && <NoPower x={2.5 * P} y={8.1 * P} />}
    </g>
  ),
};

export const reedSwitch: PartDef = {
  kind: "reed-switch",
  name: t("문 열림 센서 (리드 스위치)"),
  category: "input",
  description: t("문틀의 스위치와 문짝의 자석 한 쌍. 문이 닫혀 자석이 가까우면 두 단자가 이어지고, 열리면 끊어집니다. 한쪽을 GND에, 다른 쪽을 내부 풀업을 켠 핀에 이으면 닫힘 = Low, 열림 = High입니다. 문을 눌러 여닫습니다."),
  w: 9,
  h: 8,
  pins: [
    { id: "1", x: 1, y: 8, label: "1" },
    { id: "2", x: 2, y: 8, label: "2" },
  ],
  props: { open: 0 },
  ranges: { open: { min: 0, max: 1, step: 1, label: t("문 (0 닫힘 · 1 열림)"), unit: "" } },
  controls: {
    door: {
      hint: t("누르면 문이 열리거나 닫힙니다."),
      start: (_p, props) => ({ set: { open: num(props.open) ? 0 : 1 } }),
    },
  },
  render: (props) => {
    const open = num(props.open) !== 0;
    return (
      <g>
        <rect x={0} y={0} width={3 * P} height={7.4 * P} rx={1} className="door-frame" />
        <rect x={0.7 * P} y={3 * P} width={1.6 * P} height={3 * P} rx={2} fill="#f8fafc" stroke="#94a3b8" />
        <g data-drag="door" data-open={open ? "1" : "0"} className="door" aria-label={open ? t("문 닫기") : t("문 열기")}>
          <path d={open ? `M ${3.2 * P} 0 L ${5.2 * P} ${1.2 * P} V ${8.4 * P - 6} L ${3.2 * P} ${7.4 * P} Z` : `M ${3.2 * P} 0 H ${9 * P} V ${7.4 * P} H ${3.2 * P} Z`} />
          <rect x={3.5 * P} y={3 * P} width={open ? 0.8 * P : 1.4 * P} height={3 * P} rx={2} fill="#f8fafc" stroke="#94a3b8" />
          <text x={(open ? 6.8 : 7) * P} y={2.2 * P} textAnchor="middle" className="silk value">
            {open ? t("열림") : t("닫힘")}
          </text>
        </g>
      </g>
    );
  },
};

// ------------------------------------------------- loads on a transistor

const LOAD_PINS: PinDef[] = [
  { id: "+", x: 2, y: 7, label: t("+ (빨강)") },
  { id: "-", x: 4, y: 7, label: t("− (검정)") },
];

export const fan5v: PartDef = {
  kind: "fan-5v",
  name: t("5V 팬"),
  category: "actuator",
  description: t("약 100 mA를 쓰는 냉각 팬. MCU 핀에 바로 이으면 안 되고 릴레이나 모터 드라이버로 켭니다. +와 −에 5V가 걸리면 돕니다."),
  w: 6,
  h: 7,
  pins: LOAD_PINS,
  render: (_p, visual) => {
    const on = visual.on ?? 0;
    return (
      <g data-fan={on.toFixed(2)}>
        <rect x={0} y={0} width={6 * P} height={6 * P} rx={4} className="fan-frame" />
        <circle cx={3 * P} cy={3 * P} r={2.6 * P} className="fan-hole" />
        <g transform={`translate(${3 * P} ${3 * P})`}>
          <g className={on > 0.05 ? "fan-blades spin" : "fan-blades"} style={{ animationDuration: `${(0.35 / Math.max(0.1, on)).toFixed(2)}s` }}>
            {[0, 72, 144, 216, 288].map((a) => (
              <path key={a} d="M 0 0 C 4 -10 14 -20 6 -24 C -4 -24 -6 -10 0 0" transform={`rotate(${a})`} />
            ))}
          </g>
          <circle r={6} className="chip" />
        </g>
        <line x1={2 * P} y1={6 * P} x2={2 * P} y2={7 * P} stroke="#dc2626" strokeWidth={1.6} />
        <line x1={4 * P} y1={6 * P} x2={4 * P} y2={7 * P} stroke="#111827" strokeWidth={1.6} />
      </g>
    );
  },
};

export const solenoidLock: PartDef = {
  kind: "solenoid-lock",
  name: t("전자석 도어록"),
  category: "actuator",
  description: t("전기를 넣는 동안만 빗장이 당겨져 열리는 5V 솔레노이드(약 0.5 A). 릴레이로 켭니다. 전기가 끊기면 스프링이 빗장을 밀어 다시 잠깁니다. 코일이 뜨거워지므로 몇 초만 켜세요."),
  w: 8,
  h: 7,
  pins: LOAD_PINS,
  render: (_p, visual) => {
    const open = (visual.on ?? 0) > 0.5;
    return (
      <g data-lock={open ? "open" : "locked"}>
        <rect x={0} y={1 * P} width={5.5 * P} height={4.5 * P} rx={2} className="lock-body" />
        <rect x={(open ? 4.6 : 5.5) * P} y={2.3 * P} width={2 * P} height={1.9 * P} className="lock-bolt" />
        <rect x={5.5 * P} y={1 * P} width={0.5 * P} height={4.5 * P} className="lock-plate" />
        <text x={2.7 * P} y={3.6 * P} textAnchor="middle" className="silk value lock-label">
          {open ? t("열림") : t("잠김")}
        </text>
        <line x1={2 * P} y1={5.5 * P} x2={2 * P} y2={7 * P} stroke="#dc2626" strokeWidth={1.6} />
        <line x1={4 * P} y1={5.5 * P} x2={4 * P} y2={7 * P} stroke="#111827" strokeWidth={1.6} />
      </g>
    );
  },
};

// ------------------------------------------------------- I2C modules

export const ina219: PartDef = {
  kind: "ina219",
  name: t("전류·전압 센서 (INA219)"),
  category: "sensor",
  description: t("부하로 가는 전류를 0.1 Ω 저항으로 재는 I2C 센서(주소 0x40). 전원 + → VIN+ → VIN- → 부하 순서로 끼워 넣습니다. 레지스터 0x01 션트 전압(10 µV 단위), 0x02 버스 전압(비트 3부터 4 mV 단위). 전류 = 션트 전압 / 0.1 Ω."),
  w: 8,
  h: 8,
  pins: [
    ...row(I2C, 0, 8),
    { id: "VIN+", x: 6, y: 8, label: t("VIN+ (전원 쪽)") },
    { id: "VIN-", x: 7, y: 8, label: t("VIN− (부하 쪽)") },
  ],
  props: { address: "0x40" },
  propOptions: { address: ["0x40", "0x41", "0x44", "0x45"] },
  render: (_p, visual) => (
    <g data-ma={(visual.value ?? 0).toFixed(1)}>
      <rect x={-0.5 * P} y={0} width={9 * P} height={7.4 * P} rx={2} className="module-pcb violet" />
      <rect x={3 * P} y={3.4 * P} width={2 * P} height={1.4 * P} className="chip" />
      <rect x={5.9 * P} y={3.2 * P} width={1.7 * P} height={1 * P} fill="#374151" />
      <text x={6.75 * P} y={3.95 * P} textAnchor="middle" className="silk module-label">R100</text>
      <rect x={0.4 * P} y={0.5 * P} width={7.2 * P} height={2.1 * P} rx={2} className="bar-panel" />
      <text x={4 * P} y={1.9 * P} textAnchor="middle" className="silk value">
        {(visual.value ?? 0).toFixed(1)} mA · {visual.text ?? "0.00 V"}
      </text>
      <PinNames pins={row(I2C, 0, 8)} y={7 * P} />
      <text x={6 * P} y={7 * P} textAnchor="middle" className="silk module-label">V+</text>
      <text x={7 * P} y={7 * P} textAnchor="middle" className="silk module-label">V−</text>
      {visual.unpowered && <NoPower x={4 * P} y={9.2 * P} />}
    </g>
  ),
};

export const eeprom24c32: PartDef = {
  kind: "eeprom-24c32",
  name: t("EEPROM (AT24C32)"),
  category: "module",
  description: t("전원이 꺼져도 내용이 남는 4 KB 메모리(I2C 0x57). 2바이트 주소를 보낸 뒤 읽거나 씁니다. 한 번에 32바이트 페이지 안에서만 쓸 수 있고, 쓴 뒤 약 5 ms 동안 응답(ACK)하지 않습니다. 리셋을 눌러도 내용이 남습니다."),
  w: 6,
  h: 6,
  pins: row(I2C, 1, 6),
  props: { address: "0x57" },
  propOptions: { address: ["0x50", "0x51", "0x52", "0x53", "0x54", "0x55", "0x56", "0x57"] },
  render: (_p, visual) => (
    <g data-writes={visual.value ?? 0}>
      <rect x={0} y={0} width={6 * P} height={5.4 * P} rx={2} className="module-pcb" />
      <rect x={1.7 * P} y={1.3 * P} width={2.6 * P} height={1.8 * P} className="chip" />
      <text x={3 * P} y={2.4 * P} textAnchor="middle" className="silk module-label">24C32</text>
      <text x={3 * P} y={-0.4 * P} textAnchor="middle" className="silk small value">
        {t("쓴 바이트 {n}", { n: visual.value ?? 0 })}
      </text>
      <PinNames pins={row(I2C, 1, 6)} y={5 * P} />
      {visual.unpowered && <NoPower x={3 * P} y={7.2 * P} />}
    </g>
  ),
};

const PWM = Array.from({ length: 16 }, (_, i) => `PWM${i}`);

export const pca9685: PartDef = {
  kind: "pca9685",
  name: t("서보 드라이버 16채널 (PCA9685)"),
  category: "module",
  description: t("I2C 두 선으로 PWM 16개를 내는 칩(주소 0x40). 처음엔 잠자기 상태라 MODE1(0x00)로 깨우고, 잠든 동안 PRE_SCALE(0xFE)에 25000000/(4096×주파수)−1을 씁니다. 채널 n은 0x06+4n부터 켜지는 때와 꺼지는 때(0–4095). VCC는 3V3, 서보 전원은 V+에 5V를 따로 줍니다. 서보마다 V+와 GND 핀이 있습니다."),
  w: 21,
  h: 10,
  pins: [
    ...row(I2C, 0, 10),
    { id: "V+", x: 4, y: 10, label: t("V+ (서보 전원 입력, 5V)") },
    ...PWM.map((id, i) => ({ id, x: 5 + i, y: 10, label: t("채널 {n}", { n: i }) })),
    ...[0, 1, 2, 3, 4, 5].flatMap((i) => [
      { id: `V+${i + 2}`, x: 5 + i * 2, y: 0, label: t("V+ (서보 빨강)") },
      { id: `GND${i + 2}`, x: 6 + i * 2, y: 0, label: t("GND (서보 갈색)") },
    ]),
  ],
  buses: [
    ["V+", ...[2, 3, 4, 5, 6, 7].map((i) => `V+${i}`)],
    ["GND", ...[2, 3, 4, 5, 6, 7].map((i) => `GND${i}`)],
  ],
  props: { address: "0x40" },
  propOptions: { address: ["0x40", "0x41", "0x42", "0x43"] },
  render: (_p, visual) => {
    const duty = visual.channels ?? [];
    return (
      <g>
        <rect x={-0.5 * P} y={0.4 * P} width={22 * P} height={9 * P} rx={2} className="module-pcb" />
        <rect x={1 * P} y={3 * P} width={2.6 * P} height={2.6 * P} className="chip" />
        <text x={2.3 * P} y={6.6 * P} textAnchor="middle" className="silk module-label">{visual.text ?? ""}</text>
        {PWM.map((_, i) => (
          <g key={i}>
            <rect x={(4.65 + i) * P} y={3 * P} width={0.7 * P} height={3.4 * P} className="pwm-slot" />
            <rect x={(4.65 + i) * P} y={(6.4 - 3.4 * clamp(duty[i] ?? 0, 0, 1)) * P} width={0.7 * P} height={3.4 * clamp(duty[i] ?? 0, 0, 1) * P} className="pwm-fill" />
            <text x={(5 + i) * P} y={8.9 * P} textAnchor="middle" className="silk module-label">{i}</text>
          </g>
        ))}
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <text key={i} x={(5.5 + i * 2) * P} y={1.6 * P} textAnchor="middle" className="silk module-label">V+ GND</text>
        ))}
        <PinNames pins={row([...I2C, "V+"], 0, 10)} y={8.9 * P} />
        {visual.unpowered && <NoPower x={10 * P} y={11.2 * P} />}
      </g>
    );
  },
};

// ------------------------------------------------------ motor and rigs

export const motorEncoder: PartDef = {
  kind: "motor-encoder",
  name: t("엔코더 달린 기어 모터"),
  category: "actuator",
  description: t("드라이버와 홀 엔코더가 붙은 감속 모터. IA·IB에 PWM을 넣으면 돌고(둘 다 같으면 정지), A·B에서 90° 어긋난 펄스가 나옵니다: 출력축 한 바퀴에 330펄스, 4체배로 1320. 부하가 없으면 분당 200바퀴. 부하(손으로 잡기)를 늘리면 느려지므로 PID 속도 제어를 실험하기 좋습니다. VCC는 5V."),
  w: 9,
  h: 9,
  pins: row(["VCC", "GND", "IA", "IB", "A", "B"], 2, 9, { A: t("A (엔코더)"), B: t("B (엔코더)") }),
  props: { load: 0 },
  ranges: { load: { min: 0, max: 100, step: 1, label: t("부하"), unit: "%" } },
  controls: { value: barControl({ prop: "load", min: 0, max: 100, step: 1, x0: 1.5, x1: 7.5, y: 1.4 }) },
  render: (props, visual) => (
    <g data-rpm={(visual.rpm ?? 0).toFixed(1)}>
      <rect x={0} y={0} width={9 * P} height={8.4 * P} rx={2} className="module-pcb dark" />
      <rect x={0.5 * P} y={0} width={8 * P} height={2 * P} rx={2} className="bar-panel" />
      <BarView bar={{ prop: "load", min: 0, max: 100, step: 1, x0: 1.5, x1: 7.5, y: 1.4 }} value={num(props.load)} unit={t("% 부하")} held={visual.control === "value"} />
      <circle cx={4.5 * P} cy={4.6 * P} r={2 * P} className="wheel-tyre" />
      <g transform={`rotate(${(visual.angle ?? 0).toFixed(1)} ${4.5 * P} ${4.6 * P})`}>
        <circle cx={4.5 * P} cy={4.6 * P} r={1.3 * P} fill="#fbbf24" />
        {[0, 60, 120].map((a) => (
          <line key={a} x1={3.2 * P} y1={4.6 * P} x2={5.8 * P} y2={4.6 * P} stroke="#92400e" strokeWidth={2} transform={`rotate(${a} ${4.5 * P} ${4.6 * P})`} />
        ))}
      </g>
      <text x={7.8 * P} y={5 * P} textAnchor="middle" className="silk module-label big">{(visual.rpm ?? 0).toFixed(0)}</text>
      <text x={7.8 * P} y={5.6 * P} textAnchor="middle" className="silk module-label">rpm</text>
      <PinNames pins={row(["VCC", "GND", "IA", "IB", "A", "B"], 2, 9)} y={8 * P} />
      {visual.unpowered && <NoPower x={4.5 * P} y={10.1 * P} />}
    </g>
  ),
};

/** A hold button in the corner of a rig: while pressed, `disturb` is 1. */
const Disturb = ({ x, y, w = 4.4, label, held }: { x: number; y: number; w?: number; label: string; held: boolean }) => (
  <g data-drag="disturb" className={held ? "part-button down" : "part-button"} aria-label={label}>
    <rect x={x * P} y={y * P} width={w * P} height={1.8 * P} rx={3} />
    <text x={(x + w / 2) * P} y={(y + 1.2) * P} textAnchor="middle">{label}</text>
  </g>
);

export const plantPot: PartDef = {
  kind: "plant-pot",
  name: t("화분 (수분 센서 + 물 펌프)"),
  category: "module",
  description: t("흙 수분 센서와 5V 물 펌프가 달린 화분. PUMP를 High로 하면 물을 주어 수분이 초당 약 8 % 오르고, 그냥 두면 천천히 마릅니다. AO는 토양 수분 센서와 같습니다: 마르면 약 2.8 V, 젖으면 약 1.2 V. '햇볕'을 누르고 있으면 빨리 마릅니다. 실제로는 며칠 걸릴 변화를 몇 초로 줄였습니다."),
  w: 12,
  h: 14,
  pins: row(["VCC", "GND", "PUMP", "AO"], 4, 14, { PUMP: t("PUMP (High면 물 주기)"), AO: DO_LABEL.AO }),
  props: { moisture: 30, disturb: 0 },
  ranges: { moisture: { min: 0, max: 100, step: 1, label: t("처음 수분"), unit: "%" } },
  controls: { disturb: holdValues({ disturb: 1 }, t("누르고 있는 동안 흙이 빨리 마릅니다.")) },
  render: (props, visual) => {
    const wet = visual.value ?? num(props.moisture);
    const pump = visual.brightness ?? 0;
    const droop = clamp((35 - wet) * 1.6, 0, 50);
    return (
      <g data-moisture={wet.toFixed(1)} data-pump={pump.toFixed(2)}>
        <g transform={`translate(${6 * P} ${7 * P})`}>
          <path d="M 0 0 V -46" className="stem" />
          {[-1, 1].map((s) => (
            <g key={s} transform={`translate(0 -22) scale(${s} 1) rotate(${droop})`}>
              <path d="M 0 0 C 8 -16 24 -18 32 -12 C 26 0 12 4 0 0" className="leaf" />
            </g>
          ))}
          <g transform={`translate(0 -44) rotate(${droop})`}>
            <path d="M 0 0 C -10 -8 -8 -20 0 -24 C 8 -20 10 -8 0 0" className="leaf" />
          </g>
        </g>
        <path d={`M ${2 * P} ${7 * P} H ${10 * P} L ${9 * P} ${12.6 * P} H ${3 * P} Z`} className="pot" />
        <rect x={2.4 * P} y={6.7 * P} width={7.2 * P} height={0.9 * P} fill={`hsl(28 45% ${42 - wet * 0.24}%)`} />
        {pump > 0.05 && <path d={`M ${1 * P} ${4.4 * P} H ${3 * P} q 6 0 6 14`} className="water-jet" />}
        <text x={6 * P} y={9.7 * P} textAnchor="middle" className="silk value on-dark big">{wet.toFixed(0)}%</text>
        <Disturb x={8} y={0} w={4} label={t("☀ 햇볕")} held={num(props.disturb) !== 0} />
        <PinNames pins={row(["VCC", "GND", "PUMP", "AO"], 4, 14)} y={13.5 * P} bare />
        {visual.unpowered && <NoPower x={6 * P} y={15.1 * P} />}
      </g>
    );
  },
};

export const heatBox: PartDef = {
  kind: "heat-box",
  name: t("온도 상자 (히터 + 팬)"),
  category: "module",
  description: t("히터, 팬, 온도 센서가 든 단열 상자. HEAT의 PWM 듀티만큼 데워지고(100 %면 바깥보다 60 °C까지, 시정수 20초) FAN을 켜면 빨리 식습니다. OUT은 TMP36과 같습니다: 0.5 V + 10 mV/°C. 켜고 끄기, 히스테리시스, PID 제어를 비교하기 좋습니다. '문 열기'를 누르고 있으면 열이 빠집니다. VCC는 5V."),
  w: 12,
  h: 11,
  pins: row(["VCC", "GND", "HEAT", "FAN", "OUT"], 4, 11, { HEAT: t("HEAT (히터, PWM)"), FAN: t("FAN (팬, PWM)"), OUT: t("OUT (온도, 0.5 V + 10 mV/°C)") }),
  props: { temp: 25, ambient: 25, disturb: 0 },
  ranges: {
    temp: { min: 0, max: 80, step: 1, label: t("처음 온도"), unit: "°C" },
    ambient: { min: -10, max: 40, step: 1, label: t("바깥 온도"), unit: "°C" },
  },
  controls: { disturb: holdValues({ disturb: 1 }, t("누르고 있는 동안 문이 열려 열이 빠집니다.")) },
  render: (props, visual) => {
    const temp = visual.value ?? num(props.temp, 25);
    const [heat, fan] = [visual.channels?.[0] ?? 0, visual.channels?.[1] ?? 0];
    const open = num(props.disturb) !== 0;
    return (
      <g data-temp={temp.toFixed(1)} data-heat={heat.toFixed(2)} data-fan={fan.toFixed(2)}>
        <rect x={0} y={0} width={12 * P} height={9.8 * P} rx={3} className="box-shell" />
        <rect x={0.8 * P} y={2.2 * P} width={10.4 * P} height={6.4 * P} rx={2} fill={`hsl(${clamp(220 - (temp - 10) * 3.6, 0, 220)} 70% 60%)`} opacity={0.55} />
        <path d={`M ${2 * P} ${7.6 * P} l 5 -8 l 8 12 l 8 -12 l 8 12 l 5 -8`} fill="none" stroke={heat > 0.02 ? "#ef4444" : "#6b7280"} strokeWidth={1.5 + heat * 2} />
        <g transform={`translate(${9 * P} ${6.6 * P}) scale(0.55)`}>
          <circle r={24} className="fan-hole" />
          <g className={fan > 0.05 ? "fan-blades spin" : "fan-blades"}>
            {[0, 120, 240].map((a) => (
              <path key={a} d="M 0 0 C 4 -10 14 -20 6 -24 C -4 -24 -6 -10 0 0" transform={`rotate(${a})`} />
            ))}
          </g>
        </g>
        {open && <path d={`M ${0.8 * P} ${2.2 * P} l -22 8 v 60 l 22 -4 Z`} className="box-door" />}
        <text x={6 * P} y={4.4 * P} textAnchor="middle" className="silk value big">{temp.toFixed(1)} °C</text>
        <Disturb x={3.4} y={0.2} w={5.2} label={t("문 열기")} held={open} />
        <PinNames pins={row(["VCC", "GND", "HEAT", "FAN", "OUT"], 4, 11)} y={10.5 * P} bare />
        {visual.unpowered && <NoPower x={6 * P} y={12.1 * P} />}
      </g>
    );
  },
};

export const waterTank: PartDef = {
  kind: "water-tank",
  name: t("물탱크 (펌프 + 밸브 + 수위)"),
  category: "module",
  description: t("PUMP를 High로 하면 초당 약 6 % 차고, VALVE를 High로 하면 약 5 % 빠집니다. AO는 수위 0–100 %를 0–3 V로 냅니다. '물 쓰기'를 누르고 있으면 누가 물을 쓰는 것처럼 수위가 내려갑니다. 가득 차면 넘칩니다. VCC는 5V."),
  w: 12,
  h: 13,
  pins: row(["VCC", "GND", "PUMP", "VALVE", "AO"], 4, 13, { PUMP: t("PUMP (High면 채움)"), VALVE: t("VALVE (High면 비움)"), AO: t("AO (수위, 0–3 V)") }),
  props: { level: 20, disturb: 0 },
  ranges: { level: { min: 0, max: 100, step: 1, label: t("처음 수위"), unit: "%" } },
  controls: { disturb: holdValues({ disturb: 1 }, t("누르고 있는 동안 물을 씁니다.")) },
  render: (props, visual) => {
    const level = visual.value ?? num(props.level);
    const [pump, valve] = [visual.channels?.[0] ?? 0, visual.channels?.[1] ?? 0];
    const top = 2.6,
      depth = 8.4;
    const y = top + depth * (1 - clamp(level, 0, 100) / 100);
    return (
      <g data-level={level.toFixed(1)} data-pump={pump.toFixed(2)} data-valve={valve.toFixed(2)}>
        <rect x={2 * P} y={y * P} width={8 * P} height={(top + depth - y) * P} fill="#38bdf8" opacity={0.75} />
        <path d={`M ${2 * P} ${2.2 * P} V ${11 * P} H ${10 * P} V ${2.2 * P}`} className="tank-wall" />
        {[25, 50, 75].map((m) => (
          <line key={m} x1={2 * P} y1={(top + depth * (1 - m / 100)) * P} x2={2.7 * P} y2={(top + depth * (1 - m / 100)) * P} className="tank-mark" />
        ))}
        <path d={`M 0 ${1.4 * P} H ${3.4 * P} V ${2.6 * P}`} className="pipe" />
        {pump > 0.05 && <line x1={3.4 * P} y1={2.7 * P} x2={3.4 * P} y2={y * P} className="water-jet" />}
        <path d={`M ${10 * P} ${10.4 * P} H ${12 * P}`} className="pipe" />
        <circle cx={11 * P} cy={10.4 * P} r={4} fill={valve > 0.05 ? "#22c55e" : "#6b7280"} />
        <text x={6 * P} y={7 * P} textAnchor="middle" className="silk value big">{level.toFixed(0)}%</text>
        <Disturb x={6} y={0} w={5} label={t("🚿 물 쓰기")} held={num(props.disturb) !== 0} />
        <PinNames pins={row(["VCC", "GND", "PUMP", "VALVE", "AO"], 4, 13)} y={12.3 * P} bare />
        {visual.unpowered && <NoPower x={6 * P} y={14.1 * P} />}
      </g>
    );
  },
};

// ---------------------------------------------------------- robot car

type TrackName = keyof typeof tables.tracks;
/** Canvas units per centimetre of the table. */
const K = 2.5;
const TABLE_TOP = 0;
const ROBOT_PINS = ["VCC", "GND", "L_IA", "L_IB", "R_IA", "R_IB", "TRIG", "ECHO", "S1", "S2", "S3", "S4", "S5", "ENC_L", "ENC_R"];
const trackOf = (props: Record<string, string | number>) => tables.tracks[String(props.track ?? "oval") as TrackName] ?? tables.tracks.oval;
/** Off the table: no box. */
const NO_BOX = -50;

const robotControls: Record<string, PartControl> = {
  robot: {
    hint: t("로봇을 끌어 놓은 자리가 출발 자리가 됩니다. 마우스 휠로 방향을 돌립니다."),
    start: (_p, props) => {
      const at = (x: number, y: number) => ({
        startX: Number(clamp(x / K, 8, tables.width - 8).toFixed(1)),
        startY: Number(clamp((y - TABLE_TOP) / K, 8, tables.height - 8).toFixed(1)),
        startA: num(props.startA, trackOf(props).start[2]),
      });
      return { move: (q) => at(q.x, q.y) };
    },
    wheel: (dy, props) => ({ startA: (num(props.startA, trackOf(props).start[2]) + (dy > 0 ? 15 : 345)) % 360 }),
  },
  home: {
    hint: t("로봇을 처음 자리로 되돌립니다."),
    start: (_p, props) => {
      const [x, y, a] = trackOf(props).start;
      // (A hair's breadth off every other time: the model moves the robot when its start changes.)
      return { set: { startX: x + (num(props.startX, x) === x ? 0.01 : 0), startY: y, startA: a } };
    },
  },
  turn: {
    hint: t("출발 방향을 45°씩 돌립니다."),
    start: (_p, props) => ({ set: { startA: (num(props.startA, trackOf(props).start[2]) + 45) % 360 } }),
  },
  box: {
    hint: t("상자를 끌어 탁자 위에 놓으세요. 탁자 밖에 놓으면 치웁니다."),
    start: () => ({
      move: (q) => {
        const [x, y] = [q.x / K, (q.y - TABLE_TOP) / K];
        const on = x > 0 && y > 0 && x < tables.width && y < tables.height;
        return { boxX: on ? Number(x.toFixed(1)) : NO_BOX, boxY: on ? Number(y.toFixed(1)) : NO_BOX };
      },
    }),
  },
};

export const robotCar: PartDef = {
  kind: "robot-car",
  name: t("로봇 자동차 (트랙 위)"),
  category: "module",
  description: t("탁자(120 × 80 cm) 위를 실제로 달리는 두 바퀴 로봇. 왼쪽 바퀴 L_IA·L_IB, 오른쪽 R_IA·R_IB에 PWM을 넣으면 움직입니다(IA만 High면 앞으로, IB만 High면 뒤로, 최고 분당 120바퀴). S1–S5는 앞쪽 바닥의 선 센서로 왼쪽부터이며 검은 선 위에서 High입니다. TRIG·ECHO는 앞을 보는 초음파 센서, ENC_L·ENC_R는 바퀴 한 바퀴에 20번 나오는 엔코더. 트랙은 oval·curves(선 따라가기), room·corridor(벽 피하기), empty(빈 탁자). 로봇과 상자를 끌어 옮길 수 있고, 리셋하면 출발 자리로 돌아갑니다. VCC는 5V."),
  w: 30,
  h: 23,
  pins: row(ROBOT_PINS, 7, 23, { S1: t("S1 (맨 왼쪽 선 센서)"), S5: t("S5 (맨 오른쪽 선 센서)") }),
  props: { track: "oval", boxX: NO_BOX, boxY: NO_BOX, look: 0 },
  propOptions: { track: Object.keys(tables.tracks) },
  ranges: { look: { min: -90, max: 90, step: 5, label: t("초음파 센서 방향"), unit: "°" } },
  controls: robotControls,
  render: (props, visual) => {
    const tr = trackOf(props);
    const r = visual.robot;
    const [sx, sy, sa] = tr.start;
    const x = (r?.x ?? num(props.startX, sx)) * K;
    const y = (r?.y ?? num(props.startY, sy)) * K;
    const heading = r?.heading ?? num(props.startA, sa);
    const [bx, by] = [num(props.boxX, NO_BOX), num(props.boxY, NO_BOX)];
    const placed = bx >= 0 && by >= 0;
    const look = num(props.look);
    const beam = Math.min(r?.range ?? 0, 150) * K;
    return (
      <g data-x={(x / K).toFixed(1)} data-y={(y / K).toFixed(1)} data-heading={heading.toFixed(0)} data-line={r?.line ?? 0} data-hit={r?.hit ? "1" : "0"}>
        <rect x={0} y={0} width={30 * P} height={22.4 * P} rx={3} className="module-pcb dark" />
        <rect x={0} y={TABLE_TOP} width={tables.width * K} height={tables.height * K} className="robot-table" />
        {tr.line.length > 0 && (
          <polygon points={tr.line.map(([a, b]) => `${a * K},${b * K}`).join(" ")} className="robot-line" strokeWidth={tables.lineWidth * K} />
        )}
        {tr.walls.map(([a, b, c, d]) => (
          <rect key={`${a},${b}`} x={a * K} y={b * K} width={(c - a) * K} height={(d - b) * K} className="robot-wall" />
        ))}
        {(r?.range ?? 0) > 0 && !visual.unpowered && (
          <g transform={`translate(${x} ${y}) rotate(${heading + look}) translate(${8 * K} 0)`} pointerEvents="none">
            <path d={`M 0 0 L ${beam} ${-beam * 0.2} L ${beam} ${beam * 0.2} Z`} className="sonar-beam" />
          </g>
        )}
        <g data-drag="box" className="robot-box" aria-label={t("상자")} transform={`translate(${placed ? bx * K : 27.5 * P} ${placed ? by * K : 21.2 * P})`}>
          <rect x={-4 * K} y={-4 * K} width={8 * K} height={8 * K} rx={1} />
          <path d={`M ${-4 * K} 0 H ${4 * K} M 0 ${-4 * K} V ${4 * K}`} />
        </g>
        <g data-drag="robot" className={visual.control === "robot" ? "robot held" : "robot"} transform={`translate(${x} ${y}) rotate(${heading})`}>
          <rect x={-3.6 * K} y={-7.4 * K} width={7.2 * K} height={2.2 * K} rx={2} className="wheel-tyre" />
          <rect x={-3.6 * K} y={5.2 * K} width={7.2 * K} height={2.2 * K} rx={2} className="wheel-tyre" />
          <circle r={8 * K} fill="transparent" />
          <circle r={5.6 * K} className={r?.hit ? "robot-body hit" : "robot-body"} />
          <rect x={5 * K} y={-3 * K} width={2 * K} height={6 * K} rx={1.5} className="robot-nose" />
          <path d={`M ${1 * K} ${-1.8 * K} L ${4.4 * K} 0 L ${1 * K} ${1.8 * K} Z`} fill="#fff" />
          {[0, 1, 2, 3, 4].map((i) => (
            <circle key={i} cx={7 * K} cy={(i - 2) * 2 * K} r={1.7} fill={(r?.line ?? 0) & (1 << i) ? "#ef4444" : "#d1fae5"} stroke="#111827" strokeWidth={0.4} />
          ))}
        </g>
        <g data-drag="home" className="part-button">
          <rect x={0.4 * P} y={20.3 * P} width={5 * P} height={1.8 * P} rx={3} />
          <text x={2.9 * P} y={21.5 * P} textAnchor="middle">{t("처음 자리")}</text>
        </g>
        <g data-drag="turn" className="part-button">
          <rect x={22 * P} y={20.3 * P} width={3.6 * P} height={1.8 * P} rx={3} />
          <text x={23.8 * P} y={21.5 * P} textAnchor="middle">↻ 45°</text>
        </g>
        <text x={14 * P} y={21 * P} textAnchor="middle" className="silk module-label big">
          {visual.unpowered || !r ? "" : t("앞 {cm} cm", { cm: r.range >= 400 ? "—" : r.range.toFixed(0) })}
        </text>
        <PinNames pins={row(ROBOT_PINS, 7, 23)} y={22.1 * P} />
        {visual.unpowered && <NoPower x={14 * P} y={21.2 * P} />}
      </g>
    );
  },
};

export const TIER10: PartDef[] = [
  soilMoisture, gasMq2, flameSensor, soundSensor, waterSensor, irObstacle, touchTtp223, reedSwitch, bh1750, ina219, loadCell,
  fan5v, solenoidLock, eeprom24c32, pca9685, motorEncoder, plantPot, heatBox, waterTank, robotCar,
];
