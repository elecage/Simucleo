// Configurations of the M36 tests: one per peripheral (plus the board
// defaults), for the code generation snapshots (m36.test.ts) and the builds
// with gcc and the in-browser toolchain (m36-toolchain.test.ts).
import { assignPin, bestPllI2s, defaultChannel, defaultEncoder, enablePeripheralWithPins, nucleoDefaults, setDma, setI2s, setSdio, setSignal, setTimChannel, setTimSync, setUsb, type CubeConfig } from "../src/cube/config.ts";

/** Configurations for the snapshots, one per peripheral (plus the board defaults). */
export function snapshotConfigs(): Record<string, CubeConfig> {
  const out: Record<string, CubeConfig> = {};
  out.nucleo = nucleoDefaults("nucleo");
  let c = nucleoDefaults("uart");
  c = assignPin(c, "PA9", "USART1_TX");
  c = assignPin(c, "PA10", "USART1_RX");
  c.usart.USART1 = { baud: 9600, wordLength: 9, parity: "even", stopBits: 2, direction: "tx_rx" };
  c = assignPin(c, "PC6", "USART6_TX");
  c = assignPin(c, "PC7", "USART6_RX");
  c.usart.USART6!.direction = "tx";
  c.nvic.USART1 = { enabled: true, preempt: 2, sub: 0 };
  c.nvic.USART2 = { enabled: true, preempt: 0, sub: 0 };
  out.uart = c;
  c = nucleoDefaults("i2c");
  c = assignPin(c, "PB8", "I2C1_SCL");
  c = assignPin(c, "PB9", "I2C1_SDA");
  c.i2c.I2C1 = { speed: 400000, duty: "16_9", ownAddress: 0 };
  c = assignPin(c, "PA8", "I2C3_SCL");
  c = assignPin(c, "PC9", "I2C3_SDA");
  c.nvic.I2C1_EV = { enabled: true, preempt: 1, sub: 0 };
  c.nvic.I2C1_ER = { enabled: true, preempt: 1, sub: 0 };
  out.i2c = c;
  c = nucleoDefaults("spi");
  c = assignPin(c, "PA5", "SPI1_SCK");
  c = assignPin(c, "PA6", "SPI1_MISO");
  c = assignPin(c, "PA7", "SPI1_MOSI");
  c.spi.SPI1 = { mode: "master", direction: "2lines", dataSize: 8, prescaler: 32, cpol: 1, cpha: 1, firstBit: "msb" };
  c = assignPin(c, "PB13", "SPI2_SCK");
  c = assignPin(c, "PB15", "SPI2_MOSI");
  c.spi.SPI2!.direction = "tx_only";
  c.spi.SPI2!.dataSize = 16;
  c = assignPin(c, "PB6", "GPIO_Output", "CS");
  c.pins.PB6.high = true;
  c.nvic.SPI1 = { enabled: true, preempt: 0, sub: 0 };
  out.spi = c;
  c = nucleoDefaults("tim");
  c = assignPin(c, "PA5", "TIM2_CH1", "LD2");
  c = assignPin(c, "PB3", "TIM2_CH2");
  c.tim.TIM2 = { ...c.tim.TIM2!, prescaler: 83, period: 999 };
  c.tim.TIM2.channels[0]!.pulse = 250;
  c.tim.TIM2.channels[1] = { mode: "pwm", pulse: 750, pwmMode: 2, polarity: "low" };
  c = assignPin(c, "PA8", "TIM1_CH1");
  c.tim.TIM1!.prescaler = 167;
  c.tim.TIM1!.period = 19999;
  c.tim.TIM1!.channels[0]!.pulse = 1500;
  c = assignPin(c, "PB8", "TIM10_CH1");
  c.tim.TIM10!.period = 4199;
  c.tim.TIM5 = { prescaler: 8399, period: 9999, counterMode: "up", autoReloadPreload: true, channels: [null, null, null, null] };
  c.tim.TIM3 = { prescaler: 0, period: 65535, counterMode: "center1", autoReloadPreload: false, channels: [null, null, null, null] };
  c.nvic.TIM5 = { enabled: true, preempt: 3, sub: 0 };
  c.nvic.TIM1_UP_TIM10 = { enabled: true, preempt: 2, sub: 0 };
  out.tim = c;
  // PA6 (TIM3, 1 kHz) counted by TIM2 on ETR (PA0) while TIM4 has its 100 ms
  // gate open; TIM1 counts TIM3's updates; a falling edge on TIM5_CH2 starts TIM5.
  c = nucleoDefaults("timsync");
  c = assignPin(c, "PA6", "TIM3_CH1");
  c.tim.TIM3 = { ...c.tim.TIM3!, prescaler: 83, period: 999, trgo: "update" };
  c.tim.TIM3.channels[0]!.pulse = 500;
  c = enablePeripheralWithPins(c, "TIM2");
  c = setTimSync(c, "TIM2", { etrClock: { edge: "rising", divider: 1 }, slave: { mode: "gated", trigger: "itr3", edge: "rising" } });
  c = enablePeripheralWithPins(c, "TIM4");
  c.tim.TIM4 = { ...c.tim.TIM4!, prescaler: 8399, period: 999, onePulse: true, trgo: "enable" };
  c = enablePeripheralWithPins(c, "TIM1");
  c = setTimSync(c, "TIM1", { slave: { mode: "external1", trigger: "itr2", edge: "rising" } });
  c = enablePeripheralWithPins(c, "TIM5");
  c = setTimSync(c, "TIM5", { slave: { mode: "trigger", trigger: "ti2fp2", edge: "falling" } });
  out.timsync = c;
  c = nucleoDefaults("adc");
  c = assignPin(c, "PA0", "ADC1_IN0");
  c = assignPin(c, "PA1", "ADC1_IN1", "POT");
  c = assignPin(c, "PC0", "ADC1_IN10");
  c.adc.ADC1 = { resolution: 10, scan: true, continuous: true, ranks: [{ channel: 10, sampling: 480 }, { channel: 0, sampling: 84 }, { channel: 1, sampling: 84 }], eocEachConversion: false };
  c.nvic.ADC = { enabled: true, preempt: 0, sub: 0 };
  out.adc = c;
  // An encoder on TIM3, PWM input on TIM2 (TI1 restarts the counter, CH1 takes
  // the period, CH2 the width), a toggling output and a bare interrupt on TIM4,
  // TIM1 with complementary outputs, dead time and a break input.
  c = nucleoDefaults("timmodes");
  c = enablePeripheralWithPins(c, "TIM3");
  c = setTimSync(c, "TIM3", { encoder: { ...defaultEncoder(), edge2: "falling", filter: 4 } });
  c = enablePeripheralWithPins(c, "TIM2");
  c.tim.TIM2!.prescaler = 83;
  c = setTimSync(c, "TIM2", { slave: { mode: "reset", trigger: "ti1fp1", edge: "rising", filter: 3 } });
  c = setTimChannel(c, "TIM2", 0, { ...defaultChannel(), mode: "ic", capture: { edge: "rising", divider: 1, filter: 3 } });
  c = setTimChannel(c, "TIM2", 1, { ...defaultChannel(), mode: "ic", capture: { edge: "falling", divider: 1, indirect: true } });
  c.nvic.TIM2 = { enabled: true, preempt: 1, sub: 0 };
  c = enablePeripheralWithPins(c, "TIM4");
  c.tim.TIM4 = { ...c.tim.TIM4!, prescaler: 8399, period: 99 };
  c = setTimChannel(c, "TIM4", 0, { ...defaultChannel(), mode: "oc", ocMode: "toggle", pulse: 50 });
  c = setTimChannel(c, "TIM4", 1, { ...defaultChannel(), mode: "oc", ocMode: "timing", pulse: 20 });
  c = assignPin(c, "PA8", "TIM1_CH1");
  c = assignPin(c, "PB13", "TIM1_CH1N");
  c = assignPin(c, "PB14", "TIM1_CH2N");
  c = assignPin(c, "PB12", "TIM1_BKIN");
  c.tim.TIM1 = { ...c.tim.TIM1!, period: 4199, deadTime: 84 };
  c.tim.TIM1.channels[0]!.pulse = 1000;
  c.nvic.TIM1_CC = { enabled: true, preempt: 2, sub: 0 };
  out.timmodes = c;
  // TIM3's updates start each scan (PA0 and the die temperature) and DMA
  // stores it; TIM4's start an injected conversion of PA1.
  c = nucleoDefaults("adctrig");
  c = assignPin(c, "PA0", "ADC1_IN0");
  c = assignPin(c, "PA1", "ADC1_IN1");
  c.adc.ADC1 = {
    resolution: 12, scan: true, continuous: false, eocEachConversion: false,
    ranks: [{ channel: 0, sampling: 84 }, { channel: 16, sampling: 480 }, { channel: 17, sampling: 480 }],
    trigger: { source: "T3_TRGO", edge: "rising" },
    injected: { ranks: [{ channel: 1, sampling: 15 }], trigger: { source: "T4_TRGO", edge: "rising" } },
  };
  for (const t of ["TIM3", "TIM4"] as const) {
    c = enablePeripheralWithPins(c, t);
    c.tim[t] = { ...c.tim[t]!, prescaler: 83, period: t === "TIM3" ? 999 : 249, trgo: "update" };
  }
  c = setDma(c, "ADC1", {});
  c.nvic.ADC = { enabled: true, preempt: 0, sub: 0 };
  out.adctrig = c;
  c = nucleoDefaults("dma");
  c = enablePeripheralWithPins(enablePeripheralWithPins(c, "I2C1"), "SPI2");
  c.spi.SPI2!.dataSize = 16;
  for (const r of ["USART2_RX", "USART2_TX", "I2C1_TX", "I2C1_RX", "SPI2_TX", "SPI2_RX"]) c = setDma(c, r, r === "USART2_RX" ? { priority: "high" } : {});
  for (const irq of ["USART2", "I2C1_EV", "I2C1_ER"]) c.nvic[irq] = { enabled: true, preempt: 1, sub: 0 };
  out.dma = c;
  c = nucleoDefaults("system");
  for (const p of ["CRC", "RTC", "IWDG", "WWDG"]) c = enablePeripheralWithPins(c, p);
  c.rtc = { ...c.rtc!, time: [23, 59, 58], date: [26, 12, 31], alarm: { hours: null, minutes: null, seconds: 0 }, wakeup: 1 };
  c.iwdg = { prescaler: 32, reload: 999 };
  for (const irq of ["RTC_WKUP", "RTC_Alarm", "WWDG"]) c.nvic[irq] = { enabled: true, preempt: 0, sub: 0 };
  out.system = c;
  c = nucleoDefaults("gpio");
  c = assignPin(c, "PB0", "GPIO_Output", "RELAY");
  c.pins.PB0.openDrain = true;
  c.pins.PB0.high = true;
  c = assignPin(c, "PB1", "GPIO_Output");
  c = assignPin(c, "PB2", "GPIO_Output");
  c.pins.PB2.speed = "high";
  c = assignPin(c, "PB5", "GPIO_Input", "KEY");
  c.pins.PB5.pull = "up";
  c = assignPin(c, "PA10", "GPXTI10", "D2_BTN");
  c.pins.PA10.edge = "both";
  c.pins.PA10.pull = "down";
  c = assignPin(c, "PB4", "GPXTI4");
  c = assignPin(c, "PC1", "GPIO_Analog");
  c.nvic.EXTI4 = { enabled: true, preempt: 4, sub: 0 };
  out.gpio = c;
  c = nucleoDefaults("clock");
  c.clock = { ...c.clock, pllSource: "HSE", pllM: 8, pllN: 336, pllP: 4, pllQ: 7, ahbDiv: 2, apb1Div: 1, apb2Div: 1, latency: 3 };
  out.clock = c;
  // A speaker on I2S3 (with a master clock, by DMA) and a microphone on I2S2.
  c = nucleoDefaults("i2s");
  c = setI2s(c, "I2S3", { freq: 48000 });
  c = setSignal(c, "I2S3_MCK", "PC7", true);
  c = setDma(c, "SPI3_TX", {});
  c = setI2s(c, "I2S2", { mode: "master_rx", format: "24b", freq: 16000 });
  c = setDma(c, "SPI2_RX", { priority: "high" });
  Object.assign(c.clock, bestPllI2s(c));
  c.nvic.SPI2 = { enabled: true, preempt: 1, sub: 0 };
  out.i2s = c;
  // Both directions at once, I2S2 clocking I2S3 (ext_SD pins, their DMA requests).
  c = nucleoDefaults("i2sduplex");
  c = setI2s(c, "I2S2", { fullDuplex: true, freq: 16000 });
  c = setI2s(c, "I2S3", { mode: "slave_rx", fullDuplex: true, freq: 16000 });
  for (const r of ["SPI2_TX", "I2S2_EXT_RX", "SPI3_RX", "I2S3_EXT_TX"]) c = setDma(c, r, { circular: false });
  Object.assign(c.clock, bestPllI2s(c));
  out.i2sduplex = c;
  c = setSdio(nucleoDefaults("sdio"), { bus: 4, clockDiv: 0 });
  for (const r of ["SDIO_RX", "SDIO_TX"]) c = setDma(c, r, {});
  c.nvic.SDIO = { enabled: true, preempt: 1, sub: 0 };
  out.sdio = c;
  c = enablePeripheralWithPins(nucleoDefaults("usbdevice"), "USB_OTG_FS");
  out.usbdevice = setSignal(c, "USB_OTG_FS_VBUS", "PA9", true);
  out.usbhost = setUsb(nucleoDefaults("usbhost"), { mode: "host" });
  return out;
}

