// Parts on an I2S bus. Their models are in crates/circuit/src/i2s.rs.
import { Waves } from "./basic";
import { sliderModule } from "./tier10";
import { PITCH, type PartDef } from "./types";
import { t } from "../i18n";

const P = PITCH;
const AMP_PINS = ["LRC", "BCLK", "DIN", "GAIN", "SD", "GND", "VIN"];
const AMP_LABELS: Record<string, string> = {
  LRC: t("LRC (I2S의 WS)"),
  BCLK: t("BCLK (I2S의 CK)"),
  DIN: t("DIN (I2S의 SD)"),
  GAIN: t("GAIN (비워 두면 9 dB)"),
  SD: t("SD (채널 선택, GND면 꺼짐)"),
};

export const i2sAmp: PartDef = {
  kind: "i2s-amp",
  name: t("I2S 앰프와 스피커 (MAX98357A)"),
  category: "output",
  description:
    t("I2S로 받은 소리를 스피커로 재생하는 앰프입니다. BCLK는 I2S의 CK, LRC는 WS, DIN은 SD에 연결하고 VIN은 5V에 연결하세요(2.5–5.5 V). 표본화 주파수는 8–96 kHz입니다. GAIN을 비워 두면 9 dB, GND에 연결하면 12 dB, VIN에 연결하면 6 dB입니다. SD는 비워 두면 왼쪽과 오른쪽을 섞어 재생하고, 3V3에 연결하면 왼쪽만, GND에 연결하면 꺼집니다. 위의 '🔊 소리'를 켜면 실제로 들립니다."),
  w: 8,
  h: 9,
  pins: AMP_PINS.map((id, i) => ({ id, x: i + 1, y: 9, label: AMP_LABELS[id] ?? id })),
  render: (_props, visual) => {
    const volts = visual.value ?? 0;
    const on = (visual.on ?? 0) > 0;
    return (
      <g data-sounding={on ? "1" : "0"} data-freq={on && visual.freq ? Math.round(visual.freq) : ""}>
        <rect x={0} y={0} width={8 * P} height={8.4 * P} rx={2} className="module-pcb" />
        <circle cx={4 * P} cy={3.4 * P} r={2.9 * P} className="mq-can" />
        <circle cx={4 * P} cy={3.4 * P} r={(2.3 + Math.min(0.25, volts * 0.1)) * P} fill="#1f2937" />
        <circle cx={4 * P} cy={3.4 * P} r={0.9 * P} fill="#4b5563" />
        {on && <Waves x={7.3 * P} y={2.2 * P} />}
        <text x={4 * P} y={-0.5 * P} textAnchor="middle" className="silk small" data-clipped={visual.text ? "1" : "0"}>
          {on ? `${volts.toFixed(2)} V${visual.freq ? ` · ${Math.round(visual.freq)} Hz` : ""}${visual.text ? ` · ${t("찌그러짐")}` : ""}` : ""}
        </text>
        {AMP_PINS.map((id, i) => (
          <text key={id} x={(i + 1) * P} y={(i % 2 ? 7.3 : 8) * P} textAnchor="middle" className="silk module-label">
            {id}
          </text>
        ))}
        {visual.unpowered && (
          <text x={4 * P} y={9 * P + 10} textAnchor="middle" className="silk small unpowered" data-unpowered="1">
            {t("전원 부족")}
          </text>
        )}
      </g>
    );
  },
};

export const i2sMic = sliderModule({
  kind: "i2s-mic",
  name: t("I2S 마이크 (INMP441)"),
  category: "sensor",
  description:
    t("소리를 24비트 디지털 값으로 보내는 마이크입니다. SCK는 I2S의 CK, WS는 WS, SD는 SD에 연결하고 VDD는 3V3에 연결하세요. L/R을 GND에 연결하면 왼쪽 채널, 3V3에 연결하면 오른쪽 채널로 보냅니다. 한 프레임에 클럭 64개가 필요하므로 데이터 형식을 24비트나 32비트로 설정합니다. 손잡이로 소리의 크기를, 속성에서 음의 주파수를 바꿉니다."),
  pins: ["SCK", "SD", "WS", "L/R", "GND", "VDD"],
  pinLabels: { SCK: t("SCK (I2S의 CK)"), "L/R": t("L/R (채널: GND 왼쪽, VDD 오른쪽)") },
  props: { level: 60, freq: 440 },
  bar: { prop: "level", min: 30, max: 120, step: 1, label: t("소리 크기"), unit: "dB" },
  ranges: { freq: { min: 50, max: 6000, step: 10, label: t("음의 주파수"), unit: "Hz", log: true } },
  icon: (v, visual) => (
    <>
      <circle r={15} fill="#111827" stroke="#9ca3af" />
      <circle r={2.5} fill="#e5e7eb" />
      <g opacity={(v - 30) / 90}>
        <Waves x={16} y={0} />
      </g>
      <circle cx={-28} cy={14} r={2.5} fill={visual.on ? "#22c55e" : "#14321f"} data-activity={visual.on ? "1" : "0"} />
    </>
  ),
});
