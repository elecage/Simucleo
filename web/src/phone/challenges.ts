// What to try next with one's own project: goals that fit its parts, and
// whether the program reaches them. A check runs the firmware from the
// start, works the parts, and looks at what the outputs did meanwhile.
import type { FrameLike } from "../lessons/behaviour";
import { digitsText, pixelLevel } from "../lessons/behaviour";
import { t } from "../i18n";
import { dims, type Device } from "./snippets";

type Props = Record<string, number>;
export type Act = { at: number; press: string; down: boolean } | { at: number; set: string; props: Props };

interface FramePart extends Omit<FrameLike["parts"][number], "id"> {
  id: string;
  on?: number;
}
export interface Sample {
  /** ms from the reset. */
  t: number;
  parts: FramePart[];
}

export interface Challenge {
  id: string;
  title: string;
  goal: string;
  hint: string;
  ms: number;
  acts: Act[];
  /** Why it is not reached yet; null: it is. */
  judge: (samples: Sample[], console: string) => string | null;
}

/** How a part is worked: what makes it say "no" and "yes" (a switch is pressed). */
const DRIVE: Record<string, [off: Props, on: Props] | "press"> = {
  "tact-switch": "press",
  "touch-ttp223": "press",
  potentiometer: [{ position: 0.1 }, { position: 0.9 }],
  ldr: [{ lux: 5000 }, { lux: 5 }],
  "temp-sensor": [{ temp: 20 }, { temp: 35 }],
  "soil-moisture": [{ moisture: 90 }, { moisture: 0 }],
  "ir-obstacle": [{ distance: 30 }, { distance: 5 }],
  "hc-sr04": [{ distance: 100 }, { distance: 10 }],
  pir: [{ motion: 0, warmup: 3, delay: 3 }, { motion: 1 }],
};
/** Inputs with values for the console, but nothing to turn on and off by. */
const TELLS = ["dht", "joystick"];
/** When (ms) an input can first say "yes", how long it is held for a short one, and how much later it says "no". */
const pace = (kind: string) => (kind === "pir" ? { from: 3500, hold: 500, after: 3000 } : { from: 1000, hold: 700, after: 0 });
/** The names of "no" and "yes". */
const SAID: Record<string, () => [off: string, on: string]> = {
  "tact-switch": () => [t("스위치를 놓았을 때"), t("스위치를 누르고 있을 때")],
  "touch-ttp223": () => [t("손을 뗐을 때"), t("손을 대고 있을 때")],
  potentiometer: () => [t("손잡이를 왼쪽으로 돌렸을 때"), t("손잡이를 오른쪽으로 돌렸을 때")],
  ldr: () => [t("밝을 때"), t("어두울 때")],
  "temp-sensor": () => [t("20 °C일 때"), t("35 °C일 때")],
  "soil-moisture": () => [t("흙이 젖었을 때"), t("흙이 말랐을 때")],
  "ir-obstacle": () => [t("앞에 아무것도 없을 때"), t("앞에 물체가 있을 때")],
  "hc-sr04": () => [t("물체가 100 cm에 있을 때"), t("물체가 10 cm에 있을 때")],
  pir: () => [t("움직임이 없을 때"), t("움직임이 있을 때")],
};

/** How strongly an output is on, 0–1. */
function level(kind: string, p: FramePart | undefined): number {
  if (!p) return 0;
  if (kind === "led-5mm") return p.brightness?.[0] ?? 0;
  if (kind === "neopixel-ring") return pixelLevel(p.leds ?? []);
  return p.on ?? 0;
}
const ON = 0.04;

interface Out {
  id: string;
  kind: string;
  name: string;
}

class Seen {
  constructor(private samples: Sample[]) {}
  levels(o: Out, from: number, to: number): number[] {
    return this.samples.filter((s) => s.t >= from && s.t <= to).map((s) => level(o.kind, s.parts.find((p) => p.id === o.id)));
  }
  mean(o: Out, from: number, to: number): number {
    const v = this.levels(o, from, to);
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
  }
  /** The share of the time it was on. */
  share(o: Out, from: number, to: number): number {
    const v = this.levels(o, from, to);
    return v.length ? v.filter((x) => x > ON).length / v.length : 0;
  }
  /** How often it went on. */
  times(o: Out, from: number, to: number): number {
    let on = false;
    let n = 0;
    for (const v of this.levels(o, from, to)) {
      const now = v > ON;
      if (now && !on) n++;
      on = now;
    }
    return n;
  }
  part(id: string, from: number, to: number) {
    return this.samples.filter((s) => s.t >= from && s.t <= to).flatMap((s) => s.parts.filter((p) => p.id === id));
  }
}

/** When an output has to be on, or off. */
type Expect = [from: number, to: number, on: boolean, when: string];
const follows = (o: Out, list: Expect[]) => (samples: Sample[]) => {
  const seen = new Seen(samples);
  for (const [from, to, on, when] of list) {
    const share = seen.share(o, from, to);
    if (on ? share < 0.9 : share > 0.1)
      return on
        ? t("{when} {out|이/가} 켜져 있어야 하는데 꺼져 있었습니다.", { when, out: o.name })
        : t("{when} {out|이/가} 꺼져 있어야 하는데 켜져 있었습니다.", { when, out: o.name });
  }
  return null;
};

const press = (id: string, from: number, to: number): Act[] => [
  { at: from, press: id, down: true },
  { at: to, press: id, down: false },
];

/** The goals for these parts, the easy ones first. */
export function challengesFor(devices: Device[]): Challenge[] {
  const out: Challenge[] = [];
  const inputs = devices.filter((d) => DRIVE[d.kind]);
  const button = inputs.find((d) => DRIVE[d.kind] === "press");
  const sensor = inputs.find((d) => d !== button);
  const input = sensor ?? button;
  const order = ["led-5mm", "neopixel-ring", "buzzer-passive", "relay"];
  const lamps: Out[] = devices
    .filter((d) => order.includes(d.kind))
    .map((d) => ({ id: d.part, kind: d.kind, name: d.kind === "led-5mm" ? "LED" : d.name }));
  const lamp = lamps.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
  /** Put an input at "no" (0) or "yes" (1). */
  const put = (d: Device, at: number, yes: 0 | 1): Act => {
    const how = DRIVE[d.kind];
    return how === "press" ? { at, press: d.part, down: !!yes } : { at, set: d.part, props: how[yes] };
  };
  const said = (d: Device) => SAID[d.kind]();
  const rest = inputs.map((d) => put(d, 0, 0)).filter((a) => "set" in a);

  // The starter code paints the ring by a value, not by `on`.
  const byOn = lamp?.kind === "neopixel-ring" ? ` ${t("링을 level로 칠하고 있으면 pixels_fill(on ? 0x402000 : 0)으로 바꿔야 on을 따릅니다.")}` : "";

  if (inputs.length || devices.some((d) => TELLS.includes(d.kind)))
    out.push({
      id: "calm",
      title: t("천천히 보여 주기"),
      goal: t("콘솔에 값이 1초에 한 번만 나오게 하세요."),
      hint: t("every(&shown, 300)의 300은 0.3초입니다."),
      ms: 6000,
      acts: rest,
      judge: (_, text) => {
        const n = text.split("\n").filter((l) => /\d/.test(l)).length;
        if (!n) return t("콘솔에 값이 나오지 않았습니다.");
        return n < 4 || n > 8 ? t("6초 동안 {n}번 나왔습니다. 6번쯤이어야 합니다.", { n }) : null;
      },
    });
  if (lamp) {
    // (The input it had must go on working.)
    const again = input ? Math.max(2600, pace(input.kind).from) : 0;
    out.push({
      id: "b1",
      title: input ? t("파란 버튼으로도 켜기") : t("파란 버튼으로 켜기"),
      goal: input
        ? t("보드의 파란 버튼(B1)을 누르는 동안에도 {out|이/가} 켜지게 하세요.", { out: lamp.name })
        : t("보드의 파란 버튼(B1)을 누르는 동안에만 {out|이/가} 켜지게 하세요.", { out: lamp.name }),
      hint: (input ? t("B1은 누르면 0입니다. on의 조건에 || !pin_read(BUTTON)을 더해 보세요.") : t("B1은 누르면 0입니다. on을 !pin_read(BUTTON)으로 정해 보세요.")) + byOn,
      ms: input ? again + 1500 : 2800,
      acts: [...rest, ...press("B1", 1000, 1900), ...(input ? [put(input, again + 200, 1), put(input, again + 1450, 0)] : [])],
      judge: follows(lamp, [
        [600, 950, false, t("아무것도 누르지 않았을 때")],
        [1200, 1850, true, t("B1을 누르고 있을 때")],
        [2200, 2700, false, t("B1을 놓은 뒤")],
        ...(input ? [[again + 700, again + 1400, true, said(input)[1]] as Expect] : []),
      ]),
    });
  }
  if (lamp && input) {
    const [no, yes] = said(input);
    const { from, hold, after } = pace(input.kind);
    const gone = from + hold + after;
    out.push({
      id: "invert",
      title: t("거꾸로 켜기"),
      goal: t("{no} 켜지고, {yes} 꺼지게 하세요.", { no, yes }),
      hint: t("조건 전체를 괄호로 묶고 앞에 !를 붙이면 반대가 됩니다.") + byOn,
      ms: from + 1800,
      acts: [...rest, put(input, from + 200, 1), put(input, from + 1700, 0)],
      judge: follows(lamp, [
        [600, from + 150, true, no],
        [from + 700, from + 1600, false, yes],
      ]),
    });
    if (["led-5mm", "buzzer-passive"].includes(lamp.kind))
      out.push({
        id: "blink",
        title: lamp.kind === "led-5mm" ? t("깜빡이는 경고등") : t("삐- 삐- 울리기"),
        goal: t("{yes} {out|이/가} 1초에 두 번쯤 켜졌다 꺼지게 하세요. 그렇지 않으면 꺼져 있어야 합니다.", { yes, out: lamp.name }),
        hint: t("millis() / 250 % 2는 0.25초마다 0과 1을 오갑니다. on && (millis() / 250 % 2)처럼 함께 쓰세요."),
        ms: from + 3400,
        acts: [...rest, put(input, from, 1), put(input, from + 3300, 0)],
        judge: (samples) => {
          const seen = new Seen(samples);
          const early = follows(lamp, [[500, from - 50, false, no]])(samples);
          if (early) return early;
          const n = seen.times(lamp, from + 300, from + 3200);
          return n < 4 || n > 9 ? t("{yes} 3초 동안 {n}번 켜졌습니다. 6번쯤이어야 합니다.", { yes, n }) : null;
        },
      });
    out.push({
      id: "hold",
      title: t("2초 더 켜 두기"),
      goal: t("{no}에도 {out|이/가} 바로 꺼지지 않고 2초쯤 더 켜져 있게 하세요.", { no, out: lamp.name }),
      hint: t("조건이 참일 때마다 static uint32_t last에 millis()를 적어 두고, millis() - last < 2000이면 켜세요. 처음에는 꺼져 있도록 last가 0인지도 보세요.") + byOn,
      ms: gone + 3500,
      acts: [...rest, put(input, from, 1), put(input, from + hold, 0)],
      judge: follows(lamp, [
        [500, from - 50, false, t("시작한 뒤 아무 일이 없을 때")],
        [from + 400, gone - 50, true, yes],
        [gone + 300, gone + 1500, true, t("{no}부터 1초가 지났을 때", { no })],
        [gone + 2800, gone + 3400, false, t("{no}부터 3초가 지났을 때", { no })],
      ]),
    });
  }
  if (lamp && button) {
    if (!sensor)
      out.push({
        id: "toggle",
        title: t("한 번 누르면 켜고, 또 누르면 끄기"),
        goal: t("누를 때마다 {out|이/가} 켜졌다 꺼졌다 바뀌게 하세요.", { out: lamp.name }),
        hint:
          (button.kind === "tact-switch"
            ? t("static bool lamp를 만들고, button_pressed()가 참이면 lamp = !lamp로 뒤집으세요.")
            : t("static bool lamp와 지난번 값을 기억할 변수를 만들고, 0에서 1로 바뀐 순간에만 lamp = !lamp로 뒤집으세요.")) + byOn,
        ms: 4000,
        acts: [...rest, ...press(button.part, 1000, 1150), ...press(button.part, 2400, 2550)],
        judge: follows(lamp, [
          [500, 950, false, t("아직 누르지 않았을 때")],
          [1500, 2350, true, t("한 번 눌렀다 놓은 뒤")],
          [2900, 3900, false, t("두 번째로 눌렀다 놓은 뒤")],
        ]),
      });
    else if (sensor.kind !== "pir") {
      const [no, yes] = said(sensor);
      out.push({
        id: "mute",
        title: t("버튼으로 끄기"),
        goal: t("{yes} 켜진 {out|이/가} 버튼을 누르면 꺼지게 하세요. {no} 다시 준비되어, 다음번 {yes} 또 켜져야 합니다.", { no, yes, out: lamp.name }),
        hint: t("static bool muted를 만드세요. 버튼을 누르면 1로, 조건이 거짓이 되면 0으로 바꾸고, on && !muted일 때만 켭니다.") + byOn,
        ms: 6200,
        acts: [...rest, put(sensor, 800, 1), ...press(button.part, 2000, 2150), put(sensor, 3600, 0), put(sensor, 4600, 1), put(sensor, 6100, 0)],
        judge: follows(lamp, [
          [1400, 1950, true, yes],
          [2600, 3500, false, t("버튼을 누른 뒤")],
          [5200, 6000, true, t("다시 {yes}", { yes })],
        ]),
      });
    }
  }
  const knob = inputs.find((d) => d.kind === "potentiometer" || d.kind === "ldr" || d.kind === "soil-moisture");
  if (knob) {
    const [no, yes] = said(knob);
    const acts = [...rest, put(knob, 1800, 1)];
    const led = devices.find((d) => d.kind === "led-5mm" && dims(d.pins.A ?? "", devices));
    if (led) {
      const o: Out = { id: led.part, kind: led.kind, name: led.name };
      out.push({
        id: "dim",
        title: t("값만큼 밝게"),
        goal: t("{no} 어둡고 {yes} 밝게, LED의 밝기가 값을 따라가게 하세요. 완전히 꺼지면 안 됩니다.", { no, yes }),
        hint: t("pin_out(), pin_write() 대신 pwm_init({pin}, 1000)과 pwm_write({pin}, 0에서 1까지의 값)을 쓰세요. 값은 adc_read() / 4095.0f입니다.", { pin: led.pins.A }),
        ms: 3600,
        acts,
        judge: (samples) => {
          const seen = new Seen(samples);
          const [a, b] = [seen.mean(o, 800, 1750), seen.mean(o, 2300, 3500)];
          if (a < 0.005) return t("{no} LED가 완전히 꺼져 있었습니다. 조금은 켜져 있어야 합니다.", { no });
          return b < a * 1.5 ? t("밝기가 거의 바뀌지 않았습니다 ({a}% → {b}%).", { a: Math.round(a * 100), b: Math.round(b * 100) }) : null;
        },
      });
    }
    const servo = devices.find((d) => d.kind === "servo");
    if (servo)
      out.push({
        id: "reverse",
        title: t("반대로 돌기"),
        goal: t("{no} 180° 쪽으로, {yes} 0° 쪽으로 서보가 돌게 하세요.", { no, yes }),
        hint: t("1 - level은 level이 커질수록 작아집니다."),
        ms: 3800,
        acts,
        judge: (samples) => {
          const seen = new Seen(samples);
          const last = (from: number, to: number) => seen.part(servo.part, from, to).at(-1)?.angle ?? 0;
          const [a, b] = [last(800, 1750), last(2500, 3700)];
          return a - b < 60 ? t("{no} {a}°, {yes} {b}°였습니다.", { no, yes, a: Math.round(a), b: Math.round(b) }) : null;
        },
      });
    const ring = devices.find((d) => d.kind === "neopixel-ring");
    if (ring)
      out.push({
        id: "colour",
        title: t("파랑에서 빨강으로"),
        goal: t("{no} 파란색, {yes} 빨간색으로 빛나게 하세요.", { no, yes }),
        hint: t("색은 0xRRGGBB입니다. 값이 2000보다 크면 0x400000, 아니면 0x000040을 칠해 보세요."),
        ms: 3600,
        acts,
        judge: (samples) => {
          const seen = new Seen(samples);
          const rgb = (from: number, to: number) => {
            const c = seen.part(ring.part, from, to).at(-1)?.leds?.[0] ?? 0;
            return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
          };
          const [a, b] = [rgb(800, 1750), rgb(2300, 3500)];
          if (!(a[2] > 10 && a[2] > a[0] * 1.5 && a[2] > a[1] * 1.5)) return t("{no} 파란색이 아니었습니다.", { no });
          return b[0] > 10 && b[0] > b[1] * 1.5 && b[0] > b[2] * 1.5 ? null : t("{yes} 빨간색이 아니었습니다.", { yes });
        },
      });
  }
  const sonar = devices.find((d) => d.kind === "hc-sr04");
  if (sonar && lamp && ["led-5mm", "buzzer-passive"].includes(lamp.kind))
    out.push({
      id: "faster",
      title: t("가까울수록 빠르게"),
      goal: t("물체가 가까울수록 {out|이/가} 더 빨리 깜빡이게(울리게) 하세요. 18 cm보다 5 cm에서 훨씬 빨라야 합니다.", { out: lamp.name }),
      hint: t("먼저 int step = cm * 20; if (step < 40) step = 40;으로 정수를 만들고, on && (millis() / step % 2)처럼 쓰세요. step이 작을수록 빨리 깜빡입니다."),
      ms: 7000,
      acts: [...rest, { at: 0, set: sonar.part, props: { distance: 18 } }, { at: 3500, set: sonar.part, props: { distance: 5 } }],
      judge: (samples) => {
        const seen = new Seen(samples);
        const [far, near] = [seen.times(lamp, 500, 3400), seen.times(lamp, 4000, 6900)];
        if (far < 2) return t("18 cm에서 3초 동안 {n}번 켜졌습니다. 두 번은 넘어야 합니다.", { n: far });
        return near < far * 1.5 ? t("18 cm에서 {far}번, 5 cm에서 {near}번 켜졌습니다. 더 차이가 나야 합니다.", { far, near }) : null;
      },
    });
  const leds = devices.filter((d) => d.kind === "led-5mm");
  if (leds.length > 1)
    out.push({
      id: "turns",
      title: t("번갈아 켜기"),
      goal: t("LED 두 개({a}, {b})가 서로 번갈아 켜지게 하세요. 둘이 함께 켜지거나 꺼지면 안 됩니다.", { a: leds[0].pins.A, b: leds[1].pins.A }),
      hint: t("bool first = millis() / 500 % 2;를 만들고 하나에는 first, 다른 하나에는 !first를 쓰세요."),
      ms: 4500,
      acts: rest,
      judge: (samples) => {
        const seen = new Seen(samples);
        const [a, b] = leds.map((d) => seen.levels({ id: d.part, kind: d.kind, name: d.name }, 700, 4400).map((v) => v > ON));
        const apart = a.filter((v, i) => v !== b[i]).length / Math.max(1, a.length);
        const [ta, tb] = [a, b].map((v) => v.filter(Boolean).length / Math.max(1, v.length));
        if (Math.min(ta, tb) < 0.15) return t("한쪽만 켜졌습니다.");
        return apart < 0.85 ? t("둘이 함께 켜지거나 꺼진 때가 있었습니다.") : null;
      },
    });
  const shows = devices.find((d) => d.kind === "lcd-i2c" || d.kind === "tm1637");
  if (shows)
    out.push({
      id: "clock",
      title: t("켜진 시간 보여 주기"),
      goal: shows.kind === "lcd-i2c" ? t("LCD의 둘째 줄에 켜진 뒤 지난 초가 1초마다 올라가게 하세요.") : t("숫자 표시기에 켜진 뒤 지난 초가 1초마다 올라가게 하세요."),
      hint: shows.kind === "lcd-i2c" ? t("＋ 조각의 LCD에 있는 ‘둘째 줄에 숫자’가 이 일을 합니다. 둘째 줄에 다른 것을 쓰고 있지 않은지 보세요.") : t("＋ 조각의 ‘초 세기’가 이 일을 합니다. 다른 숫자를 쓰는 줄은 끄세요."),
      ms: 6000,
      acts: rest,
      judge: (samples) => {
        const values = new Seen(samples).part(shows.part, 1500, 5900).flatMap((p) => {
          const text = p.lcd ? String.fromCharCode(...(p.lcd.rows[1] ?? []).map((c) => (c >= 32 && c < 127 ? c : 32))) : digitsText(p.digits);
          const n = /\d+/.exec(text);
          return n ? [Number(n[0])] : [];
        });
        if (!values.length) return t("숫자가 보이지 않았습니다.");
        const steps = values.filter((v, i) => i > 0 && v !== values[i - 1]).length;
        const gain = values[values.length - 1] - values[0];
        return gain >= 3 && gain <= 6 && steps <= 7 ? null : t("약 4.4초 동안 {a}에서 {b|으로/로} 바뀌었습니다. 1초에 1씩 올라가야 합니다.", { a: values[0], b: values[values.length - 1] });
      },
    });
  const level_ = ["calm", "b1", "invert", "blink", "reverse", "dim", "colour", "hold", "toggle", "clock", "turns", "faster", "mute"];
  // (In English a sentence may begin with "when it is dark".)
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return out
    .sort((a, b) => level_.indexOf(a.id) - level_.indexOf(b.id))
    .map((c) => ({
      ...c,
      goal: cap(c.goal),
      judge: (samples, text) => {
        const why = c.judge(samples, text);
        return why && cap(why);
      },
    }));
}
