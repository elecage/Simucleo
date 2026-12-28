// The configuration model of the CubeMX-like tool (M36): pins and their
// signals, GPIO parameters, the clock tree, the peripherals the simulator
// models and their parameters, NVIC. Plain data (JSON-able, stored in the
// project as a .ioc text); every function here is pure and unit tested.
import { computeClock, defaultClock, MAX_I2S, VCO_OUT, type ClockConfig, type ClockTree, busClock, timerClock } from "./clock.ts";
import { adcChannel, afNumber, extiIrq, irqsOf, isIoPin, MCU, peripheralOf, pinsFor, portPin, signalSupported } from "./mcu.ts";
import { DMA_REQUESTS, dmaRequestsOf } from "./dma.ts";
import { t } from "../i18n/index.ts";

export type Pull = "none" | "up" | "down";
export type Speed = "low" | "medium" | "high" | "very_high";
export type ExtiEdge = "rising" | "falling" | "both";

export interface PinConfig {
  /** `GPIO_Output`, `GPIO_Input`, `GPIO_Analog`, `GPXTI13`, `USART2_TX`, `TIM2_CH1`, `ADC1_IN0`, `SYS_JTMS-SWDIO`, … */
  signal: string;
  /** User label (`LD2`): `LD2_Pin`, `LD2_GPIO_Port` in main.h. */
  label?: string;
  pull?: Pull;
  speed?: Speed;
  /** Output: open drain instead of push-pull. */
  openDrain?: boolean;
  /** Output level after MX_GPIO_Init. */
  high?: boolean;
  /** EXTI trigger edge. */
  edge?: ExtiEdge;
}

export type WordLength = 8 | 9;
export type Parity = "none" | "even" | "odd";

export interface UartConfig {
  baud: number;
  wordLength: WordLength;
  parity: Parity;
  stopBits: 1 | 2;
  direction: "tx_rx" | "tx" | "rx";
}

export interface I2cConfig {
  /** 100 000 (standard) to 400 000 (fast). */
  speed: number;
  /** Fast mode duty cycle: Tlow/Thigh = 2 or 16/9. */
  duty: "2" | "16_9";
  ownAddress: number;
}

export interface SpiConfig {
  mode: "master" | "slave";
  /** Two data lines both ways, only one of them, or one line for both ways. */
  direction: "2lines" | "tx_only" | "rx_only" | "1line";
  dataSize: 8 | 16;
  /** 2, 4, … 256. */
  prescaler: number;
  cpol: 0 | 1;
  cpha: 0 | 1;
  firstBit: "msb" | "lsb";
  /** The NSS pin: a slave's select input, or held low by a master while it is enabled. Absent: software. */
  nss?: "input" | "output";
  /** CRC polynomial; absent: no CRC. */
  crc?: number;
}

export interface I2sConfig {
  mode: "master_tx" | "master_rx" | "slave_tx" | "slave_rx";
  /** The other direction too, on the ext_SD pin (the I2Sxext block). */
  fullDuplex?: boolean;
  standard: "philips" | "msb" | "lsb" | "pcm_short" | "pcm_long";
  /** Data bits, in a 16-bit frame half ("16b") or a 32-bit one. */
  format: "16b" | "16b_extended" | "24b" | "32b";
  /** Samples per second. The master clock output is on when the MCK signal has a pin. */
  freq: number;
  cpol: 0 | 1;
}

export interface SdioConfig {
  /** Data lines, set after the card has been identified on one line. */
  bus: 1 | 4;
  /** SDIO_CK = 48 MHz / (clockDiv + 2), 0–255. */
  clockDiv: number;
}

/** USB OTG FS. VBUS sensing (device) is on when the VBUS signal has a pin. */
export interface UsbConfig {
  mode: "device" | "host";
}

export type CounterMode = "up" | "down" | "center1" | "center2" | "center3";

/** What an output compare channel does at the match. */
export type OcMode = "timing" | "active" | "inactive" | "toggle";

export interface TimChannel {
  /** PWM generation, output compare or input capture. */
  mode: "pwm" | "oc" | "ic";
  /** Outputs: CCR. */
  pulse: number;
  /** PWM1 (high while CNT < CCR) or PWM2. */
  pwmMode: 1 | 2;
  polarity: "high" | "low";
  /** Output compare only. */
  ocMode?: OcMode;
  /** Input capture only. */
  capture?: TimCapture;
}

export interface TimCapture {
  edge: TriggerEdge;
  /** Capture the pin of the other channel of the pair (1–2, 3–4) instead of its own. */
  indirect?: boolean;
  divider: EtrDivider;
  filter?: number;
}

/** Encoder interface on CH1 and CH2: which inputs' edges count. */
export interface TimEncoder {
  count: "ti1" | "ti2" | "ti12";
  edge1: "rising" | "falling";
  edge2: "rising" | "falling";
  filter?: number;
}

/** What the slave controller does with its trigger (SMCR.SMS). */
export type SlaveMode = "external1" | "reset" | "gated" | "trigger";
/** Where the trigger comes from (SMCR.TS). */
export type TriggerSource = "itr0" | "itr1" | "itr2" | "itr3" | "ti1f_ed" | "ti1fp1" | "ti2fp2" | "etrf";
export type TriggerEdge = "rising" | "falling" | "both";
export type EtrDivider = 1 | 2 | 4 | 8;
/** What a timer sends on TRGO (CR2.MMS). */
export type Trgo = "reset" | "enable" | "update" | "oc1" | "oc1ref" | "oc2ref" | "oc3ref" | "oc4ref";

export interface TimSlave {
  mode: SlaveMode;
  trigger: TriggerSource;
  /** TI1, TI2 and ETR only ("both": TI1 and TI2). In gated mode falling means "while low". */
  edge: TriggerEdge;
  /** ETR only. */
  divider?: EtrDivider;
  /** Input filter (TI1, TI2 and ETR), 0–15; missing: 0. */
  filter?: number;
}

export interface TimConfig {
  prescaler: number;
  period: number;
  counterMode: CounterMode;
  autoReloadPreload: boolean;
  /** TIM1 only: repetition counter. */
  repetition?: number;
  /** The counter stops at the next update (OPM). */
  onePulse?: boolean;
  /** Slave mode controller; missing: off. */
  slave?: TimSlave;
  /** External clock mode 2 instead of the internal clock: ETR clocks the counter. */
  etrClock?: { edge: "rising" | "falling"; divider: EtrDivider; filter?: number };
  /** The counter follows a quadrature encoder on CH1 and CH2. */
  encoder?: TimEncoder;
  /** TIM1 only: dead time of the complementary outputs (BDTR.DTG, 0–255); missing: 0. */
  deadTime?: number;
  /** TRGO, for other timers to use as their ITRx; missing: reset. */
  trgo?: Trgo;
  /** Channel 1–4 (index 0–3). */
  channels: (TimChannel | null)[];
}

export interface AdcRank {
  channel: number;
  /** Cycles: 3, 15, 28, 56, 84, 112, 144, 480. */
  sampling: number;
}

/** What starts a conversion in hardware: the end of the HAL's macro (`T3_TRGO`, `T2_CC2`, `Ext_IT11`). */
export interface AdcTrigger {
  source: string;
  edge: TriggerEdge;
}

/** Channels inside the MCU: no pin. */
export const ADC_INTERNAL: Record<number, { name: string; macro: string }> = {
  16: { name: "TEMPSENSOR", macro: "ADC_CHANNEL_TEMPSENSOR" },
  17: { name: "VREFINT", macro: "ADC_CHANNEL_VREFINT" },
  18: { name: "VBAT", macro: "ADC_CHANNEL_VBAT" },
};

export interface AdcInjected {
  /** One to four conversions. */
  ranks: AdcRank[];
  /** Missing: started by software. */
  trigger?: AdcTrigger;
  /** Runs after every regular sequence (JAUTO). */
  auto?: boolean;
}

export interface AdcConfig {
  resolution: 12 | 10 | 8 | 6;
  scan: boolean;
  continuous: boolean;
  /** Regular conversions in rank order. */
  ranks: AdcRank[];
  eocEachConversion: boolean;
  /** Missing: started by software. */
  trigger?: AdcTrigger;
  injected?: AdcInjected;
}

export interface DmaConfig {
  /** `DMA2_Stream0`. */
  stream: string;
  circular: boolean;
  priority: "low" | "medium" | "high" | "very_high";
}

export interface RtcConfig {
  clock: "LSE" | "LSI";
  asyncPrediv: number;
  syncPrediv: number;
  /** Set at start-up: hours, minutes, seconds. */
  time: [number, number, number];
  /** Year (0–99), month, day. */
  date: [number, number, number];
  /** Alarm A every day, or every hour or minute where the field is null. */
  alarm?: { hours: number | null; minutes: number | null; seconds: number };
  /** Wake-up timer period in seconds, 1–65536. */
  wakeup?: number;
}

export interface IwdgConfig {
  /** 4, 8, … 256. */
  prescaler: number;
  reload: number;
}

export interface WwdgConfig {
  prescaler: 1 | 2 | 4 | 8;
  /** 0x40–0x7F. */
  window: number;
  counter: number;
}

export interface NvicEntry {
  enabled: boolean;
  preempt: number;
  sub: number;
}

export interface CubeConfig {
  mcu: typeof MCU.userName;
  projectName: string;
  /** The bundled STM32CubeF4 drivers (pack id, see packs.ts). */
  drivers: string;
  pins: Record<string, PinConfig>;
  clock: ClockConfig;
  sys: { debug: "serial_wire" | "none" };
  usart: Partial<Record<UsartName, UartConfig>>;
  i2c: Partial<Record<I2cName, I2cConfig>>;
  spi: Partial<Record<SpiName, SpiConfig>>;
  i2s?: Partial<Record<I2sName, I2sConfig>>;
  sdio?: SdioConfig;
  usb?: UsbConfig;
  tim: Partial<Record<TimName, TimConfig>>;
  adc: Partial<Record<"ADC1", AdcConfig>>;
  /** DMA request (`ADC1`, `USART2_RX`, see dma.ts) → its stream. */
  dma?: Record<string, DmaConfig>;
  rtc?: RtcConfig;
  iwdg?: IwdgConfig;
  wwdg?: WwdgConfig;
  /** The CRC-32 unit: nothing to set. */
  crc?: boolean;
  /** IRQ name without `_IRQn` → entry. Missing: disabled, priority 0. */
  nvic: Record<string, NvicEntry>;
  /** NVIC_PRIORITYGROUP_n: n bits of preemption priority, 4 − n of sub-priority. Missing: 4. */
  nvicGroup?: NvicGroup;
}

export type NvicGroup = 0 | 1 | 2 | 3 | 4;
export const nvicGroup = (c: CubeConfig): NvicGroup => c.nvicGroup ?? 4;
/** The largest preemption priority and sub-priority of a group. */
export const maxPreempt = (g: NvicGroup) => (1 << g) - 1;
export const maxSub = (g: NvicGroup) => (1 << (4 - g)) - 1;
/** SysTick's priority: the lowest one unless it is set. */
export const tickPriority = (c: CubeConfig) => c.nvic.SysTick?.preempt ?? maxPreempt(nvicGroup(c));

/** Change the priority group; priorities the new group has no bits for become its lowest. */
export function setNvicGroup(c: CubeConfig, g: NvicGroup): void {
  if (g === 4) delete c.nvicGroup;
  else c.nvicGroup = g;
  for (const n of Object.values(c.nvic)) {
    n.preempt = Math.min(n.preempt, maxPreempt(g));
    n.sub = Math.min(n.sub, maxSub(g));
  }
}

export const USARTS = ["USART1", "USART2", "USART6"] as const;
export const I2CS = ["I2C1", "I2C2", "I2C3"] as const;
export const SPIS = ["SPI1", "SPI2", "SPI3"] as const;
/** SPI2 and SPI3 as audio interfaces. */
export const I2SS = ["I2S2", "I2S3"] as const;
export const USB = "USB_OTG_FS";
export const TIMS = ["TIM1", "TIM2", "TIM3", "TIM4", "TIM5", "TIM9", "TIM10", "TIM11"] as const;
export type UsartName = (typeof USARTS)[number];
export type I2cName = (typeof I2CS)[number];
export type SpiName = (typeof SPIS)[number];
export type I2sName = (typeof I2SS)[number];
export type TimName = (typeof TIMS)[number];

/** Channels per timer (TIM9: 2, TIM10/11: 1). */
export const timChannels = (t: string) => (t === "TIM9" ? 2 : t === "TIM10" || t === "TIM11" ? 1 : 4);
/** 32-bit counters. */
export const tim32 = (t: string) => t === "TIM2" || t === "TIM5";

/** Timers with a slave controller, with TRGO, and with an ETR pin on this package. */
export const hasSlave = (t: string) => t !== "TIM10" && t !== "TIM11";
export const hasTrgo = (t: string) => /^TIM[1-5]$/.test(t);
export const hasEtr = (t: string) => /^TIM[123]$/.test(t);

const ITR: Record<string, (TimName | null)[]> = {
  TIM1: ["TIM5", "TIM2", "TIM3", "TIM4"],
  TIM2: ["TIM1", null, "TIM3", "TIM4"],
  TIM3: ["TIM1", "TIM2", "TIM5", "TIM4"],
  TIM4: ["TIM1", "TIM2", "TIM3", null],
  TIM5: ["TIM2", "TIM3", "TIM4", null],
  TIM9: ["TIM2", "TIM3", "TIM10", "TIM11"],
};
/** The timer behind `itr0`–`itr3` of a timer (RM0368 tables 50, 56, 61). TIM10 and TIM11 give TIM9 their OC1 output. */
export const itrSource = (t: string, trigger: TriggerSource): TimName | null => (/^itr/.test(trigger) ? (ITR[t]?.[Number(trigger[3])] ?? null) : null);

/** The pin signals a timer's trigger, external clock and encoder come from: `TIM3_CH2`, `TIM3_ETR`. */
export function timInputs(t: string, v: TimConfig): string[] {
  const out = new Set<string>();
  if (v.encoder) for (const n of [1, 2]) out.add(`${t}_CH${n}`);
  if (v.etrClock) out.add(`${t}_ETR`);
  const src = v.slave?.trigger;
  if (src === "ti1f_ed" || src === "ti1fp1") out.add(`${t}_CH1`);
  if (src === "ti2fp2") out.add(`${t}_CH2`);
  if (src === "etrf") out.add(`${t}_ETR`);
  return [...out];
}

/** The pin an input capture channel (0–3) reads: its own, or the pair's other one. */
export const captureSignal = (t: string, i: number, x: TimCapture) => `${t}_CH${(x.indirect ? i ^ 1 : i) + 1}`;
/** The pin signals a timer's input captures read. */
export const captureInputs = (t: string, v: TimConfig) => [...new Set(v.channels.flatMap((ch, i) => (ch?.mode === "ic" && ch.capture ? [captureSignal(t, i, ch.capture)] : [])))];
/** Whether channel `n` (1–4) drives its pin. */
export const isOutput = (v: TimConfig | undefined, n: number) => !!v?.channels[n - 1] && v.channels[n - 1]!.mode !== "ic";
export const hasEncoder = (t: string) => /^TIM[1-5]$/.test(t);

/** Whether the internal clock drives the counter. */
export const internalClock = (v: TimConfig) => !v.etrClock && !v.encoder && v.slave?.mode !== "external1";

export const defaultUart = (): UartConfig => ({ baud: 115200, wordLength: 8, parity: "none", stopBits: 1, direction: "tx_rx" });
export const defaultI2c = (): I2cConfig => ({ speed: 100000, duty: "2", ownAddress: 0 });
export const defaultSpi = (): SpiConfig => ({ mode: "master", direction: "2lines", dataSize: 8, prescaler: 16, cpol: 0, cpha: 0, firstBit: "msb" });
export const defaultI2s = (): I2sConfig => ({ mode: "master_tx", standard: "philips", format: "16b", freq: 48000, cpol: 0 });
export const defaultSdio = (): SdioConfig => ({ bus: 4, clockDiv: 0 });
export const defaultTim = (t: string): TimConfig => ({ prescaler: 0, period: tim32(t) ? 4294967295 : 65535, counterMode: "up", autoReloadPreload: false, ...(t === "TIM1" ? { repetition: 0 } : {}), channels: Array(timChannels(t)).fill(null) });
export const defaultAdc = (): AdcConfig => ({ resolution: 12, scan: false, continuous: false, ranks: [], eocEachConversion: true });
export const defaultChannel = (): TimChannel => ({ mode: "pwm", pulse: 0, pwmMode: 1, polarity: "high" });
export const defaultCapture = (): TimCapture => ({ edge: "rising", divider: 1 });
export const defaultEncoder = (): TimEncoder => ({ count: "ti12", edge1: "rising", edge2: "rising" });
/** RTC prescalers that make 1 Hz. */
export const rtcPrescalers = (clock: "LSE" | "LSI") => (clock === "LSE" ? { asyncPrediv: 127, syncPrediv: 255 } : { asyncPrediv: 127, syncPrediv: 249 });
export const defaultRtc = (clock: "LSE" | "LSI" = "LSE"): RtcConfig => ({ clock, ...rtcPrescalers(clock), time: [0, 0, 0], date: [25, 1, 1] });
export const defaultIwdg = (): IwdgConfig => ({ prescaler: 32, reload: 999 });
export const defaultWwdg = (): WwdgConfig => ({ prescaler: 8, window: 0x7f, counter: 0x7f });
/** Peripherals without pins of their own. */
export const SYSTEM_PERIPHERALS = ["CRC", "RTC", "IWDG", "WWDG"] as const;
export const LSI_HZ = 32000;
export const LSE_HZ = 32768;

/** An empty STM32F401RETx: only SWD and the clock defaults. */
export function emptyConfig(name = "simucleo"): CubeConfig {
  return {
    mcu: MCU.userName,
    projectName: name,
    drivers: "",
    pins: { PA13: { signal: "SYS_JTMS-SWDIO", label: "TMS" }, PA14: { signal: "SYS_JTCK-SWCLK", label: "TCK" } },
    clock: { ...defaultClock(), hse: "off" },
    sys: { debug: "serial_wire" },
    usart: {},
    i2c: {},
    spi: {},
    tim: {},
    adc: {},
    nvic: {},
  };
}

/** The NUCLEO-F401RE board defaults (as CubeMX's board selector): LD2, B1, USART2 on the VCP, HSE bypass on PH0/PH1, SWD (no SWO, no LSE). */
export function nucleoDefaults(name = "simucleo"): CubeConfig {
  const c = emptyConfig(name);
  c.pins = {
    PC13: { signal: "GPXTI13", label: "B1", edge: "falling", pull: "none" },
    PH0: { signal: "RCC_OSC_IN" },
    PH1: { signal: "RCC_OSC_OUT" },
    PA2: { signal: "USART2_TX", label: "USART_TX" },
    PA3: { signal: "USART2_RX", label: "USART_RX" },
    PA5: { signal: "GPIO_Output", label: "LD2", pull: "none", speed: "low", high: false },
    PA13: { signal: "SYS_JTMS-SWDIO", label: "TMS" },
    PA14: { signal: "SYS_JTCK-SWCLK", label: "TCK" },
  };
  c.usart.USART2 = defaultUart();
  c.clock.hse = "bypass";
  c.nvic.EXTI15_10 = { enabled: true, preempt: 0, sub: 0 };
  return c;
}

export const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// ------------------------------------------------------------------ editing

/** Switch a peripheral on with its defaults (its pins: enablePeripheralWithPins). */
function enablePeripheral(c: CubeConfig, p: string) {
  if ((USARTS as readonly string[]).includes(p)) c.usart[p as UsartName] ??= defaultUart();
  else if ((I2CS as readonly string[]).includes(p)) c.i2c[p as I2cName] ??= defaultI2c();
  else if ((SPIS as readonly string[]).includes(p)) c.spi[p as SpiName] ??= defaultSpi();
  else if ((I2SS as readonly string[]).includes(p)) {
    (c.i2s ??= {})[p as I2sName] ??= defaultI2s();
    if (c.clock.i2sN === undefined) Object.assign(c.clock, bestPllI2s(c));
  } else if (p === "SDIO") c.sdio ??= defaultSdio();
  else if (p === USB) {
    c.usb ??= { mode: "device" };
    // The HAL's USB drivers run from the interrupt: CubeMX forces it on too.
    c.nvic.OTG_FS ??= { enabled: true, preempt: 0, sub: 0 };
  } else if ((TIMS as readonly string[]).includes(p)) c.tim[p as TimName] ??= defaultTim(p);
  else if (p === "ADC1") c.adc.ADC1 ??= defaultAdc();
  else if (p === "RTC") c.rtc ??= defaultRtc();
  else if (p === "IWDG") c.iwdg ??= defaultIwdg();
  else if (p === "WWDG") c.wwdg ??= defaultWwdg();
  else if (p === "CRC") c.crc = true;
}

/**
 * Set a pin's signal as clicking it in CubeMX does: the peripheral it belongs
 * to is enabled with its defaults, a TIM channel gets PWM generation and an
 * ADC input a rank. `null` frees the pin. Returns a new config.
 */
export function assignPin(c0: CubeConfig, pin: string, signal: string | null, label?: string): CubeConfig {
  const c = clone(c0);
  const old = c.pins[pin];
  if (old) releaseSignal(c, pin, old.signal);
  if (!signal) {
    delete c.pins[pin];
    return c;
  }
  const pc: PinConfig = { signal };
  if (label !== undefined ? label : old?.label) pc.label = label !== undefined ? label : old!.label;
  if (signal === "GPIO_Output") Object.assign(pc, { pull: "none", speed: "low", high: false });
  else if (signal === "GPIO_Input") pc.pull = "none";
  else if (/^GPXTI/.test(signal)) Object.assign(pc, { pull: "none", edge: "rising" });
  if (!pc.label) delete pc.label;
  c.pins[pin] = pc;
  const p = peripheralOf(signal);
  if (p) {
    enablePeripheral(c, p);
    const ch = /^TIM\d+_CH([1-4])N?$/.exec(signal);
    if (ch) {
      const t = c.tim[p as TimName]!;
      const i = Number(ch[1]) - 1;
      const input = timInputs(p, t).includes(signal) || captureInputs(p, t).includes(signal);
      if (i < t.channels.length && !input) t.channels[i] ??= defaultChannel();
    }
    const adc = /^ADC1_IN(\d+)$/.exec(signal);
    if (adc) {
      const a = c.adc.ADC1!;
      if (!a.ranks.some((r) => r.channel === Number(adc[1]))) a.ranks.push({ channel: Number(adc[1]), sampling: 3 });
      if (a.ranks.length > 1) a.scan = true;
    }
  }
  return c;
}

/**
 * Set a timer's trigger or external clock: an input it needs gets a pin (the
 * one its channel has, else the first free one) and its channel's PWM goes.
 */
export function setTimSync(c0: CubeConfig, name: TimName, change: Partial<Pick<TimConfig, "slave" | "etrClock" | "encoder">>): CubeConfig {
  const c = clone(c0);
  const v = c.tim[name]!;
  const before = timInputs(name, v);
  Object.assign(v, change);
  if (!v.slave) delete v.slave;
  if (!v.etrClock) delete v.etrClock;
  if (!v.encoder) delete v.encoder;
  // The encoder interface is a slave mode of its own.
  else delete v.slave;
  if (v.encoder) v.channels[0] = v.channels[1] = null;
  return pinInputs(c, name, before);
}

/** Set what a timer channel (0–3) does; `null`: nothing. A captured pin is assigned, an output keeps or gets its own. */
export function setTimChannel(c0: CubeConfig, name: TimName, i: number, ch: TimChannel | null): CubeConfig {
  const c = clone(c0);
  const v = c.tim[name]!;
  const own = `${name}_CH${i + 1}`;
  const before = captureInputs(name, v);
  const output = !!ch && ch.mode !== "ic";
  if (isOutput(v, i + 1) && !output) before.push(own, `${own}N`);
  v.channels[i] = ch;
  return pinInputs(c, name, before, output && ch.ocMode !== "timing" ? [own] : []);
}

/** Free the pins of inputs no longer used and give the others one. */
function pinInputs(c0: CubeConfig, name: TimName, before: string[], more: string[] = []): CubeConfig {
  let c = c0;
  const v = c.tim[name]!;
  const triggers = timInputs(name, v);
  const inputs = [...new Set([...triggers, ...captureInputs(name, v), ...more])];
  for (const s of before) if (!inputs.includes(s)) for (const [pin, x] of Object.entries(c.pins)) if (x.signal === s) delete c.pins[pin];
  for (const s of inputs) {
    const ch = Number(/_CH([1-4])$/.exec(s)?.[1] ?? 0);
    if (ch && !more.includes(s) && isOutput(c.tim[name], ch)) c.tim[name]!.channels[ch - 1] = null;
    if (Object.values(c.pins).some((x) => x.signal === s)) continue;
    const pin = pinsFor(s).find((q) => !c.pins[q]);
    if (pin) c = assignPin(c, pin, s);
  }
  return c;
}

/** Undo what a signal set up when its pin is given another one. */
function releaseSignal(c: CubeConfig, pin: string, signal: string) {
  const p = peripheralOf(signal);
  if (!p) return;
  const others = Object.entries(c.pins).filter(([q, v]) => q !== pin && peripheralOf(v.signal) === p);
  const ch = /^(TIM\d+_CH([1-4]))N?$/.exec(signal);
  const tim = c.tim[p as TimName];
  if (ch && tim && !others.some(([, v]) => v.signal === ch[1] || v.signal === `${ch[1]}N`))
    // The channel, and any capture that reads this pin.
    tim.channels = tim.channels.map((x, i) => (x && (x.mode === "ic" && x.capture ? captureSignal(p, i, x.capture) === ch[1] : i === Number(ch[2]) - 1) ? null : x));
  const adc = /^ADC1_IN(\d+)$/.exec(signal);
  if (adc && c.adc.ADC1) {
    const a = c.adc.ADC1;
    a.ranks = a.ranks.filter((r) => r.channel !== Number(adc[1]));
    if (a.injected) a.injected.ranks = a.injected.ranks.filter((r) => r.channel !== Number(adc[1]));
    if (!a.injected?.ranks.length) delete a.injected;
    // Internal channels need no pin: the ADC stays on for them.
    if (a.ranks.length || a.injected) return;
  }
  // The last pin of a peripheral with no pins of its own left: off. Timers stay
  // (a timer without channels is a time base).
  if (!others.length && !/^TIM/.test(p)) disablePeripheral(c, p);
}

export function disablePeripheral(c: CubeConfig, p: string) {
  delete (c.usart as Record<string, unknown>)[p];
  delete (c.i2c as Record<string, unknown>)[p];
  delete (c.spi as Record<string, unknown>)[p];
  delete (c.tim as Record<string, unknown>)[p];
  if (c.i2s) {
    delete (c.i2s as Record<string, unknown>)[p];
    if (!Object.keys(c.i2s).length) {
      delete c.i2s;
      delete c.clock.i2sN;
      delete c.clock.i2sR;
    }
  }
  if (p === "SDIO") delete c.sdio;
  if (p === USB) delete c.usb;
  delete (c.adc as Record<string, unknown>)[p];
  if (p === "RTC") delete c.rtc;
  if (p === "IWDG") delete c.iwdg;
  if (p === "WWDG") delete c.wwdg;
  if (p === "CRC") delete c.crc;
  for (const r of dmaRequestsOf(p)) if (!dmaOwner(c, r)) dropDma(c, r);
  for (const irq of irqsOf(p)) if (!usedIrqs(c).includes(irq)) delete c.nvic[irq];
}

/** The enabled peripheral a DMA request serves (`SPI2_TX`: SPI2, or I2S2). */
export const dmaOwner = (c: CubeConfig, request: string) => peripherals(c).find((p) => dmaRequestsOf(p).includes(request));

/** How a request's stream moves data: CubeMX's DMA settings that depend on the peripheral. */
export function dmaShape(c: CubeConfig, request: string): { width: "BYTE" | "HALFWORD" | "WORD"; fifo: boolean } {
  const p = dmaOwner(c, request) ?? "";
  if (p === "SDIO") return { width: "WORD", fifo: true };
  const half = p === "ADC1" || /^I2S/.test(p) || c.spi[p as SpiName]?.dataSize === 16;
  return { width: half ? "HALFWORD" : "BYTE", fifo: false };
}

/** The requests a peripheral has a use for: an I2S sends or receives, and does the other on its ext block. */
export function dmaChoices(c: CubeConfig, p: string): string[] {
  const v = c.i2s?.[p as I2sName];
  if (!v) return dmaRequestsOf(p);
  const [own, other] = v.mode.endsWith("_tx") ? ["TX", "RX"] : ["RX", "TX"];
  return [`SPI${p[3]}_${own}`, ...(v.fullDuplex ? [`${p}_EXT_${other}`] : [])];
}

function dropDma(c: CubeConfig, request: string) {
  const old = c.dma?.[request];
  if (!old) return;
  delete c.dma![request];
  if (!usedIrqs(c).includes(old.stream)) delete c.nvic[old.stream];
  if (!Object.keys(c.dma!).length) delete c.dma;
}

/** Give a request a DMA stream (its interrupt on, as CubeMX forces it), change it, or take it away. */
export function setDma(c0: CubeConfig, request: string, change: Partial<DmaConfig> | null): CubeConfig {
  const c = clone(c0);
  const old = c.dma?.[request];
  dropDma(c, request);
  if (!change) return c;
  const taken = new Set(Object.values(c.dma ?? {}).map((d) => d.stream));
  const choices = DMA_REQUESTS[request].map(([s]) => s);
  const stream = change.stream ?? old?.stream ?? choices.find((s) => !taken.has(s)) ?? choices[0];
  // Sound is streamed; the SDIO ends its own transfers.
  const circular = /^I2S/.test(dmaOwner(c, request) ?? "") || (/^ADC1$|_RX$/.test(request) && !/^(I2C|SPI|SDIO)/.test(request));
  const next: DmaConfig = { circular, priority: "low", ...old, ...change, stream };
  // Kept in the table's order, so that setting the same things gives the same configuration.
  const all = { ...c.dma, [request]: next };
  c.dma = Object.fromEntries(Object.keys(DMA_REQUESTS).filter((r) => all[r]).map((r) => [r, all[r]]));
  c.nvic[stream] ??= { enabled: true, preempt: 0, sub: 0 };
  return c;
}

/** Enabled peripherals, in CubeMX's init order. */
export function peripherals(c: CubeConfig): string[] {
  return [
    ...USARTS.filter((u) => c.usart[u]),
    ...I2CS.filter((u) => c.i2c[u]),
    ...SPIS.filter((u) => c.spi[u]),
    ...I2SS.filter((u) => c.i2s?.[u]),
    ...(c.sdio ? ["SDIO"] : []),
    ...(c.usb ? [USB] : []),
    ...TIMS.filter((u) => c.tim[u]),
    ...(c.adc.ADC1 ? ["ADC1"] : []),
    ...(c.crc ? ["CRC"] : []),
    ...(c.rtc ? ["RTC"] : []),
    // Last: from here on the program has to refresh them.
    ...(c.iwdg ? ["IWDG"] : []),
    ...(c.wwdg ? ["WWDG"] : []),
  ];
}

/** The IRQs this configuration can enable (by its peripherals and EXTI pins). */
export function usedIrqs(c: CubeConfig): string[] {
  const out = new Set<string>();
  for (const [pin, v] of Object.entries(c.pins)) if (/^GPXTI/.test(v.signal)) out.add(extiIrq(portPin(pin).pin));
  for (const p of peripherals(c)) for (const i of irqsOf(p)) out.add(i);
  for (const d of Object.values(c.dma ?? {})) out.add(d.stream);
  return [...out];
}

// ------------------------------------------------------------------ labels

/** The C name of a label: `LD2 [Green Led]` → `LD2`, `my led` → `my_led`. */
export function labelMacro(label: string): string {
  const base = label.replace(/\s*\[.*$/, "").trim().replace(/[^A-Za-z0-9_]/g, "_");
  return /^[0-9]/.test(base) ? `_${base}` : base;
}

// ------------------------------------------------------------------ checks

export interface Issue {
  severity: "error" | "warning";
  /** What it is about: a pin, a peripheral, "RCC". */
  where: string;
  message: string;
}

/** The signals an SPI uses: one data line is a master's MOSI, a slave's MISO. */
export function spiSignals(v: SpiConfig): string[] {
  const out = v.mode === "master" ? "MOSI" : "MISO";
  const inp = v.mode === "master" ? "MISO" : "MOSI";
  const data = v.direction === "2lines" ? ["MISO", "MOSI"] : [v.direction === "rx_only" ? inp : out];
  return ["SCK", ...data, ...(v.nss ? ["NSS"] : [])];
}

/** Change an SPI and give it the pins it needs now, and only those. */
export function setSpi(c0: CubeConfig, name: SpiName, change: Partial<SpiConfig>): CubeConfig {
  let c = clone(c0);
  const v = (c.spi[name] = { ...(c.spi[name] ?? defaultSpi()), ...change });
  if (v.mode === "master" && v.nss === "input") v.nss = undefined;
  if (v.mode === "slave" && v.nss === "output") v.nss = "input";
  if (!v.nss) delete v.nss;
  if (v.crc === undefined) delete v.crc;
  const used = spiSignals(v).map((s) => `${name}_${s}`);
  for (const [pin, pv] of Object.entries(c.pins)) if (pv.signal.startsWith(`${name}_`) && !used.includes(pv.signal)) delete c.pins[pin];
  c = enablePeripheralWithPins(c, name);
  return c;
}

/** Whether a signal has a pin. */
export const hasSignal = (c: CubeConfig, signal: string) => Object.values(c.pins).some((v) => v.signal === signal);

/** The signals an I2S needs (the master clock output is up to the user). */
export const i2sSignals = (v: I2sConfig) => ["WS", "CK", "SD", ...(v.fullDuplex ? ["ext_SD"] : [])];

/** The signals an SDIO bus needs. */
export const sdioSignals = (v: SdioConfig) => ["CK", "CMD", ...(v.bus === 4 ? ["D0", "D1", "D2", "D3"] : ["D0"])];

/** Take the pins of `p` whose signals (without `p_`) are not in `used`. */
function dropPins(c: CubeConfig, p: string, used: string[]) {
  for (const [pin, v] of Object.entries(c.pins)) if (v.signal.startsWith(`${p}_`) && !used.includes(v.signal.slice(p.length + 1))) delete c.pins[pin];
}

/** Change an I2S and give it the pins and DMA requests it needs now, and only those. */
export function setI2s(c0: CubeConfig, name: I2sName, change: Partial<I2sConfig>): CubeConfig {
  const c = clone(c0);
  enablePeripheral(c, name);
  const v = (c.i2s![name] = { ...c.i2s![name]!, ...change });
  if (!v.fullDuplex) delete v.fullDuplex;
  dropPins(c, name, [...i2sSignals(v), ...(v.mode.startsWith("master") ? ["MCK"] : [])]);
  for (const r of dmaRequestsOf(name)) if (!dmaChoices(c, name).includes(r)) dropDma(c, r);
  return enablePeripheralWithPins(c, name);
}

export function setSdio(c0: CubeConfig, change: Partial<SdioConfig>): CubeConfig {
  const c = clone(c0);
  c.sdio = { ...(c.sdio ?? defaultSdio()), ...change };
  dropPins(c, "SDIO", sdioSignals(c.sdio));
  return enablePeripheralWithPins(c, "SDIO");
}

export function setUsb(c0: CubeConfig, change: Partial<UsbConfig>): CubeConfig {
  const c = clone(c0);
  c.usb = { ...(c.usb ?? { mode: "device" }), ...change };
  if (c.usb.mode === "host") dropPins(c, USB, ["DM", "DP"]);
  return enablePeripheralWithPins(c, USB);
}

/** Give an optional signal (`I2S3_MCK`, `USB_OTG_FS_VBUS`) its pin, or take it away. */
export function setSignal(c0: CubeConfig, signal: string, usual: string, on: boolean): CubeConfig {
  const c = clone(c0);
  if (on) return hasSignal(c, signal) ? c : assignPin(c, c.pins[usual] ? (pinsFor(signal).find((p) => !c.pins[p]) ?? usual) : usual, signal);
  for (const [pin, v] of Object.entries(c.pins)) if (v.signal === signal) delete c.pins[pin];
  return c;
}

/**
 * The sample rate an I2S master gets from an I2S clock, as HAL_I2S_Init sets
 * the prescaler (integer arithmetic included); `div` out of 2–255: the HAL
 * refuses it.
 */
export function i2sRate(v: I2sConfig, mclk: boolean, clock: number): { hz: number; div: number } {
  const bits = (v.format === "16b" ? 16 : 32) * (v.standard.startsWith("pcm") ? 1 : 2);
  const step = bits * (mclk ? (v.format === "16b" ? 8 : 4) : 1);
  const n = Math.floor((Math.floor((Math.floor(clock / step) * 10) / v.freq) + 5) / 10);
  return { hz: n > 0 ? clock / (step * n) : 0, div: Math.floor(n / 2) };
}

/** PLLI2S's N and R that bring every I2S master of a configuration closest to its sample rate. */
export function bestPllI2s(c: CubeConfig): { i2sN: number; i2sR: number } {
  const { vcoIn } = computeClock(c.clock);
  const masters = I2SS.flatMap((n) => (c.i2s?.[n]?.mode.startsWith("master") ? [[c.i2s[n]!, hasSignal(c, `${n}_MCK`)] as const] : []));
  let best = { i2sN: 192, i2sR: 2 };
  let least = Infinity;
  for (let n = 50; n <= 432; n++) {
    const vco = vcoIn * n;
    if (vco < VCO_OUT[0] || vco > VCO_OUT[1]) continue;
    for (let r = 2; r <= 7; r++) {
      if (vco / r > MAX_I2S) continue;
      let e = 0;
      for (const [v, mclk] of masters) {
        const x = i2sRate(v, mclk, vco / r);
        e = Math.max(e, x.div < 2 || x.div > 255 ? 1 : Math.abs(x.hz / v.freq - 1));
      }
      if (e < least - 1e-9) {
        least = e;
        best = { i2sN: n, i2sR: r };
      }
    }
  }
  return best;
}

/** SDIO_CK on the card's lines (Hz). */
export const sdioHz = (v: SdioConfig, tree: ClockTree) => tree.pllQ / (v.clockDiv + 2);

/** Signals a peripheral needs in a mode, for "pin missing" checks. */
export function requiredSignals(c: CubeConfig, p: string): string[] {
  if (c.usart[p as UsartName]) {
    const d = c.usart[p as UsartName]!.direction;
    return d === "tx" ? [`${p}_TX`] : d === "rx" ? [`${p}_RX`] : [`${p}_TX`, `${p}_RX`];
  }
  if (c.i2c[p as I2cName]) return [`${p}_SCL`, `${p}_SDA`];
  if (c.spi[p as SpiName]) return spiSignals(c.spi[p as SpiName]!).map((s) => `${p}_${s}`);
  if (c.i2s?.[p as I2sName]) return i2sSignals(c.i2s[p as I2sName]!).map((s) => `${p}_${s}`);
  if (p === "SDIO") return sdioSignals(c.sdio!).map((s) => `${p}_${s}`);
  if (p === USB) return [`${p}_DM`, `${p}_DP`];
  return [];
}

const SAMPLING = [3, 15, 28, 56, 84, 112, 144, 480];
const SPI_PRESCALERS = [2, 4, 8, 16, 32, 64, 128, 256];

/** Everything wrong with a configuration (CubeMX's red and yellow marks), in Korean. */
export function validate(c: CubeConfig, tree: ClockTree = computeClock(c.clock)): Issue[] {
  const out: Issue[] = [];
  const err = (where: string, message: string) => out.push({ severity: "error", where, message });
  const warn = (where: string, message: string) => out.push({ severity: "warning", where, message });

  // Pins: real I/O, a signal that pin has, each signal once.
  const bySignal = new Map<string, string[]>();
  const labels = new Map<string, string>();
  for (const [pin, v] of Object.entries(c.pins)) {
    if (!isIoPin(pin)) {
      err(pin, t("{pin}: STM32F401RETx(LQFP64)에 없는 핀입니다.", { pin }));
      continue;
    }
    const s = v.signal;
    const generic = /^GPIO_(Input|Output|Analog)$/.test(s);
    const exti = /^GPXTI(\d+)$/.exec(s);
    const adc = /^ADC1_IN(\d+)$/.exec(s);
    if (exti && Number(exti[1]) !== portPin(pin).pin) err(pin, t("{pin}: EXTI 줄 {line|은/는} {pin}에 없습니다(핀 번호와 같은 줄만 됨).", { pin, line: exti[1] }));
    else if (adc && adcChannel(pin) !== Number(adc[1])) err(pin, t("{pin}: {signal|은/는} 이 핀에 없습니다{why}.", { pin, signal: s, why: adcChannel(pin) === null ? t("(아날로그 입력이 없는 핀)") : t("(이 핀은 ADC1_IN{ch})", { ch: adcChannel(pin) ?? "" }) }));
    else if (!generic && !exti && !adc && afNumber(pin, s) === null && !isFixedSignal(pin, s)) err(pin, t("{pin}: {signal|은/는} 이 핀의 대체 기능(AF)에 없습니다.", { pin, signal: s }));
    else if (!signalSupported(s)) warn(pin, t("{pin}: {signal}의 코드는 아직 만들지 않습니다(설정만 저장).", { pin, signal: s }));
    if (!generic) bySignal.set(s, [...(bySignal.get(s) ?? []), pin]);
    if (v.label) {
      const m = labelMacro(v.label);
      if (!/^[A-Za-z_]\w*$/.test(m)) err(pin, t("{pin}: 라벨 '{label}'은(는) C 이름으로 쓸 수 없습니다.", { pin, label: v.label }));
      else if (labels.has(m)) err(pin, t("{pin}: 라벨 '{label}'을(를) {other}도 씁니다.", { pin, label: m, other: labels.get(m) ?? "" }));
      else labels.set(m, pin);
    }
  }
  for (const [s, pins] of bySignal) if (pins.length > 1) err(pins.join(", "), t("{signal|을/를} 두 핀({pins})에 두었습니다. 신호 하나는 한 핀에만.", { signal: s, pins: pins.join(", ") }));
  // EXTI lines are shared by all ports: PA0 and PB0 cannot both be EXTI0.
  const extiLines = new Map<number, string[]>();
  for (const [pin, v] of Object.entries(c.pins)) if (/^GPXTI/.test(v.signal)) extiLines.set(portPin(pin).pin, [...(extiLines.get(portPin(pin).pin) ?? []), pin]);
  for (const [line, pins] of extiLines) if (pins.length > 1) err(pins.join(", "), t("EXTI 줄 {line|을/를} {pins}가 함께 쓸 수 없습니다(모든 포트가 줄 하나를 같이 씀).", { line, pins: pins.join(", ") }));
  if (c.sys.debug === "serial_wire") {
    for (const [pin, s] of [["PA13", "SYS_JTMS-SWDIO"], ["PA14", "SYS_JTCK-SWCLK"]])
      if (c.pins[pin]?.signal !== s) warn(pin, t("{pin|을/를} 다른 용도로 쓰면 SWD 디버깅(ST-LINK)이 끊깁니다.", { pin }));
  }
  if (c.pins.PA2 && c.pins.PA2.signal !== "USART2_TX") warn("PA2", t("PA2는 ST-LINK 가상 COM(USART2_TX)에 이어져 있습니다. 콘솔이 나오지 않습니다."));
  if (c.pins.PA3 && c.pins.PA3.signal !== "USART2_RX") warn("PA3", t("PA3은 ST-LINK 가상 COM(USART2_RX)에 이어져 있습니다."));

  // Peripherals: their pins, parameters, clocks.
  for (const p of peripherals(c)) {
    for (const s of requiredSignals(c, p)) if (!bySignal.has(s)) err(p, t("{periph}: {signal} 핀이 정해지지 않았습니다.", { periph: p, signal: s }));
  }
  for (const u of USARTS) {
    const v = c.usart[u];
    if (!v) continue;
    if (!(v.baud >= 300 && v.baud <= 10_500_000)) err(u, t("{periph}: 보레이트 {baud|은/는} 쓸 수 없습니다.", { periph: u, baud: v.baud }));
    else {
      const f = busClock(tree, u);
      const div = f / (16 * v.baud);
      if (div < 1) err(u, t("{periph}: {baud} bps는 이 버스 클럭({mhz} MHz)으로 낼 수 없습니다.", { periph: u, baud: v.baud, mhz: (f / 1e6).toFixed(1) }));
      else {
        const real = f / (16 * (Math.round(div * 16) / 16));
        const e = Math.abs(real - v.baud) / v.baud;
        if (e > 0.02) warn(u, t("{periph}: 실제 보레이트 {baud} bps, 오차 {err}%.", { periph: u, baud: Math.round(real), err: (e * 100).toFixed(1) }));
      }
    }
    if (v.wordLength === 8 && v.parity !== "none") warn(u, t("{periph}: 8비트에 패리티를 켜면 데이터는 7비트입니다(CubeMX의 Word Length는 패리티를 포함).", { periph: u }));
  }
  for (const i of I2CS) {
    const v = c.i2c[i];
    if (!v) continue;
    if (!(v.speed > 0 && v.speed <= 400000)) err(i, t("{periph}: 속도 {hz} Hz: 1–400000이어야 합니다.", { periph: i, hz: v.speed }));
    if (tree.pclk1 < (v.speed > 100000 ? 4_000_000 : 2_000_000)) err(i, t("{periph}: APB1({mhz} MHz)이 너무 느립니다(표준 2 MHz, 빠른 4 MHz 이상).", { periph: i, mhz: (tree.pclk1 / 1e6).toFixed(1) }));
    if (v.ownAddress < 0 || v.ownAddress > 0x7f) err(i, t("{periph}: 자기 주소는 0–127이어야 합니다.", { periph: i }));
  }
  for (const s of SPIS) {
    const v = c.spi[s];
    if (!v) continue;
    if (!SPI_PRESCALERS.includes(v.prescaler)) err(s, t("{periph}: 분주 {div}: 2–256의 2의 거듭제곱이어야 합니다.", { periph: s, div: v.prescaler }));
    if (v.crc !== undefined && !(Number.isInteger(v.crc) && v.crc >= 1 && v.crc <= 0xffff && v.crc % 2 === 1)) err(s, t("{periph}: CRC 다항식은 1–65535의 홀수여야 합니다.", { periph: s }));
    if (v.mode === "master" && busClock(tree, s) / v.prescaler > 42_000_000) err(s, t("{periph}: SCK {mhz} MHz: 최대 42 MHz입니다.", { periph: s, mhz: (busClock(tree, s) / v.prescaler / 1e6).toFixed(1) }));
  }
  for (const i of I2SS) {
    const v = c.i2s?.[i];
    if (!v) continue;
    const spi = `SPI${i[3]}` as SpiName;
    if (c.spi[spi]) err(i, t("{periph}: {spi|과/와} 같은 회로라 함께 쓸 수 없습니다. 하나를 끄세요.", { periph: i, spi }));
    const mclk = hasSignal(c, `${i}_MCK`);
    if (!v.mode.startsWith("master")) {
      if (mclk) warn(i, t("{periph}: 슬레이브는 마스터 클럭(MCK)을 출력하지 않습니다.", { periph: i }));
      continue;
    }
    if (!(v.freq >= 8000 && v.freq <= 192000)) err(i, t("{periph}: 샘플링 주파수 {hz} Hz: 8000–192000이어야 합니다.", { periph: i, hz: v.freq }));
    else if (tree.i2s > 0) {
      const { hz, div } = i2sRate(v, mclk, tree.i2s);
      if (div < 2 || div > 255) err(i, t("{periph}: I2S 클럭 {mhz} MHz로는 {hz} Hz를 만들 수 없습니다. 'PLLI2S 자동 계산'을 누르거나 N·R을 변경하세요.", { periph: i, mhz: (tree.i2s / 1e6).toFixed(3), hz: v.freq }));
      else if (Math.abs(hz / v.freq - 1) > 0.005) warn(i, t("{periph}: 실제 샘플링 주파수는 {hz} Hz입니다(오차 {err}%). 'PLLI2S 자동 계산'을 누르거나 N·R을 변경하세요.", { periph: i, hz: hz.toFixed(0), err: (Math.abs(hz / v.freq - 1) * 100).toFixed(2) }));
    }
  }
  if (c.sdio || c.usb) {
    const who = [...(c.sdio ? ["SDIO"] : []), ...(c.usb ? [USB] : [])];
    if (!c.clock.pllOn) err("RCC", t("{periph}: 48 MHz 클럭이 PLL의 Q 출력에서 나옵니다. PLL을 켜세요.", { periph: who.join("·") }));
    // The clock tree says it when its own check is on.
    else if (c.usb && !c.clock.usb48 && Math.abs(tree.pllQ / 48e6 - 1) > 0.0025) err(USB, t("{periph}: PLLQ 출력이 {mhz} MHz입니다. USB에는 48 MHz가 필요합니다(예: VCO 336 MHz ÷ 7).", { periph: USB, mhz: (tree.pllQ / 1e6).toFixed(3) }));
    else if (c.sdio && tree.pllQ > 48.12e6) err("SDIO", t("{periph}: PLLQ 출력이 {mhz} MHz입니다. 48 MHz 이하여야 합니다.", { periph: "SDIO", mhz: (tree.pllQ / 1e6).toFixed(3) }));
  }
  if (c.sdio) {
    if (!(Number.isInteger(c.sdio.clockDiv) && c.sdio.clockDiv >= 0 && c.sdio.clockDiv <= 255)) err("SDIO", t("SDIO: 클럭 분주 {div}: 0–255여야 합니다.", { div: c.sdio.clockDiv }));
  }
  if (c.usb && !c.nvic.OTG_FS?.enabled) warn(USB, t("{periph}: HAL의 USB 드라이버는 인터럽트로 동작합니다. {irq}_IRQn을 켜세요.", { periph: USB, irq: "OTG_FS" }));
  for (const tm of TIMS) {
    const v = c.tim[tm];
    if (!v) continue;
    const max = tim32(tm) ? 4294967295 : 65535;
    if (!(Number.isInteger(v.prescaler) && v.prescaler >= 0 && v.prescaler <= 65535)) err(tm, t("{periph}: 분주(Prescaler) {div}: 0–65535여야 합니다.", { periph: tm, div: v.prescaler }));
    if (!(Number.isInteger(v.period) && v.period >= 0 && v.period <= max)) err(tm, t("{periph}: 주기(Period) {period}: 0–{max}이어야 합니다.", { periph: tm, period: v.period, max }));
    if ((tm === "TIM9" || tm === "TIM10" || tm === "TIM11") && v.counterMode !== "up") err(tm, t("{periph}: 이 타이머는 위로 세기만 됩니다.", { periph: tm }));
    for (const f of [v.slave?.filter, v.etrClock?.filter, v.encoder?.filter, ...v.channels.map((x) => x?.capture?.filter)])
      if (f !== undefined && !(Number.isInteger(f) && f >= 0 && f <= 15)) err(tm, t("{periph}: 입력 필터 {n}: 0–15여야 합니다.", { periph: tm, n: f }));
    if (v.encoder && !hasEncoder(tm)) err(tm, t("{periph}: 엔코더 인터페이스가 없는 타이머입니다(TIM1–TIM5만).", { periph: tm }));
    if (v.encoder && v.etrClock) err(tm, t("{periph}: 엔코더 모드에서는 외부 클럭을 쓸 수 없습니다.", { periph: tm }));
    if (v.deadTime !== undefined && !(Number.isInteger(v.deadTime) && v.deadTime >= 0 && v.deadTime <= 255)) err(tm, t("{periph}: 데드타임(DTG) {n}: 0–255여야 합니다.", { periph: tm, n: v.deadTime }));
    if (v.etrClock && v.slave?.mode === "external1") err(tm, t("{periph}: 외부 클럭 모드 1과 2(ETR)를 함께 쓸 수 없습니다.", { periph: tm }));
    if (v.slave?.mode === "gated" && v.slave.trigger === "ti1f_ed") err(tm, t("{periph}: 게이트 모드에는 TI1F_ED를 쓸 수 없습니다(레벨이 없는 신호).", { periph: tm }));
    if ((v.etrClock || v.slave?.trigger === "etrf") && !hasEtr(tm)) err(tm, t("{periph}: 이 패키지에는 ETR 핀이 없습니다(TIM1·TIM2·TIM3만).", { periph: tm }));
    else
      for (const s of timInputs(tm, v)) {
        if (!bySignal.has(s)) err(tm, t("{periph}: 트리거·클럭 입력 {signal}의 핀이 정해지지 않았습니다.", { periph: tm, signal: s }));
        const n = Number(/_CH([12])$/.exec(s)?.[1] ?? 0);
        if (n && isOutput(v, n)) err(tm, t("{periph} CH{ch}: 트리거 입력으로 쓰는 채널은 PWM을 낼 수 없습니다.", { periph: tm, ch: n }));
      }
    if (v.slave && /^itr/.test(v.slave.trigger)) {
      const src = itrSource(tm, v.slave.trigger);
      const m = src && c.tim[src];
      if (!src) err(tm, t("{periph}: {itr}에 이어진 타이머가 없습니다.", { periph: tm, itr: v.slave.trigger.toUpperCase() }));
      else if (!m) warn(tm, t("{periph}: 트리거를 보낼 {src}이(가) 꺼져 있습니다.", { periph: tm, src }));
      else if (hasTrgo(src) ? (m.trgo ?? "reset") === "reset" && v.slave.mode !== "reset" : !m.channels[0])
        warn(tm, hasTrgo(src) ? t("{periph}: {src}의 TRGO가 '리셋'이라 트리거가 오지 않습니다. '업데이트' 등으로 바꾸세요.", { periph: tm, src }) : t("{periph}: {src}의 CH1 출력이 트리거입니다. CH1 PWM을 켜세요.", { periph: tm, src }));
    }
    v.channels.forEach((ch, i) => {
      if (!ch) return;
      if (ch.mode === "ic") {
        const s = captureSignal(tm, i, ch.capture ?? defaultCapture());
        if (!bySignal.has(s)) err(tm, t("{periph} CH{ch}: 캡처할 입력 {signal}의 핀이 정해지지 않았습니다.", { periph: tm, ch: i + 1, signal: s }));
        if (isOutput(v, Number(s.at(-1)))) err(tm, t("{periph} CH{ch}: {signal|은/는} 출력으로 쓰고 있어 캡처할 수 없습니다.", { periph: tm, ch: i + 1, signal: s }));
        return;
      }
      if (ch.mode === "pwm" && ch.pulse > v.period + 1) warn(tm, t("{periph} CH{ch}: 펄스 {pulse}가 주기 {period}보다 커서 늘 켜져 있습니다.", { periph: tm, ch: i + 1, pulse: ch.pulse, period: v.period }));
      if (ch.mode === "oc" && ch.pulse > v.period) warn(tm, t("{periph} CH{ch}: 비교 값 {pulse}가 주기 {period}보다 커서 일치하지 않습니다.", { periph: tm, ch: i + 1, pulse: ch.pulse, period: v.period }));
      // Output compare in "timing" mode only raises the interrupt: no pin needed.
      if (ch.mode === "oc" && ch.ocMode === "timing") return;
      if (![`${tm}_CH${i + 1}`, `${tm}_CH${i + 1}N`].some((s) => bySignal.has(s)))
        err(tm, ch.mode === "pwm" ? t("{periph} CH{ch}: PWM 출력 핀이 정해지지 않았습니다.", { periph: tm, ch: i + 1 }) : t("{periph} CH{ch}: 출력 비교 핀이 정해지지 않았습니다.", { periph: tm, ch: i + 1 }));
    });
  }
  const adc = c.adc.ADC1;
  if (adc) {
    if (!adc.ranks.length && !adc.injected?.ranks.length) err("ADC1", t("ADC1: 변환할 채널이 없습니다. ADC1_INx 핀을 정하세요."));
    if (adc.ranks.length > 1 && !adc.scan) err("ADC1", t("ADC1: 채널이 둘 이상이면 스캔 모드를 켜야 합니다."));
    if (adc.ranks.length > 16) err("ADC1", t("ADC1: 일반 변환은 16개까지입니다."));
    if (adc.injected && adc.injected.ranks.length > 4) err("ADC1", t("ADC1: 주입 변환은 4개까지입니다."));
    if (adc.injected && adc.injected.ranks.length > 1 && !adc.scan) err("ADC1", t("ADC1: 주입 채널이 둘 이상이면 스캔 모드를 켜야 합니다."));
    if (adc.injected?.auto && adc.injected.trigger) err("ADC1", t("ADC1: 자동 주입(JAUTO)에는 외부 트리거를 함께 쓸 수 없습니다."));
    if (adc.trigger && adc.continuous) warn("ADC1", t("ADC1: 연속 변환을 켜면 첫 트리거 뒤로는 트리거를 기다리지 않습니다."));
    for (const tr of [adc.trigger, adc.injected?.trigger]) {
      const why = tr && triggerProblem(c, tr.source);
      if (why) warn("ADC1", why);
    }
    for (const r of [...adc.ranks, ...(adc.injected?.ranks ?? [])]) {
      if (!SAMPLING.includes(r.sampling)) err("ADC1", t("ADC1 IN{ch}: 샘플링 {cycles} 사이클은 고를 수 없습니다.", { ch: r.channel, cycles: r.sampling }));
      if (ADC_INTERNAL[r.channel]) {
        if (r.channel !== 18 && r.sampling / (tree.pclk2 / 4) < 9.9e-6) warn("ADC1", t("ADC1 {name}: 샘플링 시간이 {us} µs입니다. 10 µs 이상(예: 480 사이클)이어야 값이 맞습니다.", { name: ADC_INTERNAL[r.channel].name, us: ((r.sampling / (tree.pclk2 / 4)) * 1e6).toFixed(1) }));
        continue;
      }
      const pin = Object.entries(c.pins).find(([, v]) => v.signal === `ADC1_IN${r.channel}`);
      if (!pin) err("ADC1", t("ADC1: IN{ch|을/를} 변환하는데 그 핀이 ADC1_IN{ch}로 설정되지 않았습니다.", { ch: r.channel }));
    }
    const adcClk = tree.pclk2 / 4;
    if (adcClk > 36_000_000) err("ADC1", t("ADC1: ADC 클럭 {mhz} MHz(PCLK2 ÷ 4): 최대 36 MHz입니다.", { mhz: (adcClk / 1e6).toFixed(1) }));
  }
  const streams = new Map<string, string>();
  for (const [r, d] of Object.entries(c.dma ?? {})) {
    const p = dmaOwner(c, r) ?? "";
    if (!DMA_REQUESTS[r]?.some(([s]) => s === d.stream)) err("DMA", t("DMA: {req|은/는} {stream}에 이어져 있지 않습니다.", { req: r, stream: d.stream }));
    if (streams.has(d.stream)) err("DMA", t("DMA: {stream|을/를} {a|과/와} {b|이/가} 함께 쓸 수 없습니다. 하나를 다른 스트림으로 옮기세요.", { stream: d.stream, a: streams.get(d.stream)!, b: r }));
    streams.set(d.stream, r);
    if (!c.nvic[d.stream]?.enabled) warn("DMA", t("DMA {req}: {stream}_IRQn이 꺼져 있으면 HAL이 전송 완료를 알 수 없습니다.", { req: r, stream: d.stream }));
    // The HAL ends these transfers in the peripheral's own interrupt.
    const irq = /^I2C/.test(p) ? `${p}_EV` : /^USART\d_TX$/.test(r) || p === "SDIO" ? p : null;
    if (irq && !c.nvic[irq]?.enabled) warn("DMA", t("DMA {req}: HAL의 _DMA 함수는 {irq}_IRQn도 켜야 끝납니다.", { req: r, irq }));
  }
  if (c.rtc) {
    const r = c.rtc;
    const hz = (r.clock === "LSE" ? LSE_HZ : LSI_HZ) / ((r.asyncPrediv + 1) * (r.syncPrediv + 1));
    if (!(r.asyncPrediv >= 0 && r.asyncPrediv <= 127 && r.syncPrediv >= 0 && r.syncPrediv <= 32767)) err("RTC", t("RTC: 분주는 비동기 0–127, 동기 0–32767이어야 합니다."));
    else if (Math.abs(hz - 1) > 1e-6) warn("RTC", t("RTC: 초 클럭이 {hz} Hz입니다. 1 Hz가 아니면 시계가 맞지 않습니다.", { hz: hz.toFixed(3) }));
    if (r.clock === "LSE" && !(bySignal.has("RCC_OSC32_IN") && bySignal.has("RCC_OSC32_OUT"))) err("RTC", t("RTC: LSE를 쓰려면 PC14·PC15가 RCC_OSC32_IN·OUT이어야 합니다."));
    const [h, m, sec] = r.time;
    const [, mo, d] = r.date;
    if (!(h >= 0 && h < 24 && m >= 0 && m < 60 && sec >= 0 && sec < 60 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31)) err("RTC", t("RTC: 시작 시각이나 날짜가 잘못되었습니다."));
    if (r.wakeup !== undefined && !(Number.isInteger(r.wakeup) && r.wakeup >= 1 && r.wakeup <= 65536)) err("RTC", t("RTC: 깨우기 주기는 1–65536초여야 합니다."));
    if (r.wakeup && !c.nvic.RTC_WKUP?.enabled) warn("RTC", t("RTC: 깨우기 타이머를 쓰려면 {irq}_IRQn을 켜세요.", { irq: "RTC_WKUP" }));
    if (r.alarm && !c.nvic.RTC_Alarm?.enabled) warn("RTC", t("RTC: 알람을 쓰려면 {irq}_IRQn을 켜세요.", { irq: "RTC_Alarm" }));
  }
  if (c.iwdg && (![4, 8, 16, 32, 64, 128, 256].includes(c.iwdg.prescaler) || !(c.iwdg.reload >= 0 && c.iwdg.reload <= 4095))) err("IWDG", t("IWDG: 분주는 4–256의 2의 거듭제곱, 리로드는 0–4095여야 합니다."));
  if (c.wwdg) {
    const w = c.wwdg;
    if (!(w.counter >= 0x40 && w.counter <= 0x7f && w.window >= 0x40 && w.window <= 0x7f)) err("WWDG", t("WWDG: 카운터와 윈도는 64–127(0x40–0x7F)이어야 합니다."));
  }
  for (const [irq, n] of Object.entries(c.nvic)) {
    if (!n.enabled) continue;
    if (!usedIrqs(c).includes(irq)) warn(irq, t("NVIC {irq}_IRQn: 켜져 있지만 이 설정에서 쓰는 주변장치가 없습니다(코드를 만들지 않음).", { irq }));
    const g = nvicGroup(c);
    if (n.preempt < 0 || n.preempt > maxPreempt(g)) err(irq, t("NVIC {irq}_IRQn: 선점 우선순위 {prio}: 우선순위 그룹 {group}에서는 0–{max}이어야 합니다.", { irq, prio: n.preempt, group: g, max: maxPreempt(g) }));
    if (n.sub < 0 || n.sub > maxSub(g)) err(irq, t("NVIC {irq}_IRQn: 서브 우선순위 {prio}: 우선순위 그룹 {group}에서는 0–{max}이어야 합니다.", { irq, prio: n.sub, group: g, max: maxSub(g) }));
  }
  for (const i of tree.issues) out.push({ severity: i.severity, where: "RCC", message: i.message });
  if ((c.clock.hse !== "off") !== (c.pins.PH0?.signal === "RCC_OSC_IN")) {
    if (c.clock.hse !== "off") err("PH0", t("HSE를 켰는데 PH0이 RCC_OSC_IN이 아닙니다."));
    else warn("PH0", t("PH0이 RCC_OSC_IN인데 HSE가 꺼져 있습니다."));
  }
  void timerClock;
  return out;
}

/** Why a hardware trigger of the ADC would never come, or null. */
function triggerProblem(c: CubeConfig, source: string): string | null {
  const ext = /IT(1[15])$/i.exec(source);
  if (ext) return Object.values(c.pins).some((p) => p.signal === `GPXTI${ext[1]}`) ? null : t("ADC1: 트리거 EXTI {line}을 쓰는 핀이 없습니다.", { line: ext[1] });
  const m = /^T(\d+)_(TRGO|CC(\d))$/.exec(source);
  if (!m) return null;
  const src = `TIM${m[1]}` as TimName;
  const v = c.tim[src];
  if (!v) return t("{periph}: 트리거를 보낼 {src}이(가) 꺼져 있습니다.", { periph: "ADC1", src });
  if (m[2] === "TRGO") return (v.trgo ?? "reset") === "reset" ? t("{periph}: {src}의 TRGO가 '리셋'이라 트리거가 오지 않습니다. '업데이트' 등으로 바꾸세요.", { periph: "ADC1", src }) : null;
  return isOutput(v, Number(m[3])) ? null : t("ADC1: 트리거 {src}의 CH{ch}에 PWM이나 출력 비교를 켜야 합니다.", { src, ch: m[3] });
}

/** Hardware triggers the regular and the injected group can have (RM0368; TIM8 is not on this MCU). */
export const ADC_TRIGGERS = ["T1_CC1", "T1_CC2", "T1_CC3", "T2_CC2", "T2_CC3", "T2_CC4", "T2_TRGO", "T3_CC1", "T3_TRGO", "T4_CC4", "T5_CC1", "T5_CC2", "T5_CC3", "Ext_IT11"];
export const ADC_INJECTED_TRIGGERS = ["T1_CC4", "T1_TRGO", "T2_CC1", "T2_TRGO", "T3_CC2", "T3_CC4", "T4_CC1", "T4_CC2", "T4_CC3", "T4_TRGO", "T5_CC4", "T5_TRGO", "EXT_IT15"];

/** Time until each watchdog resets, in ms: IWDG; WWDG earliest refresh and latest. */
export const iwdgMs = (v: IwdgConfig) => ((v.reload + 1) * v.prescaler * 1000) / LSI_HZ;
export const wwdgMs = (v: WwdgConfig, pclk1: number) => {
  const tick = (4096 * v.prescaler * 1000) / pclk1;
  return { from: Math.max(0, v.counter - v.window) * tick, to: (v.counter - 0x3f) * tick };
};

export const isFixedSignal = (pin: string, s: string) =>
  (pin === "PA9" && s === "USB_OTG_FS_VBUS") || (pin === "PH0" && s === "RCC_OSC_IN") || (pin === "PH1" && s === "RCC_OSC_OUT") || (pin === "PC14" && s === "RCC_OSC32_IN") || (pin === "PC15" && s === "RCC_OSC32_OUT");

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.severity === "error");

/** The PWM frequency and duty of a timer channel (for the form). */
export function pwmInfo(c: CubeConfig, t: TimName, ch: number, tree = computeClock(c.clock)): { hz: number; duty: number } | null {
  const v = c.tim[t];
  const chan = v?.channels[ch];
  if (!v || chan?.mode !== "pwm" || !internalClock(v)) return null;
  const center = v.counterMode.startsWith("center");
  const hz = timerClock(tree, t) / (v.prescaler + 1) / ((v.period + 1) * (center ? 2 : 1));
  const duty = Math.min(1, chan.pulse / (v.period + 1));
  return { hz, duty: chan.pwmMode === 1 ? duty : 1 - duty };
}

// ------------------------------------------------------------------ whole peripherals

/** Where a peripheral's pins go when it is switched on from its form (the Nucleo's usual ones first). */
export const DEFAULT_PINS: Record<string, [string, string][]> = {
  USART1: [["USART1_TX", "PA9"], ["USART1_RX", "PA10"]],
  USART2: [["USART2_TX", "PA2"], ["USART2_RX", "PA3"]],
  USART6: [["USART6_TX", "PC6"], ["USART6_RX", "PC7"]],
  I2C1: [["I2C1_SCL", "PB8"], ["I2C1_SDA", "PB9"]],
  I2C2: [["I2C2_SCL", "PB10"], ["I2C2_SDA", "PB3"]],
  I2C3: [["I2C3_SCL", "PA8"], ["I2C3_SDA", "PC9"]],
  SPI1: [["SPI1_SCK", "PA5"], ["SPI1_MISO", "PA6"], ["SPI1_MOSI", "PA7"], ["SPI1_NSS", "PA4"]],
  SPI2: [["SPI2_SCK", "PB13"], ["SPI2_MISO", "PB14"], ["SPI2_MOSI", "PB15"], ["SPI2_NSS", "PB12"]],
  SPI3: [["SPI3_SCK", "PC10"], ["SPI3_MISO", "PC11"], ["SPI3_MOSI", "PC12"], ["SPI3_NSS", "PA15"]],
  I2S2: [["I2S2_WS", "PB12"], ["I2S2_CK", "PB13"], ["I2S2_SD", "PB15"], ["I2S2_ext_SD", "PB14"]],
  I2S3: [["I2S3_WS", "PA4"], ["I2S3_CK", "PB3"], ["I2S3_SD", "PB5"], ["I2S3_ext_SD", "PB4"]],
  SDIO: [["SDIO_CK", "PC12"], ["SDIO_CMD", "PD2"], ["SDIO_D0", "PC8"], ["SDIO_D1", "PC9"], ["SDIO_D2", "PC10"], ["SDIO_D3", "PC11"]],
  USB_OTG_FS: [["USB_OTG_FS_DM", "PA11"], ["USB_OTG_FS_DP", "PA12"]],
  RTC: [["RCC_OSC32_IN", "PC14"], ["RCC_OSC32_OUT", "PC15"]],
};

/**
 * Switch a peripheral on as its form's checkbox does: USART/I2C/SPI get their
 * pins (the usual one when free, else the first free pin with the signal); a
 * timer starts as a time base; ADC1 needs its input pins chosen afterwards.
 */
export function enablePeripheralWithPins(c0: CubeConfig, p: string): CubeConfig {
  let c = clone(c0);
  enablePeripheral(c, p);
  const needed = requiredSignals(c, p);
  for (const [signal, usual] of DEFAULT_PINS[p] ?? []) {
    // (A USART or an I2C gets both its pins, whatever its direction.)
    if (/^(SPI|I2S|SDIO)/.test(p) && !needed.includes(signal)) continue;
    if (Object.values(c.pins).some((v) => v.signal === signal)) continue;
    const free = (pin: string) => !c.pins[pin];
    const pin = free(usual) ? usual : (pinsFor(signal).find(free) ?? usual);
    c = assignPin(c, pin, signal, c.pins[pin]?.label);
  }
  return c;
}

/** Switch a peripheral off and free its pins. */
export function disablePeripheralWithPins(c0: CubeConfig, p: string): CubeConfig {
  const c = clone(c0);
  for (const [pin, v] of Object.entries(c.pins)) if (peripheralOf(v.signal) === p) delete c.pins[pin];
  disablePeripheral(c, p);
  if (p === "RTC") freeLse(c);
  return c;
}

function freeLse(c: CubeConfig) {
  for (const pin of ["PC14", "PC15"]) if (/^RCC_OSC32/.test(c.pins[pin]?.signal ?? "")) delete c.pins[pin];
}

/** Choose the RTC's clock: its prescalers for 1 Hz, and the crystal's pins. */
export function setRtcClock(c0: CubeConfig, clock: "LSE" | "LSI"): CubeConfig {
  const c = clone(c0);
  c.rtc = { ...c.rtc!, clock, ...rtcPrescalers(clock) };
  if (clock === "LSE") return enablePeripheralWithPins(c, "RTC");
  freeLse(c);
  return c;
}
