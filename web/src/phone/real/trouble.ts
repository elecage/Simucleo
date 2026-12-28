// "실물이 안 될 때": from what one sees to what to look at, the likely and
// easy first, each with what the simulator shows for the same place.
import type { PlacedPart } from "../../editor/model";
import { t } from "../../i18n";
import type { Device } from "../snippets";
import { REAL } from "./parts";

export interface Try {
  say: string;
  /** What makes the pins' values change: to be pressed or moved in the simulator. */
  press?: boolean;
  /** Those of `pins` that carry a voltage of the part, not High or Low ("A0"). */
  volts?: string[];
  /** Board pins to compare with the simulator ("D7"). */
  pins?: string[];
  /** The part to compare. */
  part?: string;
  /** Look at the wiring again. */
  wires?: boolean;
}
export interface Symptom {
  id: string;
  title: string;
  tries: Try[];
}

const LAMPS = ["led-5mm", "rgb-led", "seven-segment", "seven-segment-4"];
const PIXELS = ["neopixel-ring", "neopixel-strip", "neopixel-matrix"];
const SCREENS = ["lcd-i2c", "oled-ssd1306", "oled-ssd1306-spi", "tm1637", "tm1637-keys", "max7219", "tft-st7735", "tft-ili9341"];
const KEYS = ["tact-switch", "touch-ttp223", "keypad-4x4", "reed-switch", "joystick", "rotary-encoder"];
/** The outputs of KEYS that are a voltage between Low and High. */
const VOLTS = ["VRx", "VRy"];
const MOVERS = ["servo", "dc-motor", "stepper-28byj48", "stepper-nema17", "motor-encoder", "relay", "fan-5v", "solenoid-lock", "esc-bldc", "bldc", "bldc-hall", "robot-car"];
const SOUND = ["buzzer-active", "buzzer-passive", "i2s-amp"];
const SENSORS = ["ldr", "temp-sensor", "aht20", "dht", "thermistor", "hc-sr04", "ds18b20", "mpu6050", "bmp280", "bme280", "bh1750", "ina219", "hx711", "soil-moisture", "gas-mq2", "flame-sensor", "sound-sensor", "i2s-mic", "water-sensor", "ir-obstacle", "pir", "max6675", "max31855", "rtc-ds3231", "potentiometer", "rfid-rc522"];
const I2C = ["lcd-i2c", "oled-ssd1306", "aht20", "mpu6050", "bmp280", "bme280", "bh1750", "ina219", "rtc-ds3231", "eeprom-24c32", "pca9685"];

/** What to do to it, and what is to be seen. */
function keySay(kind: string, name: string, pins: string): string {
  if (kind === "keypad-4x4") return t("{name}: 아래에서 키를 눌러 보세요. {pins} 가운데 그 키의 가로줄이나 세로줄 핀 하나가 누르는 동안만 바뀝니다. 실물에서 한 줄의 키만 안 되면 그 줄의 선을 확인하세요.", { name, pins });
  if (kind === "rotary-encoder") return t("{name}: 아래에서 돌려 보세요. {pins}의 값은 돌리거나 누르는 동안만 바뀝니다. 실물에서도 천천히 움직일 때 그 핀과 GND 사이의 전압이 바뀌어야 합니다.", { name, pins });
  if (kind === "joystick" || kind === "reed-switch") return t("{name}: 시뮬레이터에서 움직일 때 {pins}의 값이 바뀌는 것을 보세요. 실물에서도 그 핀과 GND 사이의 전압이 같이 바뀌어야 합니다.", { name, pins });
  return t("{name}: 시뮬레이터에서 누를 때 {pins}의 값이 바뀌는 것을 보세요. 실물에서도 그 핀과 GND 사이의 전압이 같이 바뀌어야 합니다.", { name, pins });
}

export function symptomsOf(parts: PlacedPart[], devices: Device[], names: Map<string, string>): Symptom[] {
  const on = (id: string) => [...new Set(Object.values(devices.find((d) => d.part === id)?.pins ?? {}))];
  const which = (kinds: string[]) => parts.filter((p) => kinds.includes(p.kind));
  const name = (p: PlacedPart) => names.get(p.id) ?? p.id;
  /** The same for each part: what to compare. */
  const compare = (ps: PlacedPart[], say: (p: PlacedPart, pins: string) => string, press?: boolean): Try[] => ps.slice(0, 4).map((p) => {
      const wired = devices.find((d) => d.part === p.id)?.pins ?? {};
      const pins = on(p.id);
      return pins.length
        ? { say: say(p, pins.join(", ")), pins, part: p.id, press, volts: press ? VOLTS.flatMap((x) => wired[x] ?? []) : pins.filter((x) => /^A\d$/.test(x)) }
        : { say: t("{name|은/는} 보드 핀이 아니라 다른 부품을 거쳐 움직입니다. 그 사이의 부품이 먼저 제대로 움직이는지 보세요.", { name: name(p) }), part: p.id, wires: true };
    });
  const turns = (ps: PlacedPart[]): Try[] => [...new Set(ps.map((p) => p.kind))].flatMap((k) => (REAL[k]?.turn ? [{ say: REAL[k].turn! }] : []));
  const notes = (ps: PlacedPart[]): Try[] => [...new Set(ps.map((p) => p.kind))].flatMap((k) => [...(REAL[k]?.add ? [{ say: REAL[k].add!.say }] : []), ...(REAL[k]?.note ? [{ say: REAL[k].note! }] : [])]);
  const power: Try = { say: t("부품의 전원과 GND를 확인하세요. 브레드보드의 + 줄과 − 줄이 보드와 이어져 있나요? 긴 브레드보드는 줄이 가운데에서 끊긴 것도 있습니다."), wires: true };
  const loose: Try = { say: t("선을 하나씩 살짝 눌러 보고, 한 칸 옆에 꽂히지 않았는지 세어 보세요. 가장 흔한 원인입니다."), wires: true };
  const same: Try = { say: t("시뮬레이터에서는 되나요? 거기서도 안 되면 배선이 아니라 회로나 코드를 고쳐야 합니다.") };
  const i2c = (ps: PlacedPart[]): Try[] =>
    ps.some((p) => I2C.includes(p.kind))
      ? [
          { say: t("SCL과 SDA를 서로 바꿔 꽂지 않았는지 보세요."), pins: ["D15", "D14"] },
          { say: t("I2C 주소가 다른 제품일 수 있습니다. LCD는 0x27과 0x3F, OLED는 0x3C와 0x3D가 흔합니다. 코드의 주소를 바꿔 다시 빌드해 보세요.") },
        ]
      : [];

  const out: Symptom[] = [
    {
      id: "board",
      title: t("PC에 보드가 안 보여요"),
      tries: [
        { say: t("보드의 빨간 불 LD3이 켜져 있나요? 꺼져 있으면 케이블이나 USB 구멍을 바꿔 보세요.") },
        { say: t("충전만 되는 USB 케이블이면 불은 켜져도 PC에 나타나지 않습니다. 다른 케이블로 바꿔 보세요.") },
        { say: t("꽂아 둔 선을 모두 빼고 보드만 이어 보세요. 그때 보이면 배선에 합선이 있습니다."), wires: true },
        { say: t("점퍼 JP5가 U5V 쪽에 있는지, CN2의 점퍼 두 개가 꽂혀 있는지 보세요.") },
        { say: t("윈도우에서 드라이브가 없으면 ST 홈페이지의 ST-LINK 드라이버를 깔아 보세요.") },
      ],
    },
    {
      id: "nothing",
      title: t("파일을 넣었는데 아무 일도 없어요"),
      tries: [
        same,
        { say: t("드라이브에 FAIL.TXT가 생겼으면 열어 보세요. 넣지 못한 이유가 적혀 있습니다. USB를 뺐다 꽂고 다시 넣으세요.") },
        { say: t("확장자가 .bin인 파일을 넣었는지, 이 회로의 파일이 맞는지 보세요.") },
        { say: t("보드의 검은 버튼(RESET)을 한 번 누르세요.") },
        { say: t("BOOT0 핀(CN7의 7번)에 선이 꽂혀 있으면 빼세요. 꽂혀 있으면 다른 프로그램이 시작됩니다.") },
        { say: t("부품을 모두 빼고 다시 해 보세요. 그때 되면 전기가 모자라거나 합선된 곳이 있습니다."), wires: true },
      ],
    },
  ];
  const add = (id: string, title: string, kinds: string[], tries: (ps: PlacedPart[]) => Try[]) => {
    const ps = which(kinds);
    if (ps.length) out.push({ id, title, tries: tries(ps) });
  };
  add("lamp", t("LED가 안 켜져요"), LAMPS, (ps) => [
    same,
    ...turns(ps),
    ...compare(ps, (p, pins) => t("{name}: 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })),
    { say: t("LED의 다른 쪽이 GND에 이어져 있으면, 보드 핀에 꽂은 선을 빼서 3V3에 꽂아 보세요(저항은 그대로 둡니다). 켜지면 LED와 저항은 멀쩡하고 핀이나 코드가 문제입니다.") },
    { say: t("저항 값을 확인하세요. 10 kΩ처럼 크면 아주 어둡게 켜집니다.") },
    loose,
  ]);
  add("pixel", t("NeoPixel이 안 켜지거나 색이 이상해요"), PIXELS, (ps) => [same, power, ...turns(ps), ...compare(ps, (p, pins) => t("{name}: 신호선이 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })), { say: t("보드의 신호는 3.3V라 5V로 켠 NeoPixel이 못 알아듣기도 합니다. 전원을 조금 낮추거나 전압 변환기(74AHCT125)를 넣어 보세요.") }, loose]);
  add("screen", t("화면이 비어 있어요"), SCREENS, (ps) => [same, power, ...compare(ps, (p, pins) => t("{name}: 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })), ...i2c(ps), ...(ps.some((p) => p.kind === "lcd-i2c") ? [{ say: t("LCD 뒷면의 파란 나사를 조금씩 돌려 보세요. 뒷불만 켜지고 글자가 안 보이는 것은 대부분 진하기 문제입니다.") }] : []), ...turns(ps), loose]);
  add("key", t("버튼을 눌러도 반응이 없어요"), KEYS, (ps) => [same, ...compare(ps, (p, pins) => keySay(p.kind, name(p), pins), true), ...turns(ps), power, loose]);
  add("sensor", t("센서 값이 이상해요"), SENSORS, (ps) => [same, power, ...compare(ps, (p, pins) => t("{name}: 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })), ...i2c(ps), ...notes(ps), { say: t("값이 나오지만 조금 다르면 고장이 아닐 수 있습니다. 실물은 온도, 빛, 제품에 따라 다릅니다. 코드의 기준값을 실물에 맞추세요.") }, loose]);
  add("move", t("모터나 릴레이가 안 움직여요"), MOVERS, (ps) => [same, { say: t("움직이려 할 때 보드가 꺼졌다 켜지거나 떨기만 하면 전기가 모자란 것입니다. 5V 전원을 따로 쓰고 GND끼리 이으세요.") }, power, ...compare(ps, (p, pins) => t("{name}: 신호선이 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })), ...notes(ps), ...turns(ps), loose]);
  add("sound", t("소리가 안 나요"), SOUND, (ps) => [same, ...compare(ps, (p, pins) => t("{name}: 보드 핀 {pins}에 꽂혀 있나요?", { name: name(p), pins })), ...notes(ps), ...turns(ps), loose]);
  out.push({
    id: "console",
    title: t("PC의 콘솔에 글자가 안 나와요"),
    tries: [
      same,
      { say: t("시리얼 프로그램(PuTTY, Tera Term 등)에서 ‘STLink Virtual COM Port’를 고르고 속도를 115200으로 맞추세요. 글자가 깨지면 속도가 다른 것입니다.") },
      { say: t("D0과 D1에 꽂은 선을 빼세요. 콘솔이 쓰는 핀입니다.") },
      { say: t("프로그램이 시작할 때만 쓰는 글자는 이미 지나갔을 수 있습니다. 검은 버튼(RESET)을 누르세요.") },
    ],
  });
  out.push({
    id: "restart",
    title: t("보드가 자꾸 다시 시작하거나 뜨거워요"),
    tries: [
      { say: t("바로 USB와 전원을 뽑으세요. 뜨거운 부품이 있으면 그 부품의 전원과 GND가 바뀌지 않았는지 보세요."), wires: true },
      { say: t("전원과 GND가 바로 닿은 곳이 없는지 보세요. 멀티미터가 있으면 전원을 뺀 채 3V3–GND, 5V–GND가 ‘삐’ 하고 이어지지 않는지 재세요."), wires: true },
      { say: t("모터, NeoPixel, 릴레이를 하나씩 빼 보세요. 빼서 멈추면 전기가 모자란 것이니 전원을 따로 쓰세요.") },
      { say: t("컴퓨터의 다른 USB 구멍이나 전원이 있는 USB 허브로 바꿔 보세요.") },
    ],
  });
  return out;
}
