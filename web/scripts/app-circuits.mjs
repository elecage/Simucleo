// The circuits of the application examples (firmware/app-*), written down
// as parts and the nets of their pins; the placement and the jumpers are
// worked out here and saved as web/examples/<name>.simucleo.json.
//
//   node scripts/app-circuits.mjs [--part=1/4] [name-filter …]
//
// Parts that plug into a breadboard stand side by side in it (a second one
// is added when the first is full), the other modules around it. A few
// arrangements are tried and the one with the least wire is kept. After
// changing a circuit here, run this and then scripts/m38-snapshot.mjs.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { essentialNets, loadAppModel } from "./appmodel.mjs";
import { saveCircuit, web } from "./circuits.mjs";
import { rewire, seat } from "./route.mjs";

// ------------------------------------------------------- part helpers
// Each returns { id, kind, props, pins: { pin: net }, width } — `width` is
// the breadboard columns of a part that plugs in, `at` its first pin's
// place in them. Nets are board pins ("D7", "5V", "GND") or "@name" for a
// net without the board.

const V3 = "3V3";
const V5 = "5V";
const G = "GND_P1";
const module = (id, kind, pins, props = {}) => ({ id, kind, props, pins });
const plug = (id, kind, pins, width, at, props = {}) => ({ id, kind, props, pins, width, at });

const led = (id, net, color = "red") => ({ id, led: true, net, color, width: 6 });
const btn = (id, net) => plug(id, "tact-switch", { "1a": net, "2a": G }, 4, ["1a", "e", 0]);
const buzzer = (net, id = "bz") => plug(id, "buzzer-passive", { "+": net, "-": G }, 3, ["+", "f", 0]);
const pot = (net, position = 0.5, id = "pot") => plug(id, "potentiometer", { 1: G, W: net, 2: V3 }, 3, ["1", "f", 0], { position });
const tmp36 = (net, temp = 25) => plug("tmp", "temp-sensor", { VS: V3, OUT: net, GND: G }, 3, ["VS", "f", 0], { model: "TMP36", temp });
const i2c = { SCL: "D15", SDA: "D14" };
const rtc = () => plug("rtc", "rtc-ds3231", { ...i2c, VCC: V3, GND: G }, 7, ["SCL", "f", 1]);
const aht = (props = {}) => plug("aht", "aht20", { VCC: V3, GND: G, ...i2c }, 4, ["VCC", "f", 0], props);
const mpu = () => plug("imu", "mpu6050", { VCC: V3, GND: G, ...i2c }, 9, ["VCC", "f", 2]);
const sonar = (trig, echo, distance = 50) => plug("us", "hc-sr04", { VCC: V5, TRIG: trig, ECHO: echo, GND: G }, 10, ["VCC", "f", 3], { distance });
const knob = (sw) => plug("enc", "rotary-encoder", { CLK: "D7", DT: "D8", SW: sw, "+": V3, GND: G }, 6, ["CLK", "f", 0]);
const dht = (net, humidity = 50) => plug("dht", "dht", { VCC: V3, DATA: net, GND: G }, 5, ["VCC", "f", 1], { model: "DHT22", temp: 24, humidity });
/** Light sensor below a 10 kΩ resistor: the darker, the higher. */
const ldr = (net, lux = 300) => ({ id: "ldr", divider: "ldr", net, lux, width: 7 });
/** 5 V signal to 3.3 V: 10 kΩ over 20 kΩ. */
const divider = (from, to) => ({ id: "div", divider: "5v", from, net: to, width: 10 });

const oled = () => module("oled", "oled-ssd1306", { GND: G, VCC: V3, ...i2c });
const lcd = () => module("lcd", "lcd-i2c", { GND: G, VCC: V5, ...i2c });
const tm = (clk, dio) => module("disp", "tm1637", { CLK: clk, DIO: dio, VCC: V3, GND: G });
const servo = (net, id = "sv") => module(id, "servo", { SIG: net, "V+": V5, GND: G });
const lux = (value = 300) => module("bh", "bh1750", { VCC: V3, GND: G, ...i2c }, { lux: value });
const eeprom = () => module("mem", "eeprom-24c32", { VCC: V3, GND: G, ...i2c });
const relay = (net, no, id = "k1", com = V5) => module(id, "relay", { VCC: V5, GND: G, IN: net, COM: com, NO: no }, { trigger: "low" });
const load = (kind, id, plus) => module(id, kind, { "+": plus, "-": G });
const touch = (net) => module("touch", "touch-ttp223", { VCC: V3, GND: G, DO: net });
const reed = (net) => module("door", "reed-switch", { 1: net, 2: G });
const pir = (net) => module("pir", "pir", { VCC: V5, OUT: net, GND: G });
const ir = (net) => module("ir", "ir-receiver", { OUT: net, GND: G, VCC: V3 });
const near = (id, net, distance = 30) => module(id, "ir-obstacle", { VCC: V3, GND: G, DO: net }, { distance });
const scale = (sck, dt, full, grams = 0) => module("scale", "hx711", { VCC: V3, GND: G, SCK: sck, DT: dt }, { grams, full });
const bt = () => module("bt", "hc05", { RXD: "D8", TXD: "D2", GND: G, VCC: V5 });
const strip = () => module("strip", "neopixel-strip", { DIN: "D5", VCC: V5, GND: G }, { count: 8 });
const ring = () => module("ring", "neopixel-ring", { DIN: "D5", VCC: V5, GND: G }, { count: 12 });
const motor = (load = 0) => module("mot", "motor-encoder", { VCC: V5, GND: G, IA: "D3", IB: "D6", A: "D7", B: "D8" }, { load });
const CAR = { VCC: V5, GND: G, L_IA: "D3", L_IB: "D6", R_IA: "D5", R_IB: "A3" };
const LINE = { S1: "D7", S2: "D8", S3: "D9", S4: "D10", S5: "D11" };
const SONAR = { TRIG: "D12", ECHO: "D4" };
const TICKS = { ENC_L: "A0", ENC_R: "A1" };
const car = (pins, props) => module("car", "robot-car", { ...CAR, ...pins }, props);
const pca = (channels) => module("drv", "pca9685", { VCC: V3, GND: G, ...i2c, "V+": V5, ...Object.fromEntries(channels.map((c, i) => [`PWM${i}`, `@s${i}`])) });
const arm = (names) => names.map((n, i) => servo(`@s${i}`, n));

/** name → [project name, parts] */
export const CIRCUITS = {
  // smart home
  "app-keypad-lock": ["비밀번호 도어락", [
    module("kp", "keypad-4x4", { R1: "D2", R2: "D3", R3: "D4", R4: "D5", C1: "D6", C2: "D7", C3: "D8", C4: "D9" }),
    relay("D10", "@bolt"), load("solenoid-lock", "lock", "@bolt"), buzzer("D12"), lcd(), eeprom(),
  ]],
  "app-rfid-lock": ["카드로 여는 도어락", [
    module("rfid", "rfid-rc522", { SDA: "D10", SCK: "D13", MOSI: "D11", MISO: "D12", GND: G, RST: "D9", "3V3": V3 }),
    relay("D7", "@bolt"), load("solenoid-lock", "lock", "@bolt"), led("ok", "D5", "green"), led("no", "D6"), buzzer("D8"), eeprom(),
  ]],
  "app-door-alarm": ["현관문 침입 경보기", [reed("D2"), touch("D3"), led("led", "D6"), buzzer("D8")]],
  "app-motion-light": ["현관 자동 조명", [pir("D7"), ldr("A0", 5), led("lamp", "D6", "yellow")]],
  "app-auto-curtain": ["자동 커튼", [lux(300), servo("D9"), btn("sw1", "D4")]],
  "app-smart-plug": ["전력량 재는 스마트 플러그", [
    module("ina", "ina219", { VCC: V3, GND: G, ...i2c, "VIN+": V5, "VIN-": "@sensed" }),
    relay("D7", "@load", "k1", "@sensed"), load("fan-5v", "fan", "@load"), oled(), btn("sw1", "D4"),
  ]],
  "app-gas-alarm": ["가스 누출 경보와 환풍", [
    module("gas", "gas-mq2", { VCC: V5, GND: G, AO: "@gas", DO: "D2" }), divider("@gas", "A0"),
    relay("D7", "@fan"), load("fan-5v", "fan", "@fan"), led("led", "D6"), buzzer("D8"),
  ]],
  "app-fire-alarm": ["화재 감지기", [
    module("flame", "flame-sensor", { VCC: V3, GND: G, DO: "D2", AO: "A1" }), tmp36("A0"), led("led", "D6"), buzzer("D8"),
  ]],
  "app-leak-guard": ["누수 차단기", [
    module("leak", "water-sensor", { VCC: V3, GND: G, AO: "A0" }), relay("D7", "@valve"), load("solenoid-lock", "valve", "@valve"),
    led("ok", "D5", "green"), led("bad", "D6"), buzzer("D8"), btn("sw1", "D4"),
  ]],
  "app-remote-fan": ["리모컨 선풍기", [ir("D2"), module("m", "dc-motor", { IA: "D3", IB: "D4", VCC: V5, GND: G }), tm("D9", "D10")]],
  "app-clap-lamp": ["박수로 켜는 조명", [module("mic", "sound-sensor", { VCC: V3, GND: G, DO: "D2" }), led("lamp", "D7", "yellow")]],
  "app-bluetooth-home": ["스마트폰으로 집 제어", [bt(), led("lamp", "D6", "yellow"), relay("D7", "@fan"), load("fan-5v", "fan", "@fan"), servo("D9", "blind"), aht()]],
  "app-mood-lamp": ["다이얼 무드등", [knob("D4"), ring()]],
  "app-sunrise-alarm": ["해돋이 알람 시계", [rtc(), oled(), ring(), buzzer("D8"), btn("sw1", "D4")]],
  "app-doorbell": ["방문 기록 초인종", [touch("D3"), buzzer("D8"), led("led", "D6"), rtc(), lcd(), btn("sw1", "D4")]],
  "app-weather-station": ["방 안 환경 측정기", [aht(), lux(), oled(), btn("sw1", "D4")]],
  "app-garage-door": ["안전한 차고 문", [btn("sw1", "D4"), servo("D9"), near("eye", "D2"), led("open", "D5", "green"), led("move", "D6"), buzzer("D8")]],
  "app-pet-feeder": ["반려동물 자동 급식기", [scale("D2", "D3", "500"), servo("D9"), lcd(), btn("sw1", "D4")]],
  "app-humidifier": ["가습기 자동 조절", [dht("D7", 40), relay("D10", "@fan"), load("fan-5v", "fan", "@fan"), led("led", "D6", "blue"), lcd(), pot("A0")]],
  // everyday devices
  "app-pomodoro": ["공부 집중 타이머", [oled(), buzzer("D8"), btn("sw1", "D4"), btn("sw2", "D5")]],
  "app-kitchen-timer": ["요리 타이머", [knob("D4"), tm("D9", "D10"), buzzer("D6")]],
  "app-kitchen-scale": ["주방 저울", [scale("D2", "D3", "1000"), lcd(), btn("sw1", "D4"), btn("sw2", "D5"), buzzer("D8")]],
  "app-dday-clock": ["디데이 시계", [rtc(), lcd(), btn("sw1", "D4")]],
  "app-desk-lamp": ["밝기를 맞추는 스탠드", [lux(200), oled(), led("lamp", "D6", "white"), pir("D7")]],
  "app-posture-coach": ["거북목 방지 알리미", [sonar("D2", "D3", 60), led("good", "D5", "green"), led("bad", "D6"), buzzer("D8")]],
  "app-pill-box": ["약 먹는 시간 알림함", [rtc(), lcd(), reed("D2"), led("led", "D6"), buzzer("D8")]],
  "app-parking-lot": ["주차장 차단기", [near("out", "D2"), near("in", "D3"), servo("D9"), tm("D7", "D10"), led("free", "D5", "green"), led("full", "D6")]],
  "app-queue-number": ["은행 대기 번호표", [btn("sw1", "D4"), btn("sw2", "D5"), tm("D9", "D10"), lcd(), buzzer("D8")]],
  "app-people-counter": ["출입 인원 계수기", [near("outer", "D2"), near("inner", "D3"), oled(), led("lamp", "D6", "yellow")]],
  "app-noise-meter": ["교실 소음 신호등", [module("mic", "sound-sensor", { VCC: V3, GND: G, AO: "A0" }), strip(), buzzer("D8")]],
  "app-reaction-game": ["반응 속도 대결", [led("go", "D6", "green"), buzzer("D8"), btn("swA", "D4"), btn("swB", "D5"), lcd()]],
  "app-memory-game": ["기억력 게임", [
    btn("sw1", "D2"), btn("sw2", "D3"), btn("sw3", "D4"), btn("sw4", "D5"),
    led("red", "D6"), led("green", "D7", "green"), led("blue", "D9", "blue"), led("yellow", "D10", "yellow"), buzzer("D8"),
  ]],
  "app-shake-dice": ["흔들어 굴리는 주사위", [mpu(), oled(), buzzer("D8")]],
  "app-digital-level": ["디지털 수평계", [mpu(), oled(), buzzer("D8")]],
  "app-fridge-guard": ["냉장고 문 알림", [reed("D2"), tmp36("A0", 4), led("led", "D6"), buzzer("D8"), lcd()]],
  "app-plant-watering": ["화분 자동 물주기", [
    module("plant", "plant-pot", { VCC: V5, GND: G, PUMP: "@pump", AO: "A0" }), relay("D7", "@pump"), led("led", "D6", "blue"), btn("sw1", "D4"),
  ]],
  "app-soil-monitor": ["화분 표정 표시기", [module("soil", "soil-moisture", { VCC: V3, GND: G, AO: "A0" }), oled(), btn("sw1", "D4")]],
  "app-smart-farm": ["미니 스마트팜", [
    module("plant", "plant-pot", { VCC: V5, GND: G, PUMP: "@pump", AO: "A0" }), relay("D7", "@pump"), lux(400), aht(), lcd(),
    led("grow", "D6", "white"), relay("D10", "@fan", "k2"), load("fan-5v", "fan", "@fan"),
  ]],
  "app-water-tank": ["물탱크 수위 조절", [
    module("tank", "water-tank", { VCC: V5, GND: G, PUMP: "@pump", VALVE: "@valve", AO: "A0" }), relay("D7", "@pump"), relay("D8", "@valve", "k2"),
    tm("D9", "D10"), led("led", "D6"), btn("sw1", "D4"),
  ]],
  "app-incubator": ["PID 온도 조절 부화기", [module("box", "heat-box", { VCC: V5, GND: G, HEAT: "D6", FAN: "D3", OUT: "A0" }), servo("D9"), oled()]],
  "app-temp-logger": ["전원이 꺼져도 남는 온도 기록계", [rtc(), eeprom(), aht(), btn("sw1", "D4")]],
  // robots
  "app-robot-bluetooth": ["블루투스 조종 자동차", [car(SONAR, { track: "room", boxX: 90, boxY: 30 }), bt()]],
  "app-line-follower": ["라인트레이서 첫걸음", [car(LINE, { track: "oval" })]],
  "app-line-pid": ["PD 제어 라인트레이서", [car({ ...LINE, ...TICKS }, { track: "curves" })]],
  "app-robot-avoid": ["장애물 피하는 로봇", [car(SONAR, { track: "room", boxX: 60, boxY: 40 })]],
  "app-wall-follower": ["벽 따라가는 로봇", [car(SONAR, { track: "corridor", look: 60 })]],
  "app-robot-square": ["바퀴 회전수로 사각형 그리기", [car(TICKS, { track: "empty" })]],
  "app-robot-parking": ["거리를 재며 주차하기", [car(SONAR, { track: "room", boxX: 90, boxY: 40 }), oled(), buzzer("D2")]],
  "app-motor-speed": ["모터 속도 PID 제어", [motor(), pot("A0"), oled()]],
  "app-motor-position": ["모터 각도 제어", [motor(), btn("sw1", "D4"), btn("sw2", "D5")]],
  "app-robot-arm": ["4축 로봇 팔", [pca([0, 1, 2, 3]), ...arm(["base", "shoulder", "elbow", "grip"])]],
  "app-arm-teach": ["동작을 기억하는 로봇 팔", [pot("A0", 0.5, "pot1"), pot("A1", 0.5, "pot2"), servo("D9", "sv1"), servo("D10", "sv2"), btn("sw1", "D4"), btn("sw2", "D5"), eeprom()]],
  "app-radar": ["초음파 레이더", [servo("D9"), sonar("D2", "D3", 45), oled(), buzzer("D8")]],
  "app-pan-tilt": ["조이스틱 카메라 받침대", [module("joy", "joystick", { GND: G, "+5V": V3, VRx: "A0", VRy: "A1", SW: "D4" }), servo("D9", "pan"), servo("D10", "tilt")]],
  "app-gimbal": ["수평을 지키는 짐벌", [mpu(), servo("D9", "roll"), servo("D10", "pitch")]],
  "app-conveyor": ["무게로 나누는 컨베이어", [
    module("belt", "dc-motor", { IA: "D3", IB: "D4", VCC: V5, GND: G }), near("eye", "D2"), scale("D7", "D8", "2000", 500), servo("D9"), led("heavy", "D6"), btn("sw1", "D5"),
  ]],
  "app-elevator": ["4층 엘리베이터", [
    module("mot", "stepper-28byj48", { IN1: "D8", IN2: "D9", IN3: "D10", IN4: "D11", VCC: V5, GND: G }),
    btn("sw1", "D3"), btn("sw2", "D4"), btn("sw3", "D5"), btn("sw4", "D6"), lcd(),
  ]],
  "app-quadruped": ["네 발 로봇 걸음", [pca([0, 1, 2, 3, 4, 5, 6, 7]), ...arm(["hipFL", "kneeFL", "hipFR", "kneeFR", "hipBL", "kneeBL", "hipBR", "kneeBR"]), ir("D2")]],
  // tools
  "app-i2c-scanner": ["I2C 주소 찾기", [oled(), aht(), rtc(), lux(), eeprom()]],
  "app-servo-tester": ["서보 시험기", [pot("A0"), servo("D9"), btn("sw1", "D4"), oled()]],
  "app-morse": ["모스 부호 연습기", [btn("sw1", "D4"), buzzer("D8"), led("led", "D6"), lcd()]],
  "app-metronome": ["메트로놈", [pot("A0", 0.48), btn("sw1", "D4"), btn("sw2", "D5"), buzzer("D8"), led("led", "D6"), oled()]],
  "app-command-shell": ["명령어로 부품 시험하기", [led("led", "D6"), servo("D9"), buzzer("D8"), pot("A0"), btn("sw1", "D4")]],
};

// ----------------------------------------------------------- expansion

/** Parts that are one unit in the lists above but several on the board. */
function expand(list) {
  const parts = [];
  const units = []; // what stands in the breadboard: { width, seats: [[id, pin, row, col]] }
  const modules = [];
  const nets = new Map();
  const join = (net, id, pin) => {
    if (!nets.has(net)) nets.set(net, net.startsWith("@") ? [] : [`nucleo:${net}`]);
    nets.get(net).push(`${id}:${pin}`);
  };
  for (const p of list) {
    if (p.led) {
      parts.push({ id: p.id, kind: "led-5mm", props: { color: p.color } }, { id: `r_${p.id}`, kind: "resistor", props: { ohms: "330" } });
      join(p.net, `r_${p.id}`, "1");
      join(`@${p.id}`, `r_${p.id}`, "2");
      join(`@${p.id}`, p.id, "A");
      join(G, p.id, "K");
      // As in the hand-made circuits: the resistor runs in row g to the anode's column.
      units.push({ width: p.width, seats: [[p.id, "K", "f", 3], [`r_${p.id}`, "1", "g", 0]] });
    } else if (p.divider) {
      const [r1, r2] = p.divider === "ldr" ? ["r_ldr", "ldr"] : ["r1", "r2"];
      parts.push({ id: r1, kind: "resistor", props: { ohms: "10k" } });
      parts.push(p.divider === "ldr" ? { id: r2, kind: "ldr", props: { lux: p.lux } } : { id: r2, kind: "resistor", props: { ohms: "20k" } });
      join(p.divider === "ldr" ? V3 : p.from, r1, "1");
      join(p.net, r1, "2");
      join(p.net, r2, "1");
      join(G, r2, "2");
      units.push({ width: p.width, seats: [[r1, "1", "g", 0], [r2, "1", p.divider === "ldr" ? "f" : "h", 4]] });
    } else {
      parts.push({ id: p.id, kind: p.kind, props: p.props });
      for (const [pin, net] of Object.entries(p.pins)) join(net, p.id, pin);
      if (p.at) units.push({ width: p.width, seats: [[p.id, ...p.at]] });
      else modules.push(p.id);
    }
  }
  return { parts, units, modules, nets: [...nets].map(([name, pins]) => [name, pins]) };
}

/** The nets as the editor sees them (with the pins the board joins itself). */
function wanted(model, parts, nets) {
  const ref = (k) => ({ part: k.split(":")[0], pin: k.split(":")[1] });
  const wires = nets.flatMap(([, pins]) => pins.slice(1).map((k) => ({ a: ref(pins[0]), b: ref(k) }))).map((w, i) => ({ id: `w${i}`, ...w }));
  // Far apart: pins at one point count as plugged together.
  const all = [{ id: "nucleo", kind: "nucleo-f401re", props: {} }, ...parts].map((p, i) => ({ ...p, x: 100 * i, y: 0 }));
  return essentialNets(model, { parts: all, wires });
}

/** A repeatable random order. */
function shuffled(list, seed) {
  const a = [...list];
  let s = seed;
  for (let i = a.length - 1; seed && i > 0; i--) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    const j = s % (i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** One arrangement: throws when something does not fit or cannot be wired. */
function arrange(model, name, title, spec, seed) {
  const { parts, units, modules, nets } = expand(spec);
  const def = (id) => model.PART_BY_KIND[parts.find((p) => p.id === id).kind];
  const supplies = [V3, V5].filter((v) => nets.some(([n, pins]) => n === v && pins.length > 1));
  const wantBoard = units.length > 0 || modules.length > 1;
  const project = {
    format: "simucleo-project",
    version: 1,
    name: title,
    parts: [{ id: "nucleo", kind: "nucleo-f401re", x: 4, y: 2, props: {} }],
    wires: [],
  };
  // Fill the breadboards left to right.
  const boards = [];
  const newBoard = () => {
    const id = `bb${boards.length + 1}`;
    boards.push({ id, col: 2 });
    project.parts.push({ id, kind: "breadboard-half", x: 42, y: 4 + 24 * (boards.length - 1), props: {} });
  };
  if (wantBoard) newBoard();
  project.parts.push(...parts.map((p) => ({ id: p.id, kind: p.kind, x: 0, y: 0, props: p.props })));
  const slack = units.reduce((s, u) => s + u.width, 0);
  const gap = units.length && slack + units.length * 2 <= 28 ? 2 : 1;
  for (const u of shuffled(units, seed)) {
    if (boards.at(-1).col + u.width - 1 > 30) newBoard();
    const bb = boards.at(-1);
    for (const [id, pin, row, dc] of u.seats) seat(model, project, id, pin, `${bb.id}:${row}${bb.col + dc}`);
    bb.col += u.width + gap;
  }
  // The other modules in rows right of the breadboards, wide ones below.
  const left = wantBoard ? 80 : 44;
  let x = left, y = 2, rowH = 0;
  const limit = left + (modules.length > 6 ? 52 : 40);
  for (const id of shuffled(modules, seed)) {
    const d = def(id);
    if (x > left && x + d.w > limit) {
      x = left;
      y += rowH + 5;
      rowH = 0;
    }
    const side = d.pins.some((p) => p.x === 0 && p.y > 0 && p.y < d.h); // pins on the left: room for their wires
    Object.assign(project.parts.find((p) => p.id === id), { x: x + (side ? 3 : 0), y });
    x += d.w + 4 + (side ? 3 : 0);
    rowH = Math.max(rowH, d.h);
  }
  const rails = {};
  const main = supplies.includes(V3) && units.length && !spec.some((p) => p.width && p.pins && Object.values(p.pins).includes(V5)) ? V3 : supplies.at(-1);
  const other = supplies.find((s) => s !== main);
  for (const b of boards) {
    if (main) rails[`${b.id}:bp`] = `nucleo:${main}`;
    rails[`${b.id}:bn`] = `nucleo:${G}`;
    if (other && b.id === "bb1") {
      rails[`${b.id}:tp`] = `nucleo:${other}`;
      rails[`${b.id}:tn`] = `nucleo:${G}`;
    }
  }
  rewire(model, project, wanted(model, parts, nets), { rails });
  let length = 0;
  for (const w of project.wires) {
    const at = (e) => {
      const p = project.parts.find((q) => q.id === e.part);
      const pin = model.PART_BY_KIND[p.kind].pins.find((q) => q.id === e.pin);
      return { x: p.x + pin.x, y: p.y + pin.y };
    };
    const pts = [at(w.a), ...w.points, at(w.b)];
    for (let i = 1; i < pts.length; i++) length += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y) + 2;
  }
  return { project, length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const model = await loadAppModel();
  // --part 1/4: every fourth circuit, to share the work between processes.
  const share = /^--part=(\d+)\/(\d+)$/.exec(process.argv[2] ?? "");
  const filters = process.argv.slice(share ? 3 : 2);
  for (const [i, [name, [title, spec]]] of Object.entries(CIRCUITS).entries()) {
    if (share && i % Number(share[2]) !== Number(share[1]) - 1) continue;
    if (filters.length && !filters.some((f) => name.includes(f))) continue;
    let best, error;
    for (let seed = 0, done = 0; seed < 12 && done < 4; seed++) {
      try {
        const a = arrange(model, name, title, spec, seed);
        done++;
        if (!best || a.length < best.length) best = a;
      } catch (e) {
        error ??= e;
      }
    }
    if (!best) {
      console.error(`${name}: ${error.message}`);
      process.exitCode = 1;
      continue;
    }
    const file = `${name}.simucleo.json`;
    saveCircuit(`examples/${file}`, join(web, "examples", file), best.project);
    console.log(`${name}: ${best.project.wires.length} jumpers, length ${best.length}`);
  }
}
