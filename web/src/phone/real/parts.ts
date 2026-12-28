// The simulator's parts as things one buys and plugs in. What is said here
// must hold for the common modules, not for one shop's.
import { t } from "../../i18n";

export interface RealPart {
  /** What a jumper meets there: a hole of a plug ("plug"), header pins ("pins", as most modules have), or bare leads and screw terminals ("bare"). */
  end: "plug" | "pins" | "bare";
  /** To know before buying or plugging in. */
  note?: string;
  /** What to see to when it is turned the wrong way round. */
  turn?: string;
  /** Its supply pin must not get 5 V. */
  only3v3?: string;
  /** What it takes from 5 V when it works, about (mA; of one LED of a strip). */
  mA?: number;
  /** The pins that are screw terminals, where the others are header pins. */
  screw?: string[];
  /** Something the drawing does without and the table does not. `once`: one is enough for all of them. */
  add?: { need: string; say: string; once?: boolean; /** Between which of its pins, as a step of its own (`say`: with the holes {a} and {b}). */ across?: { pins: [string, string]; say: (a: string, b: string) => string } };
  /** To be got besides it. */
  with?: { need: string; say: string }[];
  /** Stands for a model that is not sold like this. */
  model?: boolean;
}

const I2C = t("핀 순서가 제품마다 다릅니다. 모듈에 인쇄된 이름을 보고 꽂으세요.");
const SENSOR = t("핀 순서와 감도가 제품마다 다릅니다. 모듈의 작은 나사로 기준을 맞추는 제품도 있습니다.");
const MOTOR = t("모터의 전원은 보드에서 얻지 말고 따로 준비하고, GND끼리는 이으세요.");

export const REAL: Record<string, RealPart> = {
  "led-5mm": { end: "bare", turn: t("긴 다리가 A(+)이고 짧은 다리가 K(−)입니다. 거꾸로 꽂으면 켜지지 않습니다.") },
  "rgb-led": { end: "bare", turn: t("가장 긴 다리가 공통 다리(COM)입니다. 나머지 세 다리의 순서는 제품마다 다를 수 있습니다.") },
  resistor: { end: "bare", note: t("방향은 없습니다. 색 띠나 멀티미터로 값을 확인하세요.") },
  "tact-switch": { end: "bare", note: t("다리 넷짜리 6 × 6 mm 제품입니다."), turn: t("홈을 사이에 두고 마주 보는 두 다리는 안에서 늘 이어져 있습니다. 신호와 GND는 서로 대각선인 다리에 이어야 합니다.") },
  "tact-switch-6mm": { end: "bare", note: t("다리 넷짜리 6 × 6 mm 제품입니다."), turn: t("홈을 사이에 두고 마주 보는 두 다리는 안에서 늘 이어져 있어, 신호와 GND를 왼쪽 줄과 오른쪽 줄에 나눠 꽂습니다. 모양이 다른 스위치면 멀티미터로 이어진 다리를 먼저 찾으세요.") },
  "buzzer-active": { end: "bare", note: t("전기만 넣으면 소리가 나는 ‘능동’ 부저입니다."), turn: t("긴 다리가 +입니다.") },
  "buzzer-passive": { end: "bare", note: t("음높이를 바꿀 수 있는 ‘수동’ 부저입니다. 능동 부저로는 가락이 나오지 않습니다."), turn: t("+ 표시가 있으면 그쪽이 신호 쪽입니다.") },
  potentiometer: { end: "bare", turn: t("가운데 다리가 W입니다. 양 끝을 바꾸면 도는 방향만 반대가 됩니다.") },
  ldr: { end: "bare", note: t("방향은 없습니다. 제품마다 저항 값이 달라 기준 밝기를 다시 맞춰야 할 수 있습니다.") },
  "temp-sensor": { end: "bare", turn: t("납작한 면을 앞으로 두고 다리 이름을 데이터시트에서 확인하세요. 거꾸로 꽂으면 뜨거워집니다.") },
  servo: { end: "plug", mA: 250, note: t("흔한 서보는 갈색(검정)이 GND, 빨강이 V+, 주황(노랑, 흰색)이 SIG입니다.") },
  "dc-motor": { end: "pins", mA: 200, note: MOTOR },
  "oled-ssd1306": { end: "pins", note: I2C },
  "oled-ssd1306-spi": { end: "pins", note: I2C },
  "rtc-ds3231": { end: "pins", note: t("시계가 꺼지지 않으려면 단추 전지가 있어야 합니다. 충전 회로가 있는 모듈에 충전할 수 없는 전지(CR2032)를 넣지 마세요.") },
  aht20: { end: "pins", note: I2C },
  "sd-card": { end: "pins", note: t("모듈에 따라 5V로만 켜지는 것이 있습니다. 카드는 FAT32로 포맷하세요.") },
  "sd-socket": { end: "pins", note: t("레귤레이터가 없는 소켓이라 3.3V에 연결합니다. 24 MHz 신호이니 선을 10 cm 이내로 짧게 쓰고, CMD와 D0–D3에 47 kΩ 풀업이 없는 제품이면 핀의 내부 풀업을 켜세요.") },
  "i2s-amp": { end: "pins", mA: 300, note: t("스피커는 따로 준비합니다(4 Ω이나 8 Ω, 3 W). 스피커의 두 선은 앰프의 +와 −에만 연결하고 GND에는 연결하지 마세요. 처음에는 소리를 작게 만들어 시험하세요.") },
  "i2s-mic": { end: "pins", note: t("핀 머리를 납땜해야 하는 제품이 많습니다. 납땜할 때 가운데의 작은 소리 구멍을 막지 마세요."), only3v3: t("INMP441은 5V에 연결하면 고장납니다.") },
  "usb-pc": { end: "pins", note: t("USB 커넥터 브레이크아웃 보드를 고르세요. ST-LINK로 전원을 받는 동안 VBUS를 보드의 5V에 연결하지 마세요. D−와 D+ 선은 짧게, 나란히 연결합니다.") },
  "usb-keyboard": { end: "pins", note: t("USB-A 암 커넥터 브레이크아웃 보드에 키보드를 꽂습니다. 값싼 키보드는 로스피드인 것이 많아 이 코드로는 읽지 못합니다.") },
  "neopixel-strip": { end: "bare", mA: 20, turn: t("화살표가 시작하는 DIN 쪽에 신호를 이으세요. DOUT 쪽에 이으면 켜지지 않습니다.") },
  "neopixel-ring": { end: "bare", mA: 20, turn: t("DIN에 신호를 이으세요. 선을 납땜해야 하는 제품이 많습니다.") },
  "neopixel-matrix": { end: "bare", mA: 20, turn: t("DIN에 신호를 이으세요. 전류를 많이 쓰니 전원을 따로 준비하세요.") },
  dht: { end: "pins", note: t("모듈이 아니라 센서만 샀으면 DATA와 VCC 사이에 10 kΩ 저항이 필요합니다. DHT11과 DHT22는 코드의 설정이 다릅니다.") },
  "seven-segment": { end: "bare", note: t("제품마다 핀 배치가 다릅니다. 산 제품의 핀 배치를 확인하세요.") },
  "seven-segment-4": { end: "bare", note: t("제품마다 핀 배치가 다릅니다. 산 제품의 핀 배치를 확인하세요.") },
  "lcd-i2c": { end: "pins", note: t("뒷면에 I2C 보드가 붙은 제품을 고르세요. 켜졌는데 글자가 안 보이면 뒷면의 파란 나사로 진하기를 맞춥니다.") },
  "keypad-4x4": { end: "plug", note: t("필름 키패드는 핀 순서가 그림과 다를 수 있습니다. 눌러도 다른 키가 나오면 선의 순서를 확인하세요.") },
  "rotary-encoder": { end: "pins", note: I2C },
  thermistor: { end: "bare", note: t("방향은 없습니다. 25 °C에서의 저항 값이 회로와 같은 것을 고르세요.") },
  "hc-sr04": { end: "pins", note: t("5V로 켜는 제품은 ECHO에서도 5V가 나옵니다. 그림에 정한 보드 핀을 그대로 쓰세요. 5V를 견디지 못하는 핀도 있습니다.") },
  ds18b20: { end: "bare", add: { need: t("저항 4.7 kΩ (DS18B20의 DQ와 VDD 사이)"), say: t("회로 그림에 없는 저항이 하나 필요합니다. 4.7 kΩ 저항을 DQ와 VDD 사이에 꽂으세요. 센서가 여러 개여도 하나면 됩니다. 없으면 온도가 읽히지 않습니다. 저항이 붙은 모듈이면 따로 넣지 않아도 됩니다."), once: true, across: { pins: ["DQ", "VDD"], say: (a, b) => t("저항의 두 다리를 {a|과/와} {b}에 꽂기", { a, b }) } }, turn: t("다리 이름을 데이터시트에서 확인하세요. GND와 VDD를 바꾸면 뜨거워집니다.") },
  "stepper-28byj48": { end: "pins", mA: 250, note: t("ULN2003 드라이버 보드와 함께 파는 것을 고르세요.") },
  mpu6050: { end: "pins", note: I2C },
  max7219: { end: "pins", mA: 150, turn: t("DIN이 있는 쪽이 입력입니다. DOUT 쪽에 이으면 켜지지 않습니다.") },
  "ir-receiver": { end: "bare", note: t("NEC 방식 리모컨이 필요합니다. 다리 순서는 제품마다 다릅니다.") },
  hc05: { end: "pins", note: t("보드의 신호는 3.3V라 그대로 이어도 됩니다. 처음 비밀번호는 보통 1234나 0000입니다.") },
  relay: { end: "pins", mA: 80, screw: ["NO", "COM", "NC"], note: t("점퍼로 Low와 High를 고르는 제품도 있습니다. 가정용 전기(220V)는 잇지 마세요.") },
  hc595: { end: "bare", turn: t("홈이 있는 쪽이 왼쪽입니다. 홈에서 시계 반대 방향으로 1번부터 셉니다.") },
  hc165: { end: "bare", turn: t("홈이 있는 쪽이 왼쪽입니다. 홈에서 시계 반대 방향으로 1번부터 셉니다."), note: t("쓰지 않는 입력 핀도 GND나 VCC에 연결하세요. 비워 두면 값이 제멋대로 바뀝니다.") },
  tm1637: { end: "pins", note: I2C },
  "tm1637-keys": { end: "pins", note: t("키의 개수와 번호 순서는 제품마다 다릅니다. 누른 키와 다른 번호가 나오면 콘솔에서 읽은 값을 보고 코드의 순서를 맞추세요.") },
  joystick: { end: "pins", note: t("+5V라고 인쇄돼 있어도 회로 그림대로 3.3V에 이으세요. 5V에 이으면 보드의 아날로그 핀이 상할 수 있습니다.") },
  pir: { end: "pins", note: t("켜고 1분쯤 예열해야 합니다. 핀 이름이 뚜껑에 가려진 제품도 있습니다.") },
  bmp280: { end: "pins", note: I2C, only3v3: t("전압 변환기가 없는 작은 모듈이 많습니다.") },
  bme280: { end: "pins", note: t("BMP280을 BME280이라고 파는 제품이 있습니다. 칩 ID가 0x60이어야 습도를 측정하는 BME280입니다."), only3v3: t("전압 변환기가 없는 작은 모듈이 많습니다.") },
  battery: { end: "bare", note: t("그림에 적힌 전압과 같은 것을 준비하세요."), turn: t("+와 −를 바꾸면 부품이 바로 상합니다.") },
  "stepper-nema17": { end: "plug", note: t("같은 코일의 두 선을 먼저 찾으세요. 멀티미터로 재면 같은 코일끼리만 이어져 있습니다.") },
  a4988: { end: "pins", add: { need: t("전해 콘덴서 100 µF, 35 V 이상 (A4988의 VMOT와 GND 사이)"), say: t("회로 그림에 없는 콘덴서가 필요합니다. 모터 전원이 튀는 것을 막아 드라이버를 지킵니다. 띠가 있는 다리(−)가 GND 쪽입니다. 거꾸로 꽂으면 터질 수 있습니다. 드라이버와 가까울수록 좋으니 짧은 점퍼선을 쓰세요."), across: { pins: ["VMOT", "GND"], say: (a, b) => t("콘덴서의 긴 다리(+)를 {a}에, 띠가 있는 다리(−)를 {b}에 꽂기", { a, b }) } }, turn: t("거꾸로 꽂으면 바로 탑니다. 핀 이름을 보고 방향을 두 번 확인하세요."), note: t("켜진 채로 모터 선을 빼지 마세요. 드라이버가 상합니다.") },
  l298n: { end: "pins", mA: 40, screw: ["OUT1", "OUT2", "OUT3", "OUT4", "12V", "GND", "5V"], note: MOTOR },
  "esc-bldc": { end: "plug", note: t("프로펠러는 빼고 시험하세요. 다칠 수 있습니다.") },
  "bldc-hall": { end: "bare", mA: 20, note: MOTOR },
  bldc: { end: "bare", note: MOTOR },
  "bridge-3ph": { end: "pins", note: t("제품마다 핀과 최대 전압이 많이 다릅니다. 데이터시트를 확인하세요.") },
  "rfid-rc522": { end: "pins", note: t("핀 머리를 납땜해야 하는 제품이 많습니다."), only3v3: t("RC522는 5V에 이으면 상합니다.") },
  "tft-st7735": { end: "pins", note: I2C },
  "tft-ili9341": { end: "pins", note: I2C },
  max6675: { end: "pins", turn: t("열전대의 + 선을 모듈의 +에 이으세요. 거꾸로면 뜨거울수록 온도가 내려갑니다.") },
  max31855: { end: "pins", turn: t("열전대의 + 선을 모듈의 +에 이으세요. 거꾸로면 뜨거울수록 온도가 내려갑니다.") },
  "can-mcp2515": { end: "pins", note: t("상대가 되는 CAN 장치가 하나 더 있어야 합니다. 크리스털이 8 MHz인지 16 MHz인지 확인해 코드와 맞추세요.") },
  "soil-moisture": { end: "pins", note: SENSOR },
  "gas-mq2": { end: "pins", mA: 160, note: t("켜고 몇 분 데워야 하고 겉이 뜨거워집니다. 안전 장치로 쓰지 마세요.") },
  "flame-sensor": { end: "pins", note: SENSOR },
  "sound-sensor": { end: "pins", note: SENSOR },
  "water-sensor": { end: "pins", note: SENSOR },
  "ir-obstacle": { end: "pins", note: SENSOR },
  "touch-ttp223": { end: "pins", note: I2C },
  "reed-switch": { end: "bare", note: t("자석과 한 쌍인 제품을 고르세요. 자석이 가까울 때 붙는 것과 떨어지는 것이 있습니다.") },
  bh1750: { end: "pins", note: I2C },
  ina219: { end: "pins", note: t("재려는 부품과 한 줄로(직렬로) 이어야 합니다. 나란히 이으면 합선됩니다.") },
  hx711: { end: "pins", note: t("로드셀이 따로 필요합니다. 무게를 아는 물건으로 값을 한 번 맞춰야 합니다.") },
  "fan-5v": { end: "bare", mA: 150, turn: t("빨간 선이 +입니다.") },
  "solenoid-lock": { end: "bare", mA: 500, add: { need: t("다이오드 1N4007 (솔레노이드 잠금의 두 선 사이)"), say: t("회로 그림에 없는 다이오드를 달아 두면 좋습니다. 띠가 있는 쪽을 +에, 다른 쪽을 −에 이으세요. 끌 때 튀는 전압을 막습니다.") }, note: t("오래 켜 두면 뜨거워집니다. 5V로 움직이는 제품인지 확인하세요. 12V 제품이 많습니다.") },
  "eeprom-24c32": { end: "pins", note: I2C },
  pca9685: { end: "pins", note: t("칩의 전원은 VCC, 서보의 전원은 V+로 따로 들어갑니다. 여기서는 서보의 선을 하나씩 잇습니다. 서보 플러그를 PWM 줄의 세 핀에 그대로 꽂아도 되는데, 그때는 서보의 선 대신 드라이버의 V+와 GND를 전원에 이으세요.") },
  "motor-encoder": { end: "plug", mA: 250, note: MOTOR },
  "plant-pot": { end: "bare", model: true, mA: 250, note: t("토양 수분 센서, 작은 물 펌프, 펌프를 켜고 끌 릴레이나 MOSFET 모듈로 만듭니다.") },
  "heat-box": { end: "bare", model: true, mA: 450, note: t("온도 센서, 5V 팬, 히터 대신 쓸 것(예: LED)으로 만듭니다. 진짜 히터는 지켜보는 사람 없이 켜지 마세요.") },
  "water-tank": { end: "bare", model: true, mA: 450, note: t("수위 센서, 작은 물 펌프, 밸브와 그것을 켜고 끌 릴레이나 MOSFET 모듈로 만듭니다. 물과 보드는 멀리 두세요.") },
  "robot-car": { end: "bare", model: true, mA: 120, with: [{ need: t("모터용 전지와 홀더 (바퀴 모터의 전압에 맞는 것)"), say: t("바퀴 모터에만 씁니다. +는 모터 드라이버의 모터 전원에, −는 드라이버와 보드의 GND에 이으세요.") }], note: t("바퀴 둘 달린 자동차 키트, 모터 드라이버, 초음파 센서, 선 센서 5개, 모터용 전지로 만듭니다. L_IA부터 R_IB까지는 모터 드라이버의 입력에, TRIG와 ECHO는 초음파 센서에, S1~S5는 선 센서에 이으세요. 모터 전원은 전지에서 드라이버로 넣고, 전지의 −를 보드의 GND와 이으세요.") },
};
