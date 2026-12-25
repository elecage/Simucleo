// Code for the parts of a circuit, to start from and to put in by a tap:
// what a phone keyboard is slow at. Written for kit.h
// (firmware/hal-common/Inc/kit.h); code without it gets the HAL's calls.
import { maskC } from "../code/cscan";
import { ROLE, type WiredPart, type WiredPins } from "../cube/wiring";
import { t } from "../i18n";
import { pinName } from "./lessons";

/** A part and the board pins it is on, as printed there (`{ SIG: "D9" }`). */
export interface Device {
  part: string;
  kind: string;
  name: string;
  pins: Record<string, string>;
  props: Record<string, string | number>;
}

export function devicesOf(wired: WiredPins): Device[] {
  const out = new Map<string, Device>();
  const add = (signal: string, w: WiredPart) => {
    if (w.kind === "resistor") return;
    const d = out.get(w.part) ?? { part: w.part, kind: w.kind, name: w.name, pins: {}, props: w.props ?? {} };
    d.pins[w.pin] ??= pinName(signal);
    out.set(w.part, d);
  };
  for (const [signal, parts] of Object.entries(wired)) for (const w of parts) add(signal, w);
  // (As they were added: led1, led2.)
  return [...out.values()].sort((a, b) => a.part.localeCompare(b.part, "en", { numeric: true }));
}

export interface Snippet {
  id: string;
  label: string;
  /** `|`: where the next one goes (inside the braces). */
  code: string;
  /** Lines it needs once, at the start of main and before it. */
  init?: string;
  global?: string;
}
export interface SnippetGroup {
  name: string;
  snippets: Snippet[];
}

/** What a kind of part is in a program. `p`: its pins; `n`: "" or its number among its kind. */
interface Use {
  /** The pins it cannot do without. */
  needs: string[];
  global?: (p: Record<string, string>, n: string) => string;
  init?: (p: Record<string, string>, d: Device) => string;
  /** An input: read into a variable. */
  read?: (p: Record<string, string>, n: string) => string;
  /** `#define`s its condition compares with. */
  limit?: () => string;
  /** True when it should switch the outputs on. */
  when?: (n: string) => string;
  /** Its value from 0 to 1. */
  level?: (n: string) => string;
  print?: (n: string) => [format: string, value: string];
  /** An output: switched by `on`, or by a level. */
  act?: (p: Record<string, string>, d: Device, level: boolean) => string;
  /** A display: the values as text. */
  show?: (values: [string, string][]) => string;
  snippets: (p: Record<string, string>, n: string, d: Device) => Omit<Snippet, "id" | "init" | "global">[];
}

const analogIf = (p: string) => ({ label: t("값이 크면"), code: `if (adc_read(${p}) > 2000)\n{\n  |\n}` });
const analogPrint = (p: string) => ({ label: t("값 보여 주기"), code: `printf("${p} = %d\\r\\n", adc_read(${p}));` });
/** A fan's relay can switch on either level. */
const level = (d: Device, on: 0 | 1) => (d.props.trigger === "low" ? 1 - on : on);
const digital = (init: string, name: string, active: 0 | 1, label: () => string): Use => ({
  needs: [],
  init: (p) => `${init}(${Object.values(p)[0]});`,
  read: (p, n) => `bool ${name}${n} = ${active ? "" : "!"}pin_read(${Object.values(p)[0]});`,
  when: (n) => name + n,
  print: (n) => [`${name}${n} %d`, name + n],
  snippets: (p) => [{ label: label(), code: `if (${active ? "" : "!"}pin_read(${Object.values(p)[0]}))\n{\n  |\n}` }],
});

const USES: Record<string, Use> = {
  "tact-switch": {
    needs: [],
    global: (p, n) => `static Button button${n} = {${Object.values(p)[0]}};`,
    read: (_, n) => `bool pressed${n} = button_down(&button${n});`,
    when: (n) => `pressed${n}`,
    print: (n) => [`button${n} %d`, `pressed${n}`],
    snippets: (_, n) => [
      { label: t("누를 때마다 한 번"), code: `if (button_pressed(&button${n}))\n{\n  |\n}` },
      { label: t("누르고 있는 동안"), code: `if (button_down(&button${n}))\n{\n  |\n}` },
    ],
  },
  "touch-ttp223": digital("pin_in", "touched", 1, () => t("손을 대면")),
  pir: digital("pin_in", "moving", 1, () => t("움직임이 있으면")),
  "ir-obstacle": digital("pin_in", "blocked", 0, () => t("앞에 물체가 있으면")),
  potentiometer: {
    needs: ["W"],
    read: (p, n) => `int knob${n} = adc_read(${p.W});  /* 0-4095 */`,
    limit: () => `#define KNOB_ON 2000`,
    when: (n) => `knob${n} > KNOB_ON`,
    level: (n) => `knob${n} / 4095.0f`,
    print: (n) => [`knob${n} %d`, `knob${n}`],
    snippets: (p) => [analogPrint(p.W), analogIf(p.W)],
  },
  ldr: {
    needs: [],
    read: (p, n) => `int dark${n} = adc_read(${Object.values(p)[0]});  /* ${t("어두울수록 크다")} */`,
    limit: () => `#define DARK 2000`,
    when: (n) => `dark${n} > DARK`,
    level: (n) => `dark${n} / 4095.0f`,
    print: (n) => [`dark${n} %d`, `dark${n}`],
    snippets: (p) => [analogPrint(Object.values(p)[0]), { label: t("어두우면"), code: `if (adc_read(${Object.values(p)[0]}) > 2000)\n{\n  |\n}` }],
  },
  "temp-sensor": {
    needs: ["OUT"],
    read: (p, n) => `float temp${n} = (adc_volts(${p.OUT}) - 0.5f) * 100;  /* °C, TMP36 */`,
    limit: () => `#define HOT 28`,
    when: (n) => `temp${n} > HOT`,
    print: (n) => [`temp${n} %.1f`, `temp${n}`],
    snippets: (p) => [
      { label: t("온도 보여 주기"), code: `printf("%.1f C\\r\\n", (adc_volts(${p.OUT}) - 0.5f) * 100);` },
      { label: t("더우면"), code: `if ((adc_volts(${p.OUT}) - 0.5f) * 100 > 28)\n{\n  |\n}` },
    ],
  },
  "soil-moisture": {
    needs: ["AO"],
    read: (p, n) => `int dry${n} = adc_read(${p.AO});  /* ${t("마를수록 크다")} */`,
    limit: () => `#define DRY 2800`,
    when: (n) => `dry${n} > DRY`,
    level: (n) => `dry${n} / 4095.0f`,
    print: (n) => [`dry${n} %d`, `dry${n}`],
    snippets: (p) => [analogPrint(p.AO), { label: t("흙이 마르면"), code: `if (adc_read(${p.AO}) > 2800)\n{\n  |\n}` }],
  },
  dht: {
    needs: ["DATA"],
    read: (p) => `static float air, humidity;\nstatic uint32_t dht_time;\nif (every(&dht_time, 2000))\n{\n  dht22_read(${p.DATA}, &air, &humidity);\n}`,
    limit: () => `#define HUMID 60`,
    when: () => `humidity > HUMID`,
    print: () => [`%.1f C %.0f%%`, `air, humidity`],
    snippets: (p) => [
      { label: t("2초마다 재서 보여 주기"), code: `static uint32_t {timer};\nif (every(&{timer}, 2000))\n{\n  float c, rh;\n  if (dht22_read(${p.DATA}, &c, &rh))\n  {\n    printf("%.1f C %.0f%%\\r\\n", c, rh);\n    |\n  }\n}` },
    ],
  },
  "hc-sr04": {
    needs: ["TRIG", "ECHO"],
    init: (p) => `sonar_init(${p.TRIG}, ${p.ECHO});`,
    read: () => `float cm = sonar_read();  /* ${t("못 재면 -1")} */`,
    limit: () => `#define NEAR_CM 20`,
    when: () => `(cm > 0 && cm < NEAR_CM)`,
    print: () => [`%.0f cm`, `cm`],
    snippets: () => [
      { label: t("거리 보여 주기"), code: `printf("%.0f cm\\r\\n", sonar_read());` },
      { label: t("가까우면"), code: `float {cm} = sonar_read();  /* ${t("못 재면 -1")} */\nif ({cm} > 0 && {cm} < 20)\n{\n  |\n}` },
    ],
  },
  joystick: {
    needs: ["VRx", "VRy"],
    read: (p) => `int joy_x = adc_read(${p.VRx}), joy_y = adc_read(${p.VRy});  /* 0-4095 */`,
    when: () => `joy_x > 3000`,
    level: () => `joy_x / 4095.0f`,
    print: () => [`x %d y %d`, `joy_x, joy_y`],
    snippets: (p) => [
      { label: t("값 보여 주기"), code: `printf("x %d y %d\\r\\n", adc_read(${p.VRx}), adc_read(${p.VRy}));` },
      { label: t("한쪽으로 밀면"), code: `if (adc_read(${p.VRx}) > 3000)\n{\n  |\n}` },
    ],
  },

  "led-5mm": {
    needs: ["A"],
    init: (p) => `pin_out(${p.A});`,
    act: (p) => `pin_write(${p.A}, on);`,
    snippets: (p) => [
      { label: t("켜 두기"), code: `pin_write(${p.A}, 1);` },
      { label: t("꺼 두기"), code: `pin_write(${p.A}, 0);` },
      { label: t("깜빡이기"), code: `pin_toggle(${p.A});\nwait_ms(500);` },
    ],
  },
  "buzzer-passive": {
    needs: ["+"],
    act: (p) => `tone(${p["+"]}, on ? 1000 : 0);  /* Hz */`,
    snippets: (p) => [
      { label: t("삑 (0.1초)"), code: `beep(${p["+"]}, 1000, 100);` },
      { label: t("도레미"), code: `beep(${p["+"]}, 523, 200);\nbeep(${p["+"]}, 587, 200);\nbeep(${p["+"]}, 659, 200);` },
      { label: t("소리 끄기"), code: `tone(${p["+"]}, 0);` },
    ],
  },
  servo: {
    needs: ["SIG"],
    init: (p) => `servo_init(${p.SIG});`,
    act: (p, _, lv) => `servo_write(${p.SIG}, ${lv ? "level * 180" : "on ? 180 : 0"});  /* ${t("각도")} */`,
    snippets: (p) => [
      { label: "0°", code: `servo_write(${p.SIG}, 0);` },
      { label: "90°", code: `servo_write(${p.SIG}, 90);` },
      { label: t("왔다 갔다"), code: `servo_write(${p.SIG}, 0);\nwait_ms(700);\nservo_write(${p.SIG}, 180);\nwait_ms(700);` },
    ],
  },
  "neopixel-ring": {
    needs: ["DIN"],
    init: (_, d) => `pixels_init(${d.props.count ?? 12});`,
    act: (_, __, lv) => `pixels_fill(${lv ? "hsv(level * 360, 1, 0.3f)" : "on ? 0x402000 : 0"});  /* 0xRRGGBB */\npixels_show();`,
    snippets: () => [
      { label: t("모두 빨강"), code: `pixels_fill(0x400000);\npixels_show();` },
      { label: t("무지개 색으로 바뀌기"), code: `pixels_fill(hsv(millis() / 10 % 360, 1, 0.3f));\npixels_show();` },
      { label: t("모두 끄기"), code: `pixels_fill(0);\npixels_show();` },
    ],
  },
  relay: {
    needs: ["IN"],
    init: (p, d) => `pin_out(${p.IN});${d.props.trigger === "low" ? `\npin_write(${p.IN}, 1);` : ""}`,
    act: (p, d) => `pin_write(${p.IN}, ${d.props.trigger === "low" ? "!on" : "on"});`,
    snippets: (p, _, d) => [
      { label: t("켜 두기"), code: `pin_write(${p.IN}, ${level(d, 1)});` },
      { label: t("꺼 두기"), code: `pin_write(${p.IN}, ${level(d, 0)});` },
    ],
  },

  "oled-ssd1306": {
    needs: ["SCL", "SDA"],
    init: () => `oled_init();`,
    show: (v) => ["oled_clear();", ...v.slice(0, 4).map(([f, x], i) => `oled_text(0, ${i * 16}, ${v.length > 1 ? 1 : 2}, "${f}", ${x});`), "oled_show();"].join("\n"),
    snippets: () => [{ label: t("글자 쓰기"), code: `oled_clear();\noled_text(0, 0, 2, "Hello");\noled_show();` }],
  },
  "lcd-i2c": {
    needs: ["SCL", "SDA"],
    init: () => `lcd_init();`,
    show: (v) => v.slice(0, 2).map(([f, x], i) => `lcd_print(${i}, "${f}", ${x});`).join("\n"),
    snippets: () => [
      { label: t("첫 줄에 쓰기"), code: `lcd_print(0, "Hello");` },
      { label: t("둘째 줄에 숫자"), code: `lcd_print(1, "%lu s", (unsigned long)(millis() / 1000));` },
    ],
  },
  tm1637: {
    needs: ["CLK", "DIO"],
    init: (p) => `tm1637_init(${p.CLK}, ${p.DIO});`,
    show: (v) => `tm1637_number(${v[0][1].split(",")[0]});`,
    snippets: () => [
      { label: t("숫자 보여 주기"), code: `tm1637_number(1234);` },
      { label: t("초 세기"), code: `tm1637_number(millis() / 1000);` },
    ],
  },
};
const usable = (d: Device) => {
  const u = USES[d.kind];
  // (Only the pins with an Arduino name are in kit.h.)
  return u && Object.values(d.pins).some((p) => /^[AD]\d+$/.test(p)) && u.needs.every((n) => /^[AD]\d+$/.test(d.pins[n] ?? "")) ? u : undefined;
};
/** "" for the first of its kind, then 2, 3, … */
const numbered = (all: Device[]) => {
  const seen = new Map<string, number>();
  return all.flatMap((d) => {
    const use = usable(d);
    if (!use) return [];
    const n = (seen.get(d.kind) ?? 0) + 1;
    seen.set(d.kind, n);
    return [{ d, use, n: n > 1 ? String(n) : "" }];
  });
};

const indent = (code: string, by: string) => code.split("\n").map((l) => (l ? by + l : l)).join("\n");

/** Whether there is code to start with for any of these. */
export const canStart = (devices: Device[]) => devices.some(usable);

/** A whole main.c for these parts: read the inputs, decide, set the outputs. */
export function starterCode(devices: Device[], title: string): string {
  const all = numbered(devices);
  const inputs = all.filter((x) => x.use.read);
  const outputs = all.filter((x) => x.use.act);
  const shows = all.filter((x) => x.use.show);
  const by = inputs.find((x) => x.use.level);
  const level = by && outputs.some((x) => x.d.kind === "servo" || x.d.kind === "neopixel-ring");
  const values: [string, string][] = [...inputs.map((x) => x.use.print!(x.n)), ["on %d", "on"]];
  const lines = (list: (string | undefined)[], pad: string) => [...new Set(list.filter((x): x is string => !!x))].map((x) => `${indent(x, pad)}\n`).join("");
  const comment = (s: string) => s.replace(/\*\//g, "* /");
  const pins = all.map(({ d }) => ` *   ${[...new Set(Object.values(d.pins))].join("/").padEnd(8)}${comment(d.name)}\n`).join("");
  return `/*
 * ${comment(title)}
 *
${pins} */
#include "kit.h"

${lines(inputs.map((x) => x.use.limit?.()), "")}${lines(all.map((x) => x.use.global?.(x.d.pins, x.n)), "")}
int main(void)
{
  kit_init();
${lines(all.map((x) => x.use.init?.(x.d.pins, x.d)), "  ")}
  while (1)
  {
${inputs.length ? `    /* ${t("1. 읽기")} */\n${lines(inputs.map((x) => x.use.read!(x.d.pins, x.n)), "    ")}
    /* ${t("2. 정하기: 언제 켤지 바꿔 보세요 (또는 ||, 그리고 &&, 아닐 때 !)")} */\n    bool on = ${inputs.map((x) => x.use.when!(x.n)).join(" || ")};\n` : `    /* ${t("0.5초마다 켜졌다 꺼진다")} */\n    bool on = millis() / 500 % 2;\n`}${level ? `    float level = ${by.use.level!(by.n)};\n` : ""}
${outputs.length ? `    /* ${t("3. 움직이기")} */\n${lines(outputs.map((x) => x.use.act!(x.d.pins, x.d, !!level)), "    ")}\n` : ""}    /* ${t("0.3초마다 값을 보여 준다")} */
    static uint32_t shown;
    if (every(&shown, 300))
    {
      printf("${values.map((v) => v[0]).join(", ")}\\r\\n", ${values.map((v) => v[1]).join(", ")});
${lines(shows.map((x) => x.use.show!(values)), "      ")}    }
    wait_ms(10);
  }
}
`.replace(/\n{3,}/g, "\n\n");
}

/** What can be put into this code, for the circuit it runs on. */
export function snippetGroups(text: string, wired: WiredPins): SnippetGroup[] {
  const code = maskC(text, { preprocessor: false });
  const kit = /#\s*include\s+"kit\.h"/.test(text);
  const devices = devicesOf(wired);
  const block = (head: string) => `${head}\n{\n  |\n}`;
  const groups: SnippetGroup[] = [];
  if (kit) {
    for (const { d, use, n: number } of numbered(devices)) {
      // The button may be there already, under another name.
      let n = number;
      let global = use.global?.(d.pins, n);
      let rename = (s: string) => s;
      if (d.kind === "tact-switch") {
        const pin = Object.values(d.pins)[0];
        const known = new RegExp(String.raw`\bButton\s+(\w+)\s*=\s*\{\s*${pin}\b`).exec(code)?.[1];
        if (known) global = undefined;
        else for (let i = 2; new RegExp(String.raw`\bbutton${n}\b`).test(code); i++) n = String(i);
        global = known ? undefined : use.global!(d.pins, n);
        const own = `button${n}`;
        if (known) rename = (s) => s.replaceAll(`&${own})`, `&${known})`);
      }
      const snippets = use.snippets(d.pins, n, d).map((s, i) => ({ ...s, code: rename(s.code), id: `${d.part}.${i}`, init: use.init?.(d.pins, d), global }));
      // One or the other: a pin switched by a timer does not follow pin_write().
      if (d.kind === "led-5mm") {
        const pin = d.pins.A;
        if (new RegExp(String.raw`\bpwm_init\s*\(\s*${pin}\b`).test(code)) snippets.length = 0;
        if (!new RegExp(String.raw`\bpin_(write|toggle|out)\s*\(\s*${pin}\b`).test(code) && dims(pin, devices))
          snippets.push({ id: `${d.part}.dim`, label: t("반쯤 밝게 (PWM)"), code: `pwm_write(${pin}, 0.5f);  /* 0-1 */`, init: `pwm_init(${pin}, 1000);`, global: undefined });
      }
      if (snippets.length) groups.push({ name: `${d.name} · ${[...new Set(Object.values(d.pins))].join(", ")}`, snippets });
    }
    groups.push({
      name: t("보드의 버튼과 LED"),
      snippets: [
        { id: "ld2", label: t("LD2 켜고 끄기"), code: `pin_toggle(LED);` },
        { id: "b1", label: t("B1을 누르는 동안"), code: block(`if (!pin_read(BUTTON))`) },
      ],
    });
  } else {
    for (const [signal, parts] of Object.entries(wired)) {
      const m = /^P([A-H])(\d+)$/.exec(signal);
      const w = parts.find((p) => ROLE[p.kind] === "output" || ROLE[p.kind] === "input");
      if (!m || !w) continue;
      const [port, pin] = [`GPIO${m[1]}`, `GPIO_PIN_${m[2]}`];
      const output = ROLE[w.kind] === "output";
      // Set up already if the code names the pin; a project of the configuration tool does it there.
      const cube = text.includes("USER CODE BEGIN");
      const mode = output ? "GPIO_MODE_OUTPUT_PP" : "GPIO_MODE_INPUT";
      const init = cube || new RegExp(String.raw`\b${pin}\b`).test(code) ? undefined : `__HAL_RCC_${port}_CLK_ENABLE();\nHAL_GPIO_Init(${port}, &(GPIO_InitTypeDef){.Pin = ${pin}, .Mode = ${mode}, .Pull = ${output ? "GPIO_NOPULL" : "GPIO_PULLUP"}});`;
      const make = (id: string, label: string, c: string): Snippet => ({ id: `${signal}.${id}`, label, code: c, init });
      groups.push({
        name: `${w.name} · ${pinName(signal)}`,
        snippets: output
          ? [
              make("1", "HIGH", `HAL_GPIO_WritePin(${port}, ${pin}, GPIO_PIN_SET);`),
              make("0", "LOW", `HAL_GPIO_WritePin(${port}, ${pin}, GPIO_PIN_RESET);`),
              make("t", t("뒤집기"), `HAL_GPIO_TogglePin(${port}, ${pin});`),
            ]
          : [make("if", t("LOW이면"), block(`if (HAL_GPIO_ReadPin(${port}, ${pin}) == GPIO_PIN_RESET)`))],
      });
    }
    const board: Snippet[] = [];
    if (/\bLD2_Pin\b/.test(code)) board.push({ id: "ld2", label: t("LD2 켜고 끄기"), code: `HAL_GPIO_TogglePin(LD2_GPIO_Port, LD2_Pin);` });
    if (/\bB1_Pin\b/.test(code)) board.push({ id: "b1", label: t("B1을 누르는 동안"), code: block(`if (HAL_GPIO_ReadPin(B1_GPIO_Port, B1_Pin) == GPIO_PIN_RESET)`) });
    if (board.length) groups.push({ name: t("보드의 버튼과 LED"), snippets: board });
  }
  groups.push({
    name: t("시간"),
    snippets: [
      { id: "wait", label: t("0.5초 기다리기"), code: kit ? `wait_ms(500);` : `HAL_Delay(500);` },
      {
        id: "every",
        label: t("1초마다 한 번"),
        code: kit ? block(`static uint32_t {timer};\nif (every(&{timer}, 1000))`) : `static uint32_t {timer};\nif (HAL_GetTick() - {timer} >= 1000)\n{\n  {timer} = HAL_GetTick();\n  |\n}`,
      },
    ],
  });
  groups.push({
    name: t("판단과 반복"),
    snippets: [
      { id: "if", label: t("만약 (if)"), code: block(`if (1)  /* ${t("여기에 조건")} */`) },
      { id: "else", label: t("만약 / 아니면"), code: `if (1)  /* ${t("여기에 조건")} */\n{\n  |\n}\nelse\n{\n}` },
      { id: "for", label: t("5번 반복 (for)"), code: block(`for (int i = 0; i < 5; i++)`) },
      { id: "count", label: t("5번에 한 번"), code: `static int {count} = 0;\n{count}++;\nif ({count} >= 5)\n{\n  {count} = 0;\n  |\n}` },
    ],
  });
  // printf goes to the console where the project sends it there: kit.h, or an example that prints.
  if (kit || /\bprintf\s*\(/.test(code)) groups.push({ name: t("콘솔"), snippets: [{ id: "print", label: t("글자 보내기"), code: `printf("Hello\\r\\n");` }, { id: "time", label: t("시간 보내기"), code: `printf("%lu ms\\r\\n", (unsigned long)${kit ? "millis" : "HAL_GetTick"}());` }] });
  return groups;
}

/** Timers of the PWM pins (kit.h), and what parts set their frequency to something else. */
const TIMER: Record<string, number> = { D2: 1, D7: 1, D8: 1, D3: 2, D6: 2, A0: 2, A1: 2, D4: 3, D5: 3, D9: 3, D11: 3, D12: 3, A3: 3, D10: 4, D14: 4, D15: 4 };
export const dims = (pin: string, devices: Device[]) =>
  !!TIMER[pin] && !devices.some((d) => ["servo", "buzzer-passive", "neopixel-ring", "neopixel-strip"].includes(d.kind) && Object.values(d.pins).some((p) => TIMER[p] === TIMER[pin]));

export interface Insertion {
  /** Changes of the text as it is, in order. */
  changes: { from: number; to: number; insert: string }[];
  /** Offset, in the new text, of the line the next snippet goes to. */
  cursor: number;
}

interface Line {
  from: number;
  to: number;
  text: string;
  /** Without comments and strings. */
  code: string;
  /** Braces open at its start. */
  depth: number;
}
function linesOf(text: string): Line[] {
  const masked = maskC(text);
  const out: Line[] = [];
  let from = 0;
  let depth = 0;
  for (const line of text.split("\n")) {
    const code = masked.slice(from, from + line.length);
    out.push({ from, to: from + line.length, text: line, code, depth });
    for (const c of code) depth += c === "{" ? 1 : c === "}" ? -1 : 0;
    from += line.length + 1;
  }
  return out;
}

/** The main loop's closing brace (line index), or -1. */
function loopEnd(lines: Line[]): number {
  const head = lines.findIndex((l) => l.depth === 1 && /\b(while\s*\(\s*(1|true)\s*\)|for\s*\(\s*;\s*;\s*\))/.test(l.code));
  if (head < 0) return -1;
  const body = lines.findIndex((l, i) => i > head && l.depth > lines[head].depth);
  return body < 0 ? -1 : lines.findIndex((l, i) => i >= body && l.code.trim().startsWith("}") && l.depth === lines[head].depth + 1);
}

/** The line (1-based) a snippet goes under if `line` is chosen; null: that is no place for code, or none is chosen. */
export function insertUnder(text: string, line: number | null): number | null {
  if (line === null) return null;
  const lines = linesOf(text);
  let i = line - 1;
  if (!lines[i]) return null;
  // The head of a block: into the block.
  if (/^\s*(if|else|for|while|do|switch)\b[^;{]*$/.test(lines[i].code) && lines[i + 1]?.code.trim() === "{") i++;
  const inside = lines[i].depth > 0 || (/\{\s*$/.test(lines[i].code) && /\)\s*\{?\s*$|^\s*\{/.test(lines[i].code) && !/=/.test(lines[i].code));
  // (Not under the brace that ends a function.)
  return inside && !(lines[i].depth === 1 && lines[i].code.trim().startsWith("}")) ? i + 1 : null;
}

/** Put a snippet under a line of the code, or at the end of the main loop; null: there is no such place. */
export function insertSnippet(text: string, s: Snippet, line: number | null): Insertion | null {
  const lines = linesOf(text);
  const under = insertUnder(text, line);
  const end = under === null ? loopEnd(lines) : -1;
  if (under === null && end < 0) return null;

  // Names of its own.
  let code = s.code;
  for (const word of ["timer", "count", "cm"]) {
    if (!code.includes(`{${word}}`)) continue;
    let n = 1;
    while (new RegExp(String.raw`\b${word}${n}\b`).test(text)) n++;
    code = code.replaceAll(`{${word}}`, `${word}${n}`);
  }

  const changes: Insertion["changes"] = [];
  const has = (l: string) => {
    const bare = (x: string) => x.replace(/\/\*.*?\*\//g, "").replace(/\s+/g, "");
    return lines.some((x) => bare(x.text).includes(bare(l)));
  };
  const above = (i: number, block: string) => changes.push({ from: lines[i].from, to: lines[i].from, insert: `${block}\n` });
  const mainAt = lines.findIndex((l) => l.depth === 0 && /\bint\s+main\s*\(/.test(l.code));
  if (s.global && !has(s.global) && mainAt >= 0) above(mainAt, `${s.global}\n`);
  if (s.init && mainAt >= 0) {
    const missing = s.init.split("\n").filter((l) => !has(l));
    // After the start-up calls of main, before its loop.
    let at = lines.findIndex((l, i) => i > mainAt && l.code.includes("{")) + 1;
    for (let i = at; i < lines.length && lines[i].depth > 0 && !/\bwhile\b|\bfor\b/.test(lines[i].code); i++)
      if (lines[i].depth === 1 && /\b(kit_init|HAL_Init|SystemClock_Config|MX_\w+_Init)\s*\(\s*\)\s*;/.test(lines[i].code)) at = i + 1;
    if (missing.length) above(at, indent(missing.join("\n"), "  "));
  }

  const space = (l?: Line) => /^[ \t]*/.exec(l?.text ?? "")![0];
  let pad: string;
  let change: Insertion["changes"][number];
  if (under !== null) {
    const l = lines[under - 1];
    if (l.text.trim()) {
      pad = space(l) + (/\{\s*$/.test(l.code) ? "  " : "");
      change = { from: l.to, to: l.to, insert: "\n" };
    } else {
      // An empty line is filled.
      const before = lines.slice(0, under - 1).reverse().find((x) => x.text.trim());
      pad = space(before) + (before && /\{\s*$/.test(before.code) ? "  " : "");
      change = { from: l.from, to: l.to, insert: "" };
    }
  } else {
    pad = `${space(lines[end])}  `;
    change = { from: lines[end].from, to: lines[end].from, insert: "" };
  }
  const body = indent(code, pad);
  const mark = body.indexOf("|");
  const put = change.insert + body.replace("|", "") + (under === null ? "\n" : "");
  changes.push({ ...change, insert: put });
  changes.sort((a, b) => a.from - b.from);
  const shift = changes.filter((c) => c.from < change.from).reduce((n, c) => n + c.insert.length - (c.to - c.from), 0);
  const last = change.insert.length + (mark >= 0 ? mark : body.length);
  return { changes, cursor: change.from + shift + last };
}
