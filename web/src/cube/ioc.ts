// STM32CubeMX .ioc files (M36): a Java properties file of `key=value` lines
// (`Mcu.Pin0=PA5`, `PA5.Signal=GPIO_Output`, `RCC.PLLN=336`, `NVIC.USART2_IRQn=
// true\:0\:0\:…`). Read into the configuration model for the subset the
// tool supports, with Korean warnings for what it leaves out (never an
// error for an unknown key), and written back in CubeMX's form, sorted, so
// that CubeMX/CubeIDE opens it. Pure; round trips are unit tested.
import { computeClock, type ClockConfig } from "./clock.ts";
import {
  ADC_INJECTED_TRIGGERS,
  ADC_INTERNAL,
  ADC_TRIGGERS,
  captureInputs,
  captureSignal,
  defaultAdc,
  defaultCapture,
  defaultEncoder,
  defaultIwdg,
  defaultRtc,
  defaultWwdg,
  defaultChannel,
  defaultI2c,
  defaultI2s,
  defaultSdio,
  defaultSpi,
  defaultTim,
  defaultUart,
  dmaOwner,
  dmaShape,
  emptyConfig,
  hasSignal,
  I2CS,
  i2sRate,
  I2SS,
  type I2sConfig,
  type I2sName,
  peripherals,
  SPIS,
  type SpiConfig,
  TIMS,
  USARTS,
  USB,
  usedIrqs,
  type AdcRank,
  type AdcTrigger,
  type CubeConfig,
  type DmaConfig,
  type OcMode,
  type PinConfig,
  hasTrgo,
  isOutput,
  type TimChannel,
  internalClock,
  maxPreempt,
  nvicGroup,
  type NvicGroup,
  tickPriority,
  timInputs,
  type EtrDivider,
  type SlaveMode,
  type TriggerEdge,
  type TimConfig,
  type TimName,
  type Trgo,
  type TriggerSource,
} from "./config.ts";
import { i2sFreqMacro, initName } from "./codegen.ts";
import { DMA_REQUESTS } from "./dma.ts";
import { adcChannel, iocPinName, MCU, pinFromIoc, PACKAGE_PINS, peripheralOf, signalSupported } from "./mcu.ts";
import { DEFAULT_PACK, PACKS } from "./packs.ts";
import { t } from "../i18n/index.ts";

// ------------------------------------------------------------------ properties

function unescape(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_, c: string) => (c.length === 5 ? String.fromCharCode(parseInt(c.slice(1), 16)) : c === "n" ? "\n" : c === "t" ? "\t" : c));
}
const escapeKey = (s: string) => s.replace(/([ :=#!\\])/g, "\\$1");
const escapeValue = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/^ /, "\\ ").replace(/#/g, "\\#");

/** Parse properties text: keys and values unescaped, later keys win. */
export function parseProperties(text: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/^\s+/, "");
    if (!line || line.startsWith("#") || line.startsWith("!")) continue;
    // A line ending in an odd number of backslashes continues.
    while (/(^|[^\\])(\\\\)*\\$/.test(line) && i + 1 < lines.length) line = line.slice(0, -1) + lines[++i].replace(/^\s+/, "");
    let k = 0;
    while (k < line.length && line[k] !== "=" && line[k] !== ":") k += line[k] === "\\" ? 2 : 1;
    const key = unescape(line.slice(0, k).trimEnd());
    const value = unescape(line.slice(k + 1).replace(/^\s+/, ""));
    out.set(key, value);
  }
  return out;
}

export function writeProperties(m: Map<string, string>, comment = "MicroXplorer Configuration settings - do not modify"): string {
  const keys = [...m.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `#${comment}\n` + keys.map((k) => `${escapeKey(k)}=${escapeValue(m.get(k)!)}`).join("\n") + "\n";
}

// ------------------------------------------------------------------ read

export interface IocResult {
  config: CubeConfig;
  /** What was left out or changed, in Korean. */
  warnings: string[];
}

/** Keys the tool reads or rewrites itself (not reported as unsupported). */
const META = /^(File|KeepUserPlacement|Mcu|MxCube|MxDb|ProjectManager|board|boardIOC|isbadioc|SH|Dma|VP_SYS_VS_Systick|NVIC|RCC|PWR|SYS|GPIO|CAD|PinOutPanel)\b/;

const enumTail = (v: string | undefined, prefix: RegExp) => v?.replace(prefix, "");

/** CubeMX's RCC defaults for the F401 (what an .ioc leaves out). */
const RCC_DEFAULTS = { PLLM: 16, PLLN: 192, PLLP: 2, PLLQ: 4, PLLI2SN: 192, PLLI2SR: 2 };

export function parseIoc(text: string): IocResult {
  const p = parseProperties(text);
  const warnings: string[] = [];
  const get = (k: string) => p.get(k);
  const num = (k: string, d: number) => {
    const v = get(k);
    if (v === undefined) return d;
    const n = Number(v);
    return Number.isFinite(n) ? n : d;
  };
  const c = emptyConfig(get("ProjectManager.ProjectName") || "simucleo");
  c.pins = {};
  const user = get("Mcu.UserName") ?? get("ProjectManager.DeviceId");
  if (!user) warnings.push(t(".ioc에 MCU 이름(Mcu.UserName)이 없습니다. STM32F401RETx로 읽습니다."));
  else if (user !== MCU.userName) warnings.push(t("이 .ioc는 {mcu}용입니다. 이 도구는 {ours}(Nucleo-F401RE)만 지원해서 같은 이름의 핀만 옮깁니다.", { mcu: user, ours: MCU.userName }));

  const fw = get("ProjectManager.FirmwarePackage");
  const pack = PACKS.find((x) => fw && x.firmwarePackage === fw);
  c.drivers = pack?.id ?? DEFAULT_PACK.id;
  if (fw && !pack) warnings.push(t("펌웨어 패키지 '{fw}'은(는) 들어 있지 않아 {pack|을/를} 씁니다.", { fw, pack: DEFAULT_PACK.label }));

  // Shared signals (SH.S_TIM2_CH1_ETR.0=TIM2_CH1,PWM Generation1 CH1).
  const shared = new Map<string, string>();
  // Timer channel modes of the shared and the virtual pins: `TIM3` → `Input_Capture1_from_TI1`, …
  const timModes = new Map<string, string[]>();
  const modeOf = (tim: string) => timModes.get(tim) ?? timModes.set(tim, []).get(tim)!;
  for (const [k, v] of p) {
    const m = /^SH\.([^.]+)\.(\d+)$/.exec(k);
    if (!m) continue;
    const tim = /^(TIM\d+)_\w+,(.*)$/.exec(v);
    if (tim) modeOf(tim[1]).push(tim[2]);
    // A pin can feed a trigger and captures at once: the trigger decides here.
    if (m[2] === "0" || /TriggerSource|ClockSource/.test(v)) shared.set(m[1], v);
  }

  // Pins.
  const pinNames = [...p.entries()].filter(([k]) => /^Mcu\.Pin\d+$/.test(k)).map(([, v]) => v);
  const ipSeen = new Set<string>();
  // Slave modes and trigger sources, from the virtual and the shared pins.
  const syncs = new Map<string, { mode?: SlaveMode; trigger?: TriggerSource; etr2?: boolean; onePulse?: boolean }>();
  const syncOf = (tim: string) => syncs.get(tim) ?? syncs.set(tim, {}).get(tim)!;
  const rtcModes = new Set<string>();
  for (const name of pinNames) {
    if (/^VP_/.test(name)) {
      const sig = get(`${name}.Signal`) ?? "";
      const sync = /^(TIM\d+)_VS_(ControllerMode\w+|ClockSourceITR|OPM)$/.exec(sig);
      if (sync && (TIMS as readonly string[]).includes(sync[1])) {
        const y = syncOf(sync[1]);
        const mode = get(`${name}.Mode`) ?? "";
        if (sync[2] === "OPM") y.onePulse = true;
        else if (sync[2] === "ClockSourceITR") y.trigger = triggerOf(mode);
        else y.mode = SLAVE_MODES.find(([, vp]) => sync[2] === `ControllerMode${vp}`)?.[0];
        continue;
      }
      // Output compare without a pin, internal ADC channels, the RTC, the watchdogs, the CRC unit.
      const noOut = /^(TIM\d+)_VS_no_output(\d)$/.exec(sig);
      if (noOut) {
        modeOf(noOut[1]).push(`Output Compare${noOut[2]} No Output`);
        continue;
      }
      if (/^(ADC1_(TempSens|Vref|Vbat)_Input|(RTC|IWDG|WWDG|CRC)_VS_\w+)$/.test(sig)) {
        const rtc = /^RTC_VS_RTC_(\w+)$/.exec(sig)?.[1] ?? "";
        if (rtc && !/^(Activate|Calendar|WakeUp_intern|Alarm_A_Intern)$/.test(rtc)) warnings.push(t("가상 핀 {name}({signal})은(는) 지원하지 않아 건너뜁니다.", { name, signal: sig }));
        else if (rtc) rtcModes.add(rtc);
        continue;
      }
      const vt = /^(TIM\d+)_VS_ClockSourceINT$/.exec(sig);
      if (vt && (TIMS as readonly string[]).includes(vt[1])) c.tim[vt[1] as TimName] ??= defaultTim(vt[1]);
      else if (sig !== "SYS_VS_Systick") warnings.push(t("가상 핀 {name}({signal})은(는) 지원하지 않아 건너뜁니다.", { name, signal: sig || "?" }));
      continue;
    }
    const pin = pinFromIoc(name);
    if (!pin) {
      warnings.push(t("핀 '{name}'은(는) STM32F401RETx(LQFP64)에 없어 건너뜁니다.", { name }));
      continue;
    }
    let signal = get(`${name}.Signal`) ?? "";
    const label = get(`${name}.GPIO_Label`);
    if (!signal) continue;
    // S_TIM2_CH1_ETR / S_TIM3_CH1: a timer channel; its mode is in SH.
    const st = /^S_(TIM\d+)_(CH[1-4]|ETR)(?:_ETR)?$/.exec(signal);
    if (st) {
      const mode = shared.get(get(`${name}.Signal`)!) ?? "";
      signal = /^TIM\d+_ETR,/.test(mode) ? `${st[1]}_ETR` : `${st[1]}_${st[2]}`;
      const timName = st[1] as TimName;
      if (!(TIMS as readonly string[]).includes(timName)) {
        warnings.push(t("{pin}: {tim|은/는} 지원하지 않는 타이머입니다.", { pin, tim: st[1] }));
        continue;
      }
      const trigger = triggerOf(mode);
      if (/ClockSourceETR_Mode2/.test(mode)) syncOf(timName).etr2 = true;
      else if (trigger) syncOf(timName).trigger = trigger;
      else if (!/PWM Generation|Output Compare|Input_Capture|Encoder_Interface/.test(mode)) {
        warnings.push(t("{pin}: {signal}의 모드 '{mode}'은(는) 아직 지원하지 않습니다(PWM·출력 비교·입력 캡처·엔코더와 트리거·클럭 입력만). 그래서 이 핀 설정도 가져오지 않습니다.", { pin, signal, mode: mode.split(",")[1] ?? "?" }));
        continue;
      }
    }
    const adc = /^ADCx?(\d?)_IN(\d+)$/.exec(signal);
    if (adc) {
      if (adc[1] && adc[1] !== "1") {
        warnings.push(t("{pin}: {signal}: ADC1만 있습니다.", { pin, signal }));
        continue;
      }
      signal = `ADC1_IN${adc[2]}`;
    }
    if (/^(SYS_JTMS-SWDIO|SYS_JTCK-SWCLK)$/.test(signal) && get(`${name}.Mode`) && !/Serial_Wire|Trace/.test(get(`${name}.Mode`)!)) {
      warnings.push(t("{pin}: 디버그 모드 '{mode}'은(는) SWD로 읽습니다.", { pin, mode: String(get(`${name}.Mode`)) }));
    }
    const pc: PinConfig = { signal };
    if (label) pc.label = label;
    const pull = get(`${name}.GPIO_PuPd`);
    if (pull === "GPIO_PULLUP") pc.pull = "up";
    else if (pull === "GPIO_PULLDOWN") pc.pull = "down";
    else if (/^GPIO_(Input|Output)$|^GPXTI/.test(signal)) pc.pull = "none";
    const speed = enumTail(get(`${name}.GPIO_Speed`), /^GPIO_SPEED_FREQ_/)?.toLowerCase();
    if (speed && ["low", "medium", "high", "very_high"].includes(speed)) pc.speed = speed as PinConfig["speed"];
    else if (signal === "GPIO_Output") pc.speed = "low";
    if (signal === "GPIO_Output") {
      pc.high = get(`${name}.PinState`) === "GPIO_PIN_SET";
      if (get(`${name}.GPIO_ModeDefaultOutputPP`) === "GPIO_MODE_OUTPUT_OD") pc.openDrain = true;
    }
    if (/^GPXTI/.test(signal)) {
      const e = get(`${name}.GPIO_ModeDefaultEXTI`) ?? "GPIO_MODE_IT_RISING";
      pc.edge = /RISING_FALLING/.test(e) ? "both" : /FALLING/.test(e) ? "falling" : "rising";
      if (/_EVT_/.test(e)) warnings.push(t("{pin}: 이벤트 모드({mode})는 인터럽트로 읽습니다.", { pin, mode: e }));
    }
    // Pins whose peripheral the tool does not have.
    const peri = peripheralOf(signal) ?? /^([A-Z]+\d*)_/.exec(signal)?.[1];
    const known = /^(GPIO_|GPXTI|ADC1_IN|USART[126]_|I2C[123]_|SPI[123]_|I2S[23]_|SDIO_|USB_OTG_FS_|TIM(1|2|3|4|5|9|10|11)_CH|TIM[123]_ETR|TIM1_BKIN|SYS_|RCC_OSC)/.test(signal);
    if (!known) {
      warnings.push(t("{pin}: 신호 {signal|은/는} 지원하지 않아 건너뜁니다.", { pin, signal }));
      if (peri) ipSeen.add(peri);
      continue;
    }
    if (/^(USART|I2C|SPI)\d_/.test(signal) && !/_(TX|RX|SCL|SDA|SCK|MISO|MOSI|(?<=SPI\d_)NSS)$/.test(signal)) {
      warnings.push(t("{pin}: {signal}(흐름 제어·SMBA 등)은 아직 지원하지 않아 건너뜁니다.", { pin, signal }));
      continue;
    }
    if (/^(I2S|SDIO|USB)/.test(signal) && !signalSupported(signal)) {
      warnings.push(t("{pin}: 신호 {signal|은/는} 지원하지 않아 건너뜁니다.", { pin, signal }));
      continue;
    }
    c.pins[pin] = pc;
    if (pin === "PH0" && signal === "RCC_OSC_IN") {
      const mode = get(`${name}.Mode`) ?? "HSE-External-Clock-Source";
      c.clock.hse = /Oscillator/.test(mode) ? "crystal" : "bypass";
    }
  }
  if (!c.pins.PH0) c.clock.hse = "off";

  // Peripherals listed as IPs.
  const ips = [...p.entries()].filter(([k]) => /^Mcu\.IP\d+$/.test(k)).map(([, v]) => v);
  for (const ip of ips) {
    if ((USARTS as readonly string[]).includes(ip)) {
      const mode = get(`${ip}.VirtualMode`) ?? "VM_ASYNC";
      if (mode !== "VM_ASYNC") warnings.push(t("{periph}: {mode} 모드는 지원하지 않아 비동기(UART)로 읽습니다.", { periph: ip, mode }));
      const u = defaultUart();
      u.baud = num(`${ip}.BaudRate`, 115200);
      u.wordLength = /9B/.test(get(`${ip}.WordLength`) ?? "") ? 9 : 8;
      const par = get(`${ip}.Parity`) ?? "";
      u.parity = /EVEN/.test(par) ? "even" : /ODD/.test(par) ? "odd" : "none";
      u.stopBits = /STOPBITS_2/.test(get(`${ip}.StopBits`) ?? "") ? 2 : 1;
      const dir = get(`${ip}.Mode`) ?? "";
      u.direction = /MODE_TX$/.test(dir) ? "tx" : /MODE_RX$/.test(dir) ? "rx" : "tx_rx";
      c.usart[ip as (typeof USARTS)[number]] = u;
    } else if ((I2CS as readonly string[]).includes(ip)) {
      const i = defaultI2c();
      const fast = get(`${ip}.I2C_Mode`) === "I2C_Fast";
      i.speed = num(`${ip}.ClockSpeed`, fast ? 400000 : 100000);
      i.duty = /16_9/.test(get(`${ip}.DutyCycle`) ?? "") ? "16_9" : "2";
      i.ownAddress = num(`${ip}.OwnAddress1`, 0) >> 1;
      c.i2c[ip as (typeof I2CS)[number]] = i;
    } else if ((SPIS as readonly string[]).includes(ip)) {
      const s = defaultSpi();
      const vt = get(`${ip}.VirtualType`) ?? get(`${ip}.Mode`) ?? "VM_MASTER";
      s.mode = /SLAVE/.test(vt) ? "slave" : "master";
      const pinMode = [...p.entries()].find(([k, v]) => k.endsWith(".Signal") && v.startsWith(`${ip}_`) && !v.endsWith("_NSS"))?.[0].replace(/\.Signal$/, "");
      const lines = (pinMode && get(`${pinMode}.Mode`)) || "";
      if (/(Transmit|TX)_Only/.test(lines)) s.direction = "tx_only";
      else if (/(Receive|RX)_Only/.test(lines) || get(`${ip}.Direction`) === "SPI_DIRECTION_2LINES_RXONLY") s.direction = "rx_only";
      else if (/Half_Duplex/.test(lines) || get(`${ip}.Direction`) === "SPI_DIRECTION_1LINE") s.direction = "1line";
      if (Object.values(c.pins).some((v) => v.signal === `${ip}_NSS`)) s.nss = s.mode === "slave" ? "input" : "output";
      if (/ENABLE/.test(get(`${ip}.CRCCalculation`) ?? "")) s.crc = num(`${ip}.CRCPolynomial`, 10);
      s.dataSize = /16BIT/.test(get(`${ip}.DataSize`) ?? "") ? 16 : 8;
      s.prescaler = Number(/_(\d+)$/.exec(get(`${ip}.BaudRatePrescaler`) ?? "")?.[1] ?? 2);
      s.cpol = /HIGH/.test(get(`${ip}.CLKPolarity`) ?? "") ? 1 : 0;
      s.cpha = /2EDGE/.test(get(`${ip}.CLKPhase`) ?? "") ? 1 : 0;
      s.firstBit = /LSB/.test(get(`${ip}.FirstBit`) ?? "") ? "lsb" : "msb";
      c.spi[ip as (typeof SPIS)[number]] = s;
    } else if ((I2SS as readonly string[]).includes(ip)) {
      const s = defaultI2s();
      const mode = /^I2S_MODE_((MASTER|SLAVE)_(TX|RX))$/.exec(get(`${ip}.Mode`) ?? "")?.[1].toLowerCase();
      s.mode = (mode ?? (/SLAVE/.test(get(`${ip}.VirtualMode`) ?? "") ? "slave_tx" : "master_tx")) as I2sConfig["mode"];
      if (/ENABLE$/.test(get(`${ip}.FullDuplexMode`) ?? "") || hasSignal(c, `${ip}_ext_SD`)) s.fullDuplex = true;
      const standard = (enumTail(get(`${ip}.Standard`), /^I2S_STANDARD_/) ?? "PHILIPS").toLowerCase();
      s.standard = (["philips", "msb", "lsb", "pcm_short", "pcm_long"].includes(standard) ? standard : "philips") as I2sConfig["standard"];
      const format = (enumTail(get(`${ip}.DataFormat`), /^I2S_DATAFORMAT_/) ?? "16B").toLowerCase();
      s.format = (["16b", "16b_extended", "24b", "32b"].includes(format) ? format : "16b") as I2sConfig["format"];
      const f = get(`${ip}.AudioFreq`) ?? "I2S_AUDIOFREQ_8K";
      s.freq = [192000, 96000, 48000, 44100, 32000, 22050, 16000, 11025, 8000].find((x) => i2sFreqMacro(x) === f) ?? (Number(f) || num(`${ip}.AudioFreqCustom`, 8000));
      s.cpol = /HIGH/.test(get(`${ip}.CPOL`) ?? "") ? 1 : 0;
      (c.i2s ??= {})[ip as I2sName] = s;
    } else if (ip === "SDIO") {
      const modes = [...p].filter(([key, v]) => key.endsWith(".Mode") && /^(SD|mmc)_/i.test(v) && /^P[A-D]\d/.test(key)).map(([, v]) => v);
      c.sdio = { bus: hasSignal(c, "SDIO_D3") ? 4 : 1, clockDiv: num("SDIO.ClockDiv", 0) };
      if (modes.some((x) => /mmc/i.test(x))) warnings.push(t("SDIO: {mode} 모드는 지원하지 않아 SD 카드로 읽습니다.", { mode: modes.find((x) => /mmc/i.test(x))! }));
    } else if (ip === USB) {
      const mode = get(`${USB}.VirtualMode`) ?? "Device_Only";
      c.usb = { mode: /Host/.test(mode) ? "host" : "device" };
      if (!/^(Host|Device)_Only$/.test(mode)) warnings.push(t("{periph}: {mode} 모드는 지원하지 않아 {as|으로/로} 읽습니다.", { periph: USB, mode, as: c.usb.mode === "host" ? "Host_Only" : "Device_Only" }));
      // A host drives VBUS; there is nothing for it to sense.
      if (c.usb.mode === "host" && c.pins.PA9?.signal === `${USB}_VBUS`) {
        delete c.pins.PA9;
        warnings.push(t("{pin}: 신호 {signal|은/는} 지원하지 않아 건너뜁니다.", { pin: "PA9", signal: `${USB}_VBUS (Host_Only)` }));
      }
    } else if ((TIMS as readonly string[]).includes(ip)) {
      const tim = c.tim[ip as TimName] ?? defaultTim(ip);
      tim.prescaler = num(`${ip}.Prescaler`, 0);
      tim.period = num(`${ip}.Period`, tim.period);
      const cm = get(`${ip}.CounterMode`) ?? "";
      tim.counterMode = /CENTERALIGNED1/.test(cm) ? "center1" : /CENTERALIGNED2/.test(cm) ? "center2" : /CENTERALIGNED3/.test(cm) ? "center3" : /DOWN/.test(cm) ? "down" : "up";
      tim.autoReloadPreload = /ENABLE/.test(get(`${ip}.AutoReloadPreload`) ?? "");
      if (ip === "TIM1") tim.repetition = num(`${ip}.RepetitionCounter`, 0);
      if (ip === "TIM1" && num("TIM1.DeadTime", 0)) tim.deadTime = num("TIM1.DeadTime", 0);
      const y = syncs.get(ip);
      const filter = (key: string) => (num(`${ip}.${key}`, 0) ? { filter: num(`${ip}.${key}`, 0) } : {});
      const edge = (s: string) => (/BOTH/.test(s) ? "both" : /FALLING|_INVERTED/.test(s) ? "falling" : "rising");
      const divider = (s: string) => Number(/DIV(\d)$/.exec(s)?.[1] ?? 1) as EtrDivider;
      if (y?.onePulse) tim.onePulse = true;
      if (y?.etr2) tim.etrClock = { edge: edge(get(`${ip}.ClockPolarity`) ?? "") === "falling" ? "falling" : "rising", divider: divider(get(`${ip}.ClockPrescaler`) ?? ""), ...filter("ClockFilter") };
      if (y?.mode && y.trigger) {
        tim.slave = { mode: y.mode, trigger: y.trigger, edge: edge(get(`${ip}.TriggerPolarity`) ?? ""), ...filter("TriggerFilter") };
        if (y.trigger === "etrf") tim.slave.divider = divider(get(`${ip}.TriggerPrescaler`) ?? "");
      }
      const trgo = /^TIM_TRGO_(\w+)$/.exec(get(`${ip}.TIM_MasterOutputTrigger`) ?? "")?.[1].toLowerCase();
      if (trgo && trgo !== "reset" && hasTrgo(ip)) tim.trgo = trgo as Trgo;
      const modes = modeOf(ip);
      if (modes.includes("Encoder_Interface")) {
        const e = defaultEncoder();
        e.count = /TI12$/.test(get(`${ip}.EncoderMode`) ?? "") ? "ti12" : /TI2$/.test(get(`${ip}.EncoderMode`) ?? "") ? "ti2" : "ti1";
        if (/FALLING/.test(get(`${ip}.IC1Polarity`) ?? "")) e.edge1 = "falling";
        if (/FALLING/.test(get(`${ip}.IC2Polarity`) ?? "")) e.edge2 = "falling";
        tim.encoder = { ...e, ...filter("IC1Filter") };
      }
      for (const mode of modes) {
        const ic = /^Input_Capture(\d)_from_TI(\d)$/.exec(mode);
        if (ic) {
          const n = Number(ic[1]);
          const x = { ...defaultCapture(), edge: edge(get(`${ip}.ICPolarity_CH${n}`) ?? "") as TriggerEdge, divider: divider(get(`${ip}.ICPrescaler_CH${n}`) ?? ""), ...filter(`ICFilter_CH${n}`) };
          tim.channels[n - 1] = { ...defaultChannel(), mode: "ic", capture: ic[2] === ic[1] ? x : { ...x, indirect: true } };
        }
        const oc = /^Output Compare(\d) (No Output|CH\dN?(?: CH\dN)?)$/.exec(mode);
        if (oc) {
          const n = Number(oc[1]);
          const m = (/^TIM_OCMODE_(\w+)$/.exec(get(`${ip}.OCMode_${n}`) ?? "")?.[1] ?? "TIMING").toLowerCase();
          const ocMode = (["timing", "active", "inactive", "toggle"].includes(m) ? m : "timing") as OcMode;
          if (m !== ocMode) warnings.push(t("{periph} CH{ch}: 출력 비교 모드 {mode|은/는} 지원하지 않아 '인터럽트만'으로 읽습니다.", { periph: ip, ch: n, mode: m }));
          const pulse = [...p].find(([k]) => k.startsWith(`${ip}.Pulse-Output Compare${n}`))?.[1];
          tim.channels[n - 1] = { ...defaultChannel(), mode: "oc", ocMode, pulse: Number(pulse) || 0, polarity: /LOW/.test(get(`${ip}.OCPolarity_${n}`) ?? "") ? "low" : "high" };
        }
      }
      for (let ch = 1; ch <= tim.channels.length; ch++) {
        if (tim.channels[ch - 1] || !modes.some((x) => x.startsWith(`PWM Generation${ch} `))) continue;
        const pwmKey = modes.find((x) => x.startsWith(`PWM Generation${ch} `))!;
        const key = get(`${ip}.Pulse-${pwmKey}`) !== undefined || get(`${ip}.OCMode_PWM-${pwmKey}`) !== undefined ? pwmKey : `PWM Generation${ch} CH${ch}`;
        const pinned = Object.values(c.pins).some((v) => v.signal === `${ip}_CH${ch}` || v.signal === `${ip}_CH${ch}N`);
        if (!pinned || timInputs(ip, tim).includes(`${ip}_CH${ch}`)) continue;
        const x = defaultChannel();
        x.pulse = num(`${ip}.Pulse-${key}`, 0);
        x.pwmMode = /PWM2/.test(get(`${ip}.OCMode_PWM-${key}`) ?? "") ? 2 : 1;
        x.polarity = /LOW/.test(get(`${ip}.OCPolarity_${ch}`) ?? get(`${ip}.OCPolarity-${key}`) ?? "") ? "low" : "high";
        tim.channels[ch - 1] = x;
      }
      c.tim[ip as TimName] = tim;
    } else if (ip === "ADC1") {
      const a = defaultAdc();
      a.resolution = Number(/_(\d+)B$/.exec(get("ADC1.Resolution") ?? "")?.[1] ?? 12) as 12;
      a.scan = get("ADC1.ScanConvMode") === "ENABLE";
      a.continuous = get("ADC1.ContinuousConvMode") === "ENABLE";
      a.eocEachConversion = get("ADC1.EOCSelection") !== "ADC_EOC_SEQ_CONV";
      const group = (kind: "Regular" | "Injected"): AdcRank[] => {
        const inj = kind === "Injected" ? "Injected" : "";
        const ranks: (AdcRank & { rank: number })[] = [];
        for (const [k, v] of p) {
          const m = new RegExp(`^ADC1\\.Channel-(\\d+)#Channel${kind}Conversion$`).exec(k);
          if (!m) continue;
          const id = `${m[1]}#Channel${kind}Conversion`;
          const internal = Object.keys(ADC_INTERNAL).find((n) => ADC_INTERNAL[Number(n)].macro === v);
          const ch = internal ?? /ADC_CHANNEL_(\d+)$/.exec(v)?.[1];
          if (ch === undefined) {
            warnings.push(t("ADC1: 채널 {ch}은(는) 지원하지 않아 건너뜁니다.", { ch: v }));
            continue;
          }
          ranks.push({
            rank: num(`ADC1.${inj}Rank-${id}`, Number(m[1]) + 1),
            channel: Number(ch),
            sampling: Number(/_(\d+)CYCLES$/.exec(get(`ADC1.${inj}SamplingTime-${id}`) ?? "")?.[1] ?? 3),
          });
        }
        return ranks.sort((x, y) => x.rank - y.rank).map(({ channel, sampling }) => ({ channel, sampling }));
      };
      const trigger = (key: string, prefix: string, known: string[]): AdcTrigger | undefined => {
        const source = get(`ADC1.${key}`)?.replace(prefix, "");
        const e = get(`ADC1.${key}Edge`) ?? "";
        if (!source || /SOFTWARE/.test(source)) return undefined;
        if (!known.includes(source)) {
          warnings.push(t("ADC1: 트리거 {source|은/는} 이 MCU에 없어 소프트웨어 시작으로 읽습니다.", { source }));
          return undefined;
        }
        return { source, edge: /RISINGFALLING/.test(e) ? "both" : /FALLING/.test(e) ? "falling" : "rising" };
      };
      a.ranks = group("Regular");
      const tr1 = trigger("ExternalTrigConv", "ADC_EXTERNALTRIGCONV_", ADC_TRIGGERS);
      if (tr1) a.trigger = tr1;
      const injected = group("Injected");
      if (injected.length) {
        a.injected = { ranks: injected };
        const tr2 = trigger("ExternalTrigInjecConv", "ADC_EXTERNALTRIGINJECCONV_", ADC_INJECTED_TRIGGERS);
        if (tr2) a.injected.trigger = tr2;
        if (get("ADC1.AutoInjectedConv") === "ENABLE") a.injected.auto = true;
      }
      // Inputs with a pin but no rank listed: CubeMX ranks them in pin order.
      for (const [, v] of Object.entries(c.pins)) {
        const m = /^ADC1_IN(\d+)$/.exec(v.signal);
        if (m && ![...a.ranks, ...injected].some((r) => r.channel === Number(m[1]))) a.ranks.push({ channel: Number(m[1]), sampling: 3 });
      }
      c.adc.ADC1 = a;
    } else if (ip === "CRC") c.crc = true;
    else if (ip === "IWDG") {
      const d = defaultIwdg();
      c.iwdg = { prescaler: Number(/_(\d+)$/.exec(get("IWDG.Prescaler") ?? "")?.[1] ?? 4), reload: num("IWDG.Reload", 4095) };
      if (![4, 8, 16, 32, 64, 128, 256].includes(c.iwdg.prescaler)) c.iwdg.prescaler = d.prescaler;
    } else if (ip === "WWDG") {
      const div = Number(/_(\d)$/.exec(get("WWDG.Prescaler") ?? "")?.[1] ?? 1);
      c.wwdg = { ...defaultWwdg(), prescaler: ([1, 2, 4, 8].includes(div) ? div : 1) as 1, window: num("WWDG.Window", 64), counter: num("WWDG.Counter", 64) };
    } else if (ip === "RTC") {
      const source = get("RCC.RTCClockSelection") ?? "";
      if (/HSE/.test(source)) warnings.push(t("RTC: 클럭 {source|은/는} 지원하지 않아 LSI로 읽습니다.", { source }));
      const r = defaultRtc(/LSE/.test(source) ? "LSE" : "LSI");
      r.asyncPrediv = num("RTC.AsynchPrediv", 127);
      r.syncPrediv = num("RTC.SynchPrediv", 255);
      if (/_12$/.test(get("RTC.HourFormat") ?? "")) warnings.push(t("RTC: 12시간제는 지원하지 않아 24시간제로 읽습니다."));
      // BCD values are written as 0x23, binary ones as 23.
      const bcd = !/BIN/.test(get("RTC.Format") ?? "");
      const val = (key: string, d: number) => {
        const v = get(`RTC.${key}`);
        const n = v === undefined ? NaN : bcd ? parseInt(v.replace(/^0x/i, ""), 10) : Number(v);
        return Number.isFinite(n) ? n : d;
      };
      const months = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
      r.time = [val("Hours", 0), val("Minutes", 0), val("Seconds", 0)];
      r.date = [val("Year", 0), months.indexOf((get("RTC.Month") ?? "").replace("RTC_MONTH_", "")) + 1 || 1, val("Date", 1)];
      if (rtcModes.has("Alarm_A_Intern")) {
        const mask = get("RTC.AlarmMask") ?? "";
        const any = (f: string) => new RegExp(`${f}|MASK_ALL`).test(mask) || get(`RTC.AlarmMask_${f}`) === "ENABLE";
        r.alarm = { hours: any("HOURS") ? null : val("AlarmHours", 0), minutes: any("MINUTES") ? null : val("AlarmMinutes", 0), seconds: val("AlarmSeconds", 0) };
      }
      if (rtcModes.has("WakeUp_intern")) {
        if (get("RTC.WakeUpClock") && !/CK_SPRE/.test(get("RTC.WakeUpClock")!)) warnings.push(t("RTC: 깨우기 클럭 {source|은/는} 1초 클럭으로 읽습니다.", { source: get("RTC.WakeUpClock")! }));
        r.wakeup = num("RTC.WakeUpCounter", 0) + 1;
      }
      c.rtc = r;
    } else if (!/^(NVIC|RCC|SYS|GPIO|DMA)$/.test(ip)) {
      ipSeen.add(ip);
    }
  }
  for (const ip of ipSeen) warnings.push(t("{periph}: 이 주변장치는 아직 지원하지 않아 설정을 건너뜁니다.", { periph: ip }));

  // A peripheral with pins but not in the IP list (hand-written .ioc): enable it.
  for (const v of Object.values(c.pins)) {
    const m = /^(USART[126]|I2C[123]|SPI[123]|I2S[23]|SDIO|USB_OTG_FS|TIM\d+|ADC1)_/.exec(v.signal);
    if (!m) continue;
    const ip = m[1];
    if ((USARTS as readonly string[]).includes(ip)) c.usart[ip as (typeof USARTS)[number]] ??= defaultUart();
    else if ((I2CS as readonly string[]).includes(ip)) c.i2c[ip as (typeof I2CS)[number]] ??= defaultI2c();
    else if ((SPIS as readonly string[]).includes(ip)) c.spi[ip as (typeof SPIS)[number]] ??= defaultSpi();
    else if ((I2SS as readonly string[]).includes(ip)) (c.i2s ??= {})[ip as I2sName] ??= { ...defaultI2s(), ...(hasSignal(c, `${ip}_ext_SD`) ? { fullDuplex: true } : {}) };
    else if (ip === "SDIO") c.sdio ??= { ...defaultSdio(), bus: hasSignal(c, "SDIO_D3") ? 4 : 1 };
    else if (ip === USB) c.usb ??= { mode: "device" };
    else if ((TIMS as readonly string[]).includes(ip)) {
      const t = (c.tim[ip as TimName] ??= defaultTim(ip));
      const ch = Number(/_CH(\d)N?$/.exec(v.signal)?.[1] ?? 0);
      if (ch && !t.channels[ch - 1] && !timInputs(ip, t).includes(v.signal) && !captureInputs(ip, t).includes(v.signal)) t.channels[ch - 1] = defaultChannel();
    } else if (ip === "ADC1" && !c.adc.ADC1) {
      const a = defaultAdc();
      for (const q of Object.values(c.pins)) {
        const n = /^ADC1_IN(\d+)$/.exec(q.signal);
        if (n) a.ranks.push({ channel: Number(n[1]), sampling: 3 });
      }
      a.scan = a.ranks.length > 1;
      c.adc.ADC1 = a;
    }
  }

  // DMA streams.
  const dma: Record<string, DmaConfig> = {};
  for (const [k, request] of p) {
    const m = /^Dma\.Request(\d+)$/.exec(k);
    if (!m) continue;
    const at = (f: string) => get(`Dma.${request}.${m[1]}.${f}`) ?? "";
    const stream = at("Instance");
    if (!DMA_REQUESTS[request]?.some(([s]) => s === stream) || !dmaOwner(c, request)) {
      warnings.push(t("DMA: {req} 요청({stream})은 지원하지 않아 건너뜁니다.", { req: request, stream: stream || "?" }));
      continue;
    }
    dma[request] = { stream, circular: /CIRCULAR/.test(at("Mode")), priority: (/PRIORITY_(\w+)$/.exec(at("Priority"))?.[1].toLowerCase() ?? "low") as DmaConfig["priority"] };
  }
  const requests = Object.keys(DMA_REQUESTS).filter((r) => dma[r]);
  if (requests.length) c.dma = Object.fromEntries(requests.map((r) => [r, dma[r]]));

  // SYS.
  c.sys.debug = c.pins.PA13?.signal === "SYS_JTMS-SWDIO" ? "serial_wire" : "none";

  // RCC.
  const k: ClockConfig = c.clock;
  k.pllM = num("RCC.PLLM", RCC_DEFAULTS.PLLM);
  k.pllN = num("RCC.PLLN", RCC_DEFAULTS.PLLN);
  k.pllP = Number(/DIV(\d)$/.exec(get("RCC.PLLP") ?? "")?.[1] ?? RCC_DEFAULTS.PLLP);
  k.pllQ = num("RCC.PLLQ", RCC_DEFAULTS.PLLQ);
  k.pllSource = /HSE/.test(get("RCC.PLLSourceVirtual") ?? "") ? "HSE" : "HSI";
  const sys = get("RCC.SYSCLKSource") ?? "RCC_SYSCLKSOURCE_HSI";
  k.sysclk = /PLL/.test(sys) ? "PLL" : /HSE/.test(sys) ? "HSE" : "HSI";
  k.pllOn = k.sysclk === "PLL" || get("RCC.PLLState") === "RCC_PLL_ON";
  k.ahbDiv = Number(/DIV(\d+)$/.exec(get("RCC.AHBCLKDivider") ?? "")?.[1] ?? 1);
  k.apb1Div = Number(/DIV(\d+)$/.exec(get("RCC.APB1CLKDivider") ?? "")?.[1] ?? 1);
  k.apb2Div = Number(/DIV(\d+)$/.exec(get("RCC.APB2CLKDivider") ?? "")?.[1] ?? 1);
  k.vos = /SCALE3/.test(get("PWR.PowerRegulatorVoltageScale") ?? "") ? 3 : 2;
  const lat = /FLASH_LATENCY_(\d)/.exec(get("RCC.FLatency-AdvancedSettings") ?? "");
  k.latency = lat ? Number(lat[1]) : null;
  k.usb48 = false;
  if (c.i2s) {
    k.i2sN = num("RCC.PLLI2SN", RCC_DEFAULTS.PLLI2SN);
    k.i2sR = num("RCC.PLLI2SR", RCC_DEFAULTS.PLLI2SR);
  }
  const hse = num("RCC.HSE_VALUE", 8000000);
  if (hse !== 8000000) warnings.push(t("HSE {mhz} MHz: Nucleo-F401RE의 HSE는 ST-LINK의 8 MHz라 8 MHz로 읽습니다.", { mhz: hse / 1e6 }));

  // NVIC: enabled:preempt:sub:…
  for (const [key, v] of p) {
    const m = /^NVIC\.(\w+)_IRQn$/.exec(key);
    if (!m) continue;
    const [en, pre, sub] = v.split(":");
    const irq = m[1];
    if (irq === "SysTick") {
      c.nvic.SysTick = { enabled: true, preempt: Number(pre) || 0, sub: Number(sub) || 0 };
      continue;
    }
    if (/^(NonMaskableInt|HardFault|MemoryManagement|BusFault|UsageFault|SVCall|DebugMonitor|PendSV)$/.test(irq)) continue;
    if (!usedIrqs(c).includes(irq)) {
      if (en === "true") warnings.push(t("NVIC {irq}_IRQn: 이 도구가 쓰지 않는 인터럽트라 건너뜁니다.", { irq }));
      continue;
    }
    c.nvic[irq] = { enabled: en === "true", preempt: Number(pre) || 0, sub: Number(sub) || 0 };
  }
  const group = /^NVIC_PRIORITYGROUP_([0-4])$/.exec(get("NVIC.PriorityGroup") ?? "");
  if (group && group[1] !== "4") c.nvicGroup = Number(group[1]) as NvicGroup;
  if (c.nvic.SysTick && c.nvic.SysTick.preempt === maxPreempt(nvicGroup(c)) && c.nvic.SysTick.sub === 0) delete c.nvic.SysTick;

  // Keys of peripherals the tool does not know (FREERTOS, USB, …).
  const unknown = new Map<string, number>();
  for (const key of p.keys()) {
    if (META.test(key)) continue;
    const prefix = key.split(".")[0];
    if (/^(USART[126]|I2C[123]|SPI[123]|I2S[23]|SDIO|USB_OTG_FS|TIM(1|2|3|4|5|9|10|11)|ADC1|RTC|IWDG|WWDG|CRC)$/.test(prefix)) continue;
    if (pinFromIoc(prefix) || /^VP_/.test(prefix) || /^P[A-H]\d+/.test(prefix)) continue;
    unknown.set(prefix, (unknown.get(prefix) ?? 0) + 1);
  }
  for (const [prefix, n] of unknown) if (![...ipSeen].some((ip) => ip.toUpperCase() === prefix.toUpperCase())) warnings.push(t("{periph}: 지원하지 않는 설정 {n}개를 건너뜁니다.", { periph: prefix, n }));
  return { config: c, warnings };
}

// ------------------------------------------------------------------ write

const hz = (n: number) => String(Math.round(n));

/** The .ioc of a configuration (CubeMX 6 layout, keys sorted). */
/** Names CubeMX gives the trigger sources and slave modes. */
const IOC_TRIGGER: Record<TriggerSource, string> = { itr0: "ITR0", itr1: "ITR1", itr2: "ITR2", itr3: "ITR3", ti1f_ed: "TI1_ED", ti1fp1: "TI1FP1", ti2fp2: "TI2FP2", etrf: "ETR" };
const triggerOf = (mode: string) => (Object.keys(IOC_TRIGGER) as TriggerSource[]).find((k) => mode.endsWith(`TriggerSource_${IOC_TRIGGER[k]}`));
const SLAVE_MODES: [SlaveMode, string][] = [["external1", "Clock"], ["reset", "Reset"], ["gated", "Gated"], ["trigger", "Trigger"]];

/** A timer's virtual pins (its clock source, slave mode, one pulse), with their modes. */
function timVirtual(name: TimName, v?: TimConfig): [string, string][] {
  if (!v) return [];
  const out: [string, string][] = [];
  if (internalClock(v)) out.push([`VP_${name}_VS_ClockSourceINT`, "Internal"]);
  if (v.slave) {
    const vp = SLAVE_MODES.find(([m]) => m === v.slave!.mode)![1];
    if (/^itr/.test(v.slave.trigger)) out.push([`VP_${name}_VS_ClockSourceITR`, `TriggerSource_${IOC_TRIGGER[v.slave.trigger]}`]);
    out.push([`VP_${name}_VS_ControllerMode${vp}`, `${vp} Mode`]);
  }
  if (v.onePulse) out.push([`VP_${name}_VS_OPM`, "OPM_bit"]);
  v.channels.forEach((ch, i) => {
    if (ch?.mode === "oc" && ch.ocMode === "timing") out.push([`VP_${name}_VS_no_output${i + 1}`, `Output Compare${i + 1} No Output`]);
  });
  return out;
}

/** The virtual pins of the ADC's internal channels, the RTC, the watchdogs and the CRC unit. */
function systemVirtual(c: CubeConfig): [string, string][] {
  const out: [string, string][] = [];
  const a = c.adc.ADC1;
  const used = new Set([...(a?.ranks ?? []), ...(a?.injected?.ranks ?? [])].map((r) => r.channel));
  if (used.has(16)) out.push(["VP_ADC1_TempSens_Input", "IN-TempSens"]);
  if (used.has(17)) out.push(["VP_ADC1_Vref_Input", "IN-Vrefint"]);
  if (used.has(18)) out.push(["VP_ADC1_Vbat_Input", "IN-Vbat"]);
  if (c.crc) out.push(["VP_CRC_VS_CRC", "CRC_Activate"]);
  if (c.iwdg) out.push(["VP_IWDG_VS_IWDG", "IWDG_Activate"]);
  if (c.rtc) {
    out.push(["VP_RTC_VS_RTC_Activate", "RTC_Enabled"], ["VP_RTC_VS_RTC_Calendar", "RTC_Calendar"]);
    if (c.rtc.alarm) out.push(["VP_RTC_VS_RTC_Alarm_A_Intern", "Alarm A"]);
    if (c.rtc.wakeup) out.push(["VP_RTC_VS_RTC_WakeUp_intern", "WakeUp"]);
  }
  if (c.wwdg) out.push(["VP_WWDG_VS_WWDG", "WWDG_Activate"]);
  return out;
}

/** What CubeMX calls an output channel: `PWM Generation1 CH1`, `Output Compare2 CH2 CH2N`. */
function outputKey(c: CubeConfig, t: string, ch: TimChannel, i: number): string {
  if (ch.mode === "oc" && ch.ocMode === "timing") return `Output Compare${i + 1} No Output`;
  const pins = [`CH${i + 1}`, `CH${i + 1}N`].filter((x) => Object.values(c.pins).some((v) => v.signal === `${t}_${x}`));
  return `${ch.mode === "pwm" ? "PWM Generation" : "Output Compare"}${i + 1} ${pins.join(" ") || `CH${i + 1}`}`;
}

/** The mode CubeMX writes on an SPI's pins. */
function spiPinMode(v: SpiConfig | undefined, signal: string): string {
  if (signal.endsWith("_NSS")) return v?.nss === "output" ? "NSS_Signal_Hard_Output" : "NSS_Signal_Hard_Input";
  const lines = { "2lines": "Full_Duplex", tx_only: "Transmit_Only", rx_only: "Receive_Only", "1line": "Half_Duplex" }[v?.direction ?? "2lines"];
  return `${lines}_${v?.mode === "slave" ? "Slave" : "Master"}`;
}

/** The mode CubeMX writes on an I2S's pins (none on the master clock's). */
function i2sPinMode(v: I2sConfig | undefined, signal: string): string | null {
  if (signal.endsWith("_MCK")) return null;
  return `${v?.fullDuplex ? "Full" : "Half"}_Duplex_${v?.mode.startsWith("slave") ? "Slave" : "Master"}`;
}

export function exportIoc(c: CubeConfig, opts: { cubeMxVersion?: string } = {}): string {
  const m = new Map<string, string>();
  const set = (k: string, v: string | number | boolean) => m.set(k, String(v));
  const pack = PACKS.find((x) => x.id === c.drivers) ?? DEFAULT_PACK;
  const ps = peripherals(c);
  const ips = [...ps, ...(c.dma ? ["DMA"] : []), "NVIC", "RCC", "SYS"].sort();
  ips.forEach((ip, i) => set(`Mcu.IP${i}`, ip));
  set("Mcu.IPNb", ips.length);

  // Pins in package order, then virtual pins.
  const pins: string[] = [];
  for (const pp of PACKAGE_PINS) if (c.pins[pp.name]) pins.push(pp.name);
  const virtual: string[] = [];
  for (const t of TIMS) for (const [vp] of timVirtual(t, c.tim[t])) virtual.push(vp);
  for (const [vp] of systemVirtual(c)) virtual.push(vp);
  virtual.push("VP_SYS_VS_Systick");
  [...pins.map(iocPinName), ...virtual].forEach((n, i) => set(`Mcu.Pin${i}`, n));
  set("Mcu.PinsNb", pins.length + virtual.length);

  for (const pin of pins) {
    const v = c.pins[pin];
    const n = iocPinName(pin);
    const params: string[] = [];
    let signal = v.signal;
    const tch = /^(TIM\d+)_(CH[1-4]N?|ETR)$/.exec(signal);
    if (tch && tch[2].endsWith("N")) {
      // CubeMX writes the complementary output as a mode of the pin.
      const n = Number(tch[2][2]);
      const ch = c.tim[tch[1] as TimName]?.channels[n - 1];
      if (ch) set(`${iocPinName(pin)}.Mode`, outputKey(c, tch[1], ch, n - 1));
    } else if (tch) {
      signal = tch[1] === "TIM2" && /^(CH1|ETR)$/.test(tch[2]) ? "S_TIM2_CH1_ETR" : `S_${signal}`;
      const ch = tch[2].slice(2);
      const tv = c.tim[tch[1] as TimName];
      // A pin can feed the trigger and one or two captures.
      const captures = (tv?.channels ?? []).flatMap((x, i) => (x?.mode === "ic" && x.capture && captureSignal(tch[1], i, x.capture) === v.signal ? [`Input_Capture${i + 1}_from_TI${ch}`] : []));
      const input = tch[2] === "ETR" ? (tv?.slave?.trigger === "etrf" ? "TriggerSource_ETR" : "ClockSourceETR_Mode2") : tv?.encoder && Number(ch) <= 2 ? "Encoder_Interface" : tv && timInputs(tch[1], tv).includes(v.signal) ? `TriggerSource_${IOC_TRIGGER[tv.slave!.trigger]}` : null;
      const out = tv?.channels[Number(ch) - 1];
      const modes = [...(input ? [input] : []), ...captures];
      if (!modes.length) modes.push(out && isOutput(tv, Number(ch)) ? outputKey(c, tch[1], out, Number(ch) - 1) : `PWM Generation${ch} CH${ch}`);
      modes.forEach((x, i) => set(`SH.${signal}.${i}`, `${v.signal},${x}`));
      set(`SH.${signal}.ConfNb`, modes.length);
    }
    const adc = /^ADC1_IN(\d+)$/.exec(signal);
    if (adc) {
      signal = `ADCx_IN${adc[1]}`;
      set(`SH.${signal}.0`, `ADC1_IN${adc[1]},IN${adc[1]}`);
      set(`SH.${signal}.ConfNb`, 1);
    }
    const exti = /^GPXTI(\d+)$/.exec(signal);
    if (exti) {
      set(`SH.${signal}.0`, `GPIO_EXTI${exti[1]}`);
      set(`SH.${signal}.ConfNb`, 1);
    }
    set(`${n}.Signal`, signal);
    set(`${n}.Locked`, true);
    if (v.label) {
      set(`${n}.GPIO_Label`, v.label);
      params.push("GPIO_Label");
    }
    if (/^GPIO_(Input|Output)$|^GPXTI/.test(v.signal) && v.pull && v.pull !== "none") {
      set(`${n}.GPIO_PuPd`, v.pull === "up" ? "GPIO_PULLUP" : "GPIO_PULLDOWN");
      params.push("GPIO_PuPd");
    } else if (/^(USART|SPI|I2C|I2S|SDIO|USB|TIM)/.test(v.signal) && v.pull && v.pull !== "none") {
      set(`${n}.GPIO_PuPd`, v.pull === "up" ? "GPIO_PULLUP" : "GPIO_PULLDOWN");
      params.push("GPIO_PuPd");
    }
    if (v.speed && (v.signal === "GPIO_Output" || /^(USART|SPI|I2C|I2S|SDIO|USB|TIM)/.test(v.signal))) {
      set(`${n}.GPIO_Speed`, `GPIO_SPEED_FREQ_${v.speed.toUpperCase()}`);
      params.push("GPIO_Speed");
    }
    if (v.signal === "GPIO_Output") {
      if (v.high) {
        set(`${n}.PinState`, "GPIO_PIN_SET");
        params.push("PinState");
      }
      if (v.openDrain) {
        set(`${n}.GPIO_ModeDefaultOutputPP`, "GPIO_MODE_OUTPUT_OD");
        params.push("GPIO_ModeDefaultOutputPP");
      }
    }
    if (exti) {
      set(`${n}.GPIO_ModeDefaultEXTI`, v.edge === "both" ? "GPIO_MODE_IT_RISING_FALLING" : v.edge === "falling" ? "GPIO_MODE_IT_FALLING" : "GPIO_MODE_IT_RISING");
      params.push("GPIO_ModeDefaultEXTI");
    }
    if (params.length) set(`${n}.GPIOParameters`, params.join(","));
    // Pin modes CubeMX writes for peripherals.
    const mode = /^USART/.test(v.signal)
      ? "Asynchronous"
      : /^I2C/.test(v.signal)
        ? "I2C"
        : /^SPI(\d)/.test(v.signal)
          ? spiPinMode(c.spi[v.signal.slice(0, 4) as (typeof SPIS)[number]], v.signal)
          : /^I2S\d/.test(v.signal)
            ? i2sPinMode(c.i2s?.[v.signal.slice(0, 4) as I2sName], v.signal)
          : /^SDIO/.test(v.signal)
            ? c.sdio?.bus === 1
              ? "SD_1_bit"
              : "SD_4_bits_Wide_bus"
          : v.signal === `${USB}_VBUS`
            ? "Activate_VBUS"
          : /^USB/.test(v.signal)
            ? c.usb?.mode === "host"
              ? "Host_Only"
              : "Device_Only"
          : /^SYS_JT/.test(v.signal)
            ? "Serial_Wire"
            : v.signal === "TIM1_BKIN"
              ? "Activate-Break-Input"
            : v.signal === "RCC_OSC_IN" || v.signal === "RCC_OSC_OUT"
              ? c.clock.hse === "crystal"
                ? "HSE-External-Oscillator"
                : "HSE-External-Clock-Source"
              : /^RCC_OSC32/.test(v.signal)
                ? "LSE-External-Oscillator"
                : adc
                  ? `IN${adc[1]}`
                  : null;
    if (mode) set(`${n}.Mode`, mode);
  }
  for (const t of TIMS) {
    for (const [vp, mode] of timVirtual(t, c.tim[t])) {
      set(`${vp}.Mode`, mode);
      set(`${vp}.Signal`, vp.slice(3));
    }
  }
  for (const [vp, mode] of systemVirtual(c)) {
    set(`${vp}.Mode`, mode);
    set(`${vp}.Signal`, vp.slice(3));
  }
  set("VP_SYS_VS_Systick.Mode", "SysTick");
  set("VP_SYS_VS_Systick.Signal", "SYS_VS_Systick");

  // Peripheral parameters.
  for (const u of USARTS) {
    const v = c.usart[u];
    if (!v) continue;
    set(`${u}.BaudRate`, v.baud);
    set(`${u}.WordLength`, `WORDLENGTH_${v.wordLength}B`);
    set(`${u}.Parity`, `PARITY_${v.parity.toUpperCase()}`);
    set(`${u}.StopBits`, `STOPBITS_${v.stopBits}`);
    set(`${u}.Mode`, v.direction === "tx" ? "MODE_TX" : v.direction === "rx" ? "MODE_RX" : "MODE_TX_RX");
    set(`${u}.VirtualMode`, "VM_ASYNC");
    set(`${u}.IPParameters`, "VirtualMode,BaudRate,WordLength,Parity,StopBits,Mode");
  }
  for (const i of I2CS) {
    const v = c.i2c[i];
    if (!v) continue;
    set(`${i}.I2C_Mode`, v.speed > 100000 ? "I2C_Fast" : "I2C_Standard");
    set(`${i}.ClockSpeed`, v.speed);
    set(`${i}.DutyCycle`, `I2C_DUTYCYCLE_${v.duty}`);
    set(`${i}.OwnAddress1`, v.ownAddress << 1);
    set(`${i}.IPParameters`, "I2C_Mode,ClockSpeed,DutyCycle,OwnAddress1");
  }
  const tree = computeClock(c.clock);
  for (const s of SPIS) {
    const v = c.spi[s];
    if (!v) continue;
    set(`${s}.Mode`, v.mode === "slave" ? "SPI_MODE_SLAVE" : "SPI_MODE_MASTER");
    set(`${s}.VirtualType`, v.mode === "slave" ? "VM_SLAVE" : "VM_MASTER");
    set(`${s}.Direction`, `SPI_DIRECTION_${{ "2lines": "2LINES", tx_only: "2LINES", rx_only: "2LINES_RXONLY", "1line": "1LINE" }[v.direction]}`);
    set(`${s}.DataSize`, `SPI_DATASIZE_${v.dataSize}BIT`);
    set(`${s}.BaudRatePrescaler`, `SPI_BAUDRATEPRESCALER_${v.prescaler}`);
    set(`${s}.CLKPolarity`, v.cpol ? "SPI_POLARITY_HIGH" : "SPI_POLARITY_LOW");
    set(`${s}.CLKPhase`, v.cpha ? "SPI_PHASE_2EDGE" : "SPI_PHASE_1EDGE");
    set(`${s}.FirstBit`, `SPI_FIRSTBIT_${v.firstBit.toUpperCase()}`);
    const f = (s === "SPI1" ? tree.pclk2 : tree.pclk1) / v.prescaler;
    set(`${s}.CalculateBaudRate`, `${+(f / 1e6).toFixed(3)} MBits/s`);
    if (v.nss) set(`${s}.VirtualNSS`, "VM_NSSHARD");
    if (v.crc !== undefined) {
      set(`${s}.CRCCalculation`, "SPI_CRCCALCULATION_ENABLE");
      set(`${s}.CRCPolynomial`, v.crc);
    }
    set(`${s}.IPParameters`, "VirtualType,Mode,Direction,DataSize,BaudRatePrescaler,CLKPolarity,CLKPhase,FirstBit,CalculateBaudRate" + (v.nss ? ",VirtualNSS" : "") + (v.crc === undefined ? "" : ",CRCCalculation,CRCPolynomial"));
  }
  for (const i of I2SS) {
    const v = c.i2s?.[i];
    if (!v) continue;
    const named = !/^\d/.test(i2sFreqMacro(v.freq));
    const values: Record<string, string | number> = {
      Instance: "SPI$Index",
      VirtualMode: v.mode.startsWith("master") ? "I2S_MODE_MASTER" : "I2S_MODE_SLAVE",
      Mode: `I2S_MODE_${v.mode.toUpperCase()}`,
      FullDuplexMode: `I2S_FULLDUPLEXMODE_${v.fullDuplex ? "ENABLE" : "DISABLE"}`,
      Standard: `I2S_STANDARD_${v.standard.toUpperCase()}`,
      DataFormat: `I2S_DATAFORMAT_${v.format.toUpperCase()}`,
      AudioFreq: named ? i2sFreqMacro(v.freq) : "AudioFreqCustomValue",
      ...(named ? {} : { AudioFreqCustom: v.freq }),
      CPOL: `I2S_CPOL_${v.cpol ? "HIGH" : "LOW"}`,
    };
    if (hasSignal(c, `${i}_MCK`)) values.MCLKOutput = "I2S_MCLKOUTPUT_ENABLE";
    if (v.mode.startsWith("master") && tree.i2s) {
      const { hz } = i2sRate(v, hasSignal(c, `${i}_MCK`), tree.i2s);
      values.RealAudioFreq = `${+(hz / 1000).toFixed(3)} KHz`;
      values.ErrorAudioFreq = `${((hz / v.freq - 1) * 100).toFixed(2)} %`;
    }
    for (const [key, x] of Object.entries(values)) set(`${i}.${key}`, x);
    set(`${i}.IPParameters`, Object.keys(values).join(","));
  }
  if (c.sdio) {
    set("SDIO.ClockDiv", c.sdio.clockDiv);
    set("SDIO.IPParameters", "ClockDiv");
  }
  if (c.usb) {
    set(`${USB}.VirtualMode`, c.usb.mode === "host" ? "Host_Only" : "Device_Only");
    set(`${USB}.IPParameters`, "VirtualMode");
  }
  for (const t of TIMS) {
    const v = c.tim[t];
    if (!v) continue;
    const params = ["Prescaler", "Period", "CounterMode", "AutoReloadPreload"];
    set(`${t}.Prescaler`, v.prescaler);
    set(`${t}.Period`, v.period);
    set(`${t}.CounterMode`, { up: "TIM_COUNTERMODE_UP", down: "TIM_COUNTERMODE_DOWN", center1: "TIM_COUNTERMODE_CENTERALIGNED1", center2: "TIM_COUNTERMODE_CENTERALIGNED2", center3: "TIM_COUNTERMODE_CENTERALIGNED3" }[v.counterMode]);
    set(`${t}.AutoReloadPreload`, v.autoReloadPreload ? "TIM_AUTORELOAD_PRELOAD_ENABLE" : "TIM_AUTORELOAD_PRELOAD_DISABLE");
    if (t === "TIM1") {
      set(`${t}.RepetitionCounter`, v.repetition ?? 0);
      params.push("RepetitionCounter");
    }
    const put = (k: string, x: string) => {
      set(`${t}.${k}`, x);
      params.push(k);
    };
    const etr = (e: string) => (e === "falling" ? "INVERTED" : "NONINVERTED");
    if (v.slave && !/^itr|_ed$/.test(v.slave.trigger)) {
      put("TriggerPolarity", `TIM_TRIGGERPOLARITY_${v.slave.trigger === "etrf" ? etr(v.slave.edge) : { rising: "RISING", falling: "FALLING", both: "BOTHEDGE" }[v.slave.edge]}`);
      if (v.slave.trigger === "etrf") put("TriggerPrescaler", `TIM_TRIGGERPRESCALER_DIV${v.slave.divider ?? 1}`);
    }
    if (v.slave?.filter) put("TriggerFilter", String(v.slave.filter));
    if (v.deadTime) put("DeadTime", String(v.deadTime));
    if (v.encoder) {
      put("EncoderMode", `TIM_ENCODERMODE_${v.encoder.count.toUpperCase()}`);
      put("IC1Polarity", `TIM_ICPOLARITY_${v.encoder.edge1.toUpperCase()}`);
      put("IC2Polarity", `TIM_ICPOLARITY_${v.encoder.edge2.toUpperCase()}`);
      if (v.encoder.filter) for (const n of [1, 2]) put(`IC${n}Filter`, String(v.encoder.filter));
    }
    if (v.etrClock) {
      put("ClockPolarity", `TIM_CLOCKPOLARITY_${etr(v.etrClock.edge)}`);
      put("ClockPrescaler", `TIM_CLOCKPRESCALER_DIV${v.etrClock.divider}`);
      if (v.etrClock.filter) put("ClockFilter", String(v.etrClock.filter));
    }
    if (v.trgo && v.trgo !== "reset") put("TIM_MasterOutputTrigger", `TIM_TRGO_${v.trgo.toUpperCase()}`);
    v.channels.forEach((ch, i) => {
      if (!ch) return;
      if (ch.mode === "ic") {
        const x = ch.capture ?? defaultCapture();
        put(`Channel-Input_Capture${i + 1}_from_TI${captureSignal(t, i, x).at(-1)}`, `TIM_CHANNEL_${i + 1}`);
        put(`ICPolarity_CH${i + 1}`, `TIM_INPUTCHANNELPOLARITY_${{ rising: "RISING", falling: "FALLING", both: "BOTHEDGE" }[x.edge]}`);
        put(`ICPrescaler_CH${i + 1}`, `TIM_ICPSC_DIV${x.divider}`);
        if (x.filter) put(`ICFilter_CH${i + 1}`, String(x.filter));
        return;
      }
      const key = outputKey(c, t, ch, i);
      set(`${t}.Channel-${key}`, `TIM_CHANNEL_${i + 1}`);
      set(`${t}.Pulse-${key}`, ch.pulse);
      if (ch.mode === "oc") {
        params.push(`Channel-${key}`, `Pulse-${key}`);
        put(`OCMode_${i + 1}`, `TIM_OCMODE_${(ch.ocMode ?? "timing").toUpperCase()}`);
        put(`OCPolarity_${i + 1}`, `TIM_OCPOLARITY_${ch.polarity.toUpperCase()}`);
        return;
      }
      set(`${t}.OCMode_PWM-${key}`, `TIM_OCMODE_PWM${ch.pwmMode}`);
      set(`${t}.OCPolarity_${i + 1}`, `TIM_OCPOLARITY_${ch.polarity.toUpperCase()}`);
      params.push(`Channel-${key}`, `Pulse-${key}`, `OCMode_PWM-${key}`, `OCPolarity_${i + 1}`);
    });
    set(`${t}.IPParameters`, params.join(","));
  }
  const a = c.adc.ADC1;
  if (a) {
    const params = ["Resolution", "ScanConvMode", "ContinuousConvMode", "EOCSelection", "NbrOfConversion", "NbrOfConversionFlag", "master"];
    set("ADC1.Resolution", `ADC_RESOLUTION_${a.resolution}B`);
    set("ADC1.ScanConvMode", a.scan ? "ENABLE" : "DISABLE");
    set("ADC1.ContinuousConvMode", a.continuous ? "ENABLE" : "DISABLE");
    set("ADC1.EOCSelection", a.eocEachConversion ? "ADC_EOC_SINGLE_CONV" : "ADC_EOC_SEQ_CONV");
    set("ADC1.NbrOfConversion", Math.max(1, a.ranks.length));
    set("ADC1.NbrOfConversionFlag", 1);
    set("ADC1.master", 1);
    const put = (k: string, x: string | number) => {
      set(`ADC1.${k}`, x);
      params.push(k);
    };
    const edges = { rising: "RISING", falling: "FALLING", both: "RISINGFALLING" };
    const channel = (n: number) => ADC_INTERNAL[n]?.macro ?? `ADC_CHANNEL_${n}`;
    if (a.trigger) {
      put("ExternalTrigConv", `ADC_EXTERNALTRIGCONV_${a.trigger.source}`);
      put("ExternalTrigConvEdge", `ADC_EXTERNALTRIGCONVEDGE_${edges[a.trigger.edge]}`);
    }
    if (c.dma?.ADC1) put("DMAContinuousRequests", c.dma.ADC1.circular ? "ENABLE" : "DISABLE");
    if (a.injected) {
      put("InjNumberOfConversion", a.injected.ranks.length);
      if (a.injected.trigger) {
        put("ExternalTrigInjecConv", `ADC_EXTERNALTRIGINJECCONV_${a.injected.trigger.source}`);
        put("ExternalTrigInjecConvEdge", `ADC_EXTERNALTRIGINJECCONVEDGE_${edges[a.injected.trigger.edge]}`);
      }
      if (a.injected.auto) put("AutoInjectedConv", "ENABLE");
      // CubeMX numbers the conversions of both groups together.
      a.injected.ranks.forEach((r, i) => {
        const id = `${a.ranks.length + i}#ChannelInjectedConversion`;
        put(`InjectedRank-${id}`, i + 1);
        put(`Channel-${id}`, channel(r.channel));
        put(`InjectedSamplingTime-${id}`, `ADC_SAMPLETIME_${r.sampling}CYCLES`);
        put(`InjectedOffset-${id}`, 0);
      });
    }
    a.ranks.forEach((r, i) => {
      set(`ADC1.Channel-${i}#ChannelRegularConversion`, channel(r.channel));
      set(`ADC1.Rank-${i}#ChannelRegularConversion`, i + 1);
      set(`ADC1.SamplingTime-${i}#ChannelRegularConversion`, `ADC_SAMPLETIME_${r.sampling}CYCLES`);
      params.push(`Rank-${i}#ChannelRegularConversion`, `Channel-${i}#ChannelRegularConversion`, `SamplingTime-${i}#ChannelRegularConversion`);
    });
    set("ADC1.IPParameters", params.join(","));
  }
  const system = (ip: string, values: Record<string, string | number>) => {
    for (const [key, x] of Object.entries(values)) set(`${ip}.${key}`, x);
    set(`${ip}.IPParameters`, Object.keys(values).join(","));
  };
  if (c.iwdg) system("IWDG", { Prescaler: `IWDG_PRESCALER_${c.iwdg.prescaler}`, Reload: c.iwdg.reload });
  if (c.wwdg) system("WWDG", { Prescaler: `WWDG_PRESCALER_${c.wwdg.prescaler}`, Window: c.wwdg.window, Counter: c.wwdg.counter });
  if (c.rtc) {
    const r = c.rtc;
    const months = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
    system("RTC", {
      Format: "RTC_FORMAT_BIN",
      AsynchPrediv: r.asyncPrediv,
      SynchPrediv: r.syncPrediv,
      Hours: r.time[0],
      Minutes: r.time[1],
      Seconds: r.time[2],
      Year: r.date[0],
      Month: `RTC_MONTH_${months[r.date[1] - 1] ?? "JANUARY"}`,
      Date: r.date[2],
      ...(r.alarm
        ? {
            AlarmHours: r.alarm.hours ?? 0,
            AlarmMinutes: r.alarm.minutes ?? 0,
            AlarmSeconds: r.alarm.seconds,
            AlarmMask: ["RTC_ALARMMASK_DATEWEEKDAY", ...(r.alarm.hours === null ? ["RTC_ALARMMASK_HOURS"] : []), ...(r.alarm.minutes === null ? ["RTC_ALARMMASK_MINUTES"] : [])].join("|"),
          }
        : {}),
      ...(r.wakeup ? { WakeUpClock: "RTC_WAKEUPCLOCK_CK_SPRE_16BITS", WakeUpCounter: r.wakeup - 1 } : {}),
    });
    set("RCC.RTCClockSelection", `RCC_RTCCLKSOURCE_${r.clock}`);
  }
  Object.entries(c.dma ?? {}).forEach(([request, d], i) => {
    const { width, fifo } = dmaShape(c, request);
    const values: Record<string, string> = {
      Instance: d.stream,
      Direction: request.endsWith("_TX") ? "DMA_MEMORY_TO_PERIPH" : "DMA_PERIPH_TO_MEMORY",
      PeriphInc: "DMA_PINC_DISABLE",
      MemInc: "DMA_MINC_ENABLE",
      PeriphDataAlignment: `DMA_PDATAALIGN_${width}`,
      MemDataAlignment: `DMA_MDATAALIGN_${width}`,
      Mode: request.startsWith("SDIO") ? "DMA_PFCTRL" : d.circular ? "DMA_CIRCULAR" : "DMA_NORMAL",
      Priority: `DMA_PRIORITY_${d.priority.toUpperCase()}`,
      FIFOMode: fifo ? "DMA_FIFOMODE_ENABLE" : "DMA_FIFOMODE_DISABLE",
      ...(fifo ? { FIFOThreshold: "DMA_FIFO_THRESHOLD_FULL", MemBurst: "DMA_MBURST_INC4", PeriphBurst: "DMA_PBURST_INC4" } : {}),
    };
    set(`Dma.Request${i}`, request);
    for (const [key, x] of Object.entries(values)) set(`Dma.${request}.${i}.${key}`, x);
    set(`Dma.${request}.${i}.RequestParameters`, Object.keys(values).join(","));
    set("Dma.RequestsNb", i + 1);
  });

  // NVIC (system handlers as CubeMX lists them).
  set("NVIC.PriorityGroup", `NVIC_PRIORITYGROUP_${nvicGroup(c)}`);
  set("NVIC.ForceEnableDMAVector", true);
  for (const s of ["NonMaskableInt", "HardFault", "MemoryManagement", "BusFault", "UsageFault"]) set(`NVIC.${s}_IRQn`, "true:0:0:false:false:true:false:false:false");
  for (const s of ["SVCall", "DebugMonitor", "PendSV"]) set(`NVIC.${s}_IRQn`, "true:0:0:false:false:true:false:false:false");
  set("NVIC.SysTick_IRQn", `true:${tickPriority(c)}:${c.nvic.SysTick?.sub ?? 0}:false:false:true:false:true:false`);
  for (const irq of usedIrqs(c)) {
    const n = c.nvic[irq];
    if (!n) continue;
    set(`NVIC.${irq}_IRQn`, `${n.enabled}:${n.preempt}:${n.sub}:false:false:true:true:true:true`);
  }

  // RCC (with the frequencies CubeMX shows).
  const k = c.clock;
  set("RCC.PLLM", k.pllM);
  set("RCC.PLLN", k.pllN);
  set("RCC.PLLP", `RCC_PLLP_DIV${k.pllP}`);
  set("RCC.PLLQ", k.pllQ);
  set("RCC.PLLSourceVirtual", `RCC_PLLSOURCE_${k.pllSource}`);
  set("RCC.SYSCLKSource", k.sysclk === "PLL" ? "RCC_SYSCLKSOURCE_PLLCLK" : `RCC_SYSCLKSOURCE_${k.sysclk}`);
  if (k.pllOn && k.sysclk !== "PLL") set("RCC.PLLState", "RCC_PLL_ON");
  set("RCC.AHBCLKDivider", `RCC_SYSCLK_DIV${k.ahbDiv}`);
  set("RCC.APB1CLKDivider", `RCC_HCLK_DIV${k.apb1Div}`);
  set("RCC.APB2CLKDivider", `RCC_HCLK_DIV${k.apb2Div}`);
  if (k.latency !== null) set("RCC.FLatency-AdvancedSettings", `FLASH_LATENCY_${k.latency}`);
  set("RCC.HSE_VALUE", 8000000);
  set("RCC.HSI_VALUE", 16000000);
  set("RCC.LSE_VALUE", 32768);
  set("RCC.LSI_VALUE", 32000);
  set("RCC.SYSCLKFreq_VALUE", hz(tree.sysclk));
  set("RCC.HCLKFreq_Value", hz(tree.hclk));
  set("RCC.AHBFreq_Value", hz(tree.hclk));
  set("RCC.CortexFreq_Value", hz(tree.hclk));
  set("RCC.FCLKCortexFreq_Value", hz(tree.hclk));
  set("RCC.APB1Freq_Value", hz(tree.pclk1));
  set("RCC.APB2Freq_Value", hz(tree.pclk2));
  set("RCC.APB1TimFreq_Value", hz(tree.tim1));
  set("RCC.APB2TimFreq_Value", hz(tree.tim2));
  set("RCC.PLLCLKFreq_Value", hz(tree.pllP));
  set("RCC.PLLQCLKFreq_Value", hz(tree.pllQ));
  set("RCC.VCOInputFreq_Value", hz(tree.vcoIn));
  set("RCC.VCOOutputFreq_Value", hz(tree.vcoOut));
  if (c.i2s) {
    set("RCC.PLLI2SN", k.i2sN ?? RCC_DEFAULTS.PLLI2SN);
    set("RCC.PLLI2SR", k.i2sR ?? RCC_DEFAULTS.PLLI2SR);
    set("RCC.VCOI2SOutputFreq_Value", hz(tree.i2sVco));
    set("RCC.VcooutputI2S", hz(tree.i2s));
    set("RCC.I2SClocksFreq_Value", hz(tree.i2s));
  }
  if (c.usb || c.sdio) set("RCC.48MHZClocksFreq_Value", hz(tree.pllQ));
  set("RCC.FamilyName", "M");
  const rccParams = [...m.keys()].filter((x) => x.startsWith("RCC.") && x !== "RCC.IPParameters").map((x) => x.slice(4)).sort();
  set("RCC.IPParameters", rccParams.join(","));
  if (k.vos === 3) {
    set("PWR.PowerRegulatorVoltageScale", "PWR_REGULATOR_VOLTAGE_SCALE3");
    set("PWR.IPParameters", "PowerRegulatorVoltageScale");
  }

  // MCU and project.
  set("File.Version", 6);
  set("KeepUserPlacement", false);
  set("Mcu.CPN", MCU.cpn);
  set("Mcu.Family", MCU.family);
  set("Mcu.Name", MCU.name);
  set("Mcu.Package", MCU.package);
  set("Mcu.ThirdPartyNb", 0);
  set("Mcu.UserConstants", "");
  set("Mcu.UserName", MCU.userName);
  set("MxCube.Version", opts.cubeMxVersion ?? "6.12.0");
  set("MxDb.Version", "DB.6.0.120");
  set("ProjectManager.AskForMigrate", true);
  set("ProjectManager.BackupPrevious", false);
  set("ProjectManager.CompilerOptimize", 6);
  set("ProjectManager.ComputerToolchain", false);
  set("ProjectManager.CoupleFile", false);
  set("ProjectManager.CustomerFirmwarePackage", "");
  set("ProjectManager.DefaultFWLocation", true);
  set("ProjectManager.DeletePrevious", true);
  set("ProjectManager.DeviceId", MCU.userName);
  set("ProjectManager.FirmwarePackage", pack.firmwarePackage);
  set("ProjectManager.FreePins", false);
  set("ProjectManager.HalAssertFull", false);
  set("ProjectManager.HeapSize", "0x200");
  set("ProjectManager.KeepUserCode", true);
  set("ProjectManager.LastFirmware", true);
  set("ProjectManager.LibraryCopy", 1);
  set("ProjectManager.MainLocation", "Core/Src");
  set("ProjectManager.NoMain", false);
  set("ProjectManager.PreviousToolchain", "");
  set("ProjectManager.ProjectBuild", false);
  set("ProjectManager.ProjectFileName", `${c.projectName}.ioc`);
  set("ProjectManager.ProjectName", c.projectName);
  set("ProjectManager.ProjectStructure", "");
  set("ProjectManager.RegisterCallBack", "");
  set("ProjectManager.StackSize", "0x400");
  set("ProjectManager.TargetToolchain", "STM32CubeIDE");
  set("ProjectManager.ToolChainLocation", "");
  set("ProjectManager.UAScriptAfterPath", "");
  set("ProjectManager.UAScriptBeforePath", "");
  set("ProjectManager.UnderRoot", true);
  const fl = [`1-SystemClock_Config-RCC-false-HAL-false`, `2-MX_GPIO_Init-GPIO-false-HAL-true`, ...(c.dma ? [`3-MX_DMA_Init-DMA-false-HAL-true`] : []), ...ps.map((p, i) => `${i + (c.dma ? 4 : 3)}-${initName(p, c)}-${p}-false-HAL-true`)];
  set("ProjectManager.functionlistsort", fl.join(","));
  set("board", MCU.board);
  set("boardIOC", true);
  set("isbadioc", false);
  return writeProperties(m);
}

/** Pins of the config whose ADC channel is wrong for the pin (for tests). */
export const adcOk = (pin: string, ch: number) => adcChannel(pin) === ch;
