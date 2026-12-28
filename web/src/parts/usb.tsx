// The USB of the MCU itself (OTG FS on PA11 and PA12, not the ST-LINK's): a
// socket whose cable leads to a PC, and a keyboard for the board as a host.
// Their models live in `simucleo_circuit::usb`; the PC's terminal and the
// keyboard's keys are a tab of the bottom panel.
import { PITCH, type PartDef } from "./types";
import { t } from "../i18n";

const P = PITCH;
const PINS = ["VBUS", "D-", "D+", "GND"];

const Board = ({ x }: { x: number }) => (
  <g>
    <rect x={x * P} y={0} width={5 * P} height={5 * P} rx={2} className="module-pcb" />
    {PINS.map((name, i) => (
      <g key={name}>
        <circle cx={(x + 1 + i) * P} cy={5 * P} r={2.1} className="pad" />
        <text x={(x + 1 + i) * P} y={4.2 * P} textAnchor="middle" className="silk module-label">
          {name.replace("-", "−")}
        </text>
      </g>
    ))}
  </g>
);

const NoPower = ({ x, y }: { x: number; y: number }) => (
  <text x={x} y={y} textAnchor="middle" className="silk small unpowered" data-unpowered="1">
    {t("전원 부족")}
  </text>
);

const PC_STATE: Record<string, string> = {
  unplugged: t("장치 없음"),
  enumerating: t("장치 인식 중"),
  ready: t("장치 연결됨"),
  failed: t("인식 실패"),
};

export const usbPc: PartDef = {
  kind: "usb-pc",
  name: t("USB 커넥터 (PC 연결)"),
  category: "module",
  description:
    t("MCU의 USB(OTG FS)를 PC에 연결하는 커넥터입니다. D−는 PA11, D+는 PA12, GND는 보드의 GND에 연결하세요. VBUS에서는 PC의 5V가 나오며, 펌웨어가 VBUS를 감지할 때만 PA9에 연결합니다. 보드가 ST-LINK로 전원을 받고 있으니 5V 핀에는 연결하지 마세요. PC는 장치를 인식한 뒤 시리얼 포트(CDC-ACM)와 키보드·마우스(HID)를 사용할 수 있고, PC 화면은 아래 'USB (PC)' 탭입니다. cable을 off로 바꾸면 케이블을 뽑습니다."),
  w: 5,
  h: 5,
  pins: PINS.map((id, i) => ({
    id,
    x: 1 + i,
    y: 5,
    label: { VBUS: t("VBUS (PC의 5V)"), "D-": "D− (PA11)", "D+": "D+ (PA12)", GND: "GND" }[id]!,
  })),
  props: { cable: "on" },
  propOptions: { cable: ["on", "off"] },
  render: (props, visual) => {
    const state = visual.text ?? "unplugged";
    const plugged = props.cable !== "off";
    return (
      <g data-usb-pc={state} data-cable={plugged ? "on" : "off"}>
        <Board x={0} />
        <rect x={1.4 * P} y={-0.4 * P} width={2.2 * P} height={2 * P} rx={2} className="sd-slot" />
        {plugged && (
          <>
            <rect x={1.6 * P} y={-1.6 * P} width={1.8 * P} height={1.4 * P} rx={1.5} className="chip" />
            <path d={`M ${2.5 * P} ${-1.6 * P} V ${-3 * P}`} fill="none" stroke="#1f2937" strokeWidth={3} />
          </>
        )}
        <rect x={0.3 * P} y={-6 * P} width={4.4 * P} height={2.7 * P} rx={2} className="chip" />
        <rect x={0.6 * P} y={-5.7 * P} width={3.8 * P} height={2.1 * P} fill={plugged && state === "ready" ? "#1d4ed8" : "#111827"} />
        <text x={2.5 * P} y={-4.4 * P} textAnchor="middle" className="silk chip-label">
          PC
        </text>
        <rect x={-0.2 * P} y={-3.3 * P} width={5.4 * P} height={0.4 * P} rx={1} fill="#9ca3af" />
        <text x={2.5 * P} y={-6.4 * P} textAnchor="middle" className="silk small value">
          {plugged ? (PC_STATE[state] ?? state) : t("케이블 뽑음")}
        </text>
      </g>
    );
  },
};

const LOCKS = ["Num", "Caps", "Scroll"];

export const usbKeyboard: PartDef = {
  kind: "usb-keyboard",
  name: t("USB 키보드"),
  category: "module",
  description:
    t("보드를 USB 호스트로 쓸 때 연결하는 키보드입니다. D−는 PA11, D+는 PA12, VBUS는 5V, GND는 보드의 GND에 연결하세요. 풀스피드 HID 키보드(부트 프로토콜)로 동작하며, 펌웨어가 주소를 정하고 설정을 마친 뒤부터 누른 키를 보고합니다. 글자는 아래 'USB 키보드' 탭에서 입력합니다. 영문 자판이라 영문자·숫자·기호만 입력할 수 있습니다."),
  w: 13,
  h: 5,
  pins: PINS.map((id, i) => ({
    id,
    x: 5 + i,
    y: 5,
    label: { VBUS: t("VBUS (보드의 5V)"), "D-": "D− (PA11)", "D+": "D+ (PA12)", GND: "GND" }[id]!,
  })),
  props: {},
  render: (_props, visual) => {
    const ready = visual.text === "ready";
    const leds = visual.value ?? 0;
    return (
      <g data-usb-keyboard={ready ? "ready" : "off"} data-leds={leds}>
        <Board x={4} />
        <rect x={5.2 * P} y={-0.6 * P} width={2.6 * P} height={2 * P} rx={1} className="sd-slot" />
        <path d={`M ${6.5 * P} ${-0.6 * P} V ${-1.6 * P}`} fill="none" stroke="#1f2937" strokeWidth={3} />
        <rect x={0} y={-6.6 * P} width={13 * P} height={5 * P} rx={3} className="chip" />
        {[0, 1, 2].map((row) =>
          Array.from({ length: 12 }, (_, i) => (
            <rect
              key={`${row}-${i}`}
              x={(0.5 + row * 0.25 + i * 0.98) * P}
              y={(-5.6 + row * 0.95) * P}
              width={0.8 * P}
              height={0.75 * P}
              rx={0.8}
              fill="#4b5563"
            />
          )),
        )}
        <rect x={3.4 * P} y={-2.7 * P} width={6 * P} height={0.75 * P} rx={0.8} fill="#4b5563" />
        {LOCKS.map((name, i) => (
          <circle key={name} cx={(10.8 + i * 0.7) * P} cy={-6.1 * P} r={1.1} fill={leds & (1 << i) ? "#4ade80" : "#14532d"}>
            <title>{`${name} Lock`}</title>
          </circle>
        ))}
        <text x={6.5 * P} y={-7 * P} textAnchor="middle" className="silk small value">
          {ready ? t("연결됨") : t("연결 안 됨")}
        </text>
        {visual.unpowered && <NoPower x={6.5 * P} y={6.4 * P} />}
      </g>
    );
  },
};
