// Copy the built example firmware into public/examples/ with an index, so
// the site can offer them without a toolchain. Build them first, e.g.
//   make -C ../firmware/hal-blinky variants && make -C ../firmware/hal-uart-printf
//
//   --projects  print the firmware directories the examples come from (one
//               list for the workflows to build) and stop
//   --strict    fail when an example or one of its files to send is not
//               built (the deployed site would be without it; without the
//               flag it is only skipped, with a warning)
//
// An entry is [project, ELF, description] or [project, ELF, description,
// { files }]: `files` are attachments the page offers to send to the
// board (the console's XMODEM transfer, M37), each [project, file under
// its build/, description]. They are copied to public/examples/ and listed
// in the entry's `files` ({ file, description }).
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { APPS } from "./catalog-apps.mjs";
import { CATALOG } from "./catalog.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "firmware");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "examples");

const EXAMPLES = [
  ["hal-uart-printf", "hal-uart-printf.elf", "HAL: printf over the virtual COM port, upper-case echo of what you type"],
  ["hal-blinky", "hal-blinky.elf", "HAL: LD2 blinks every 500 ms; hold B1 for 100 ms"],
  ["hal-blinky", "hal-blinky-hse-bypass.elf", "HAL: same, clocked from the ST-LINK 8 MHz HSE (bypass)"],
  ["hal-blinky", "hal-blinky-hse-crystal.elf", "HAL: wrong HSE setting (no crystal on the Nucleo) → Error_Handler"],
  ["hal-button-exti", "hal-button-exti.elf", "HAL: B1 and a button on D2 raise EXTI interrupts; toggles LD2 and an LED on D7"],
  ["hal-pwm-led", "hal-pwm-led.elf", "HAL: TIM2/TIM3 PWM — LD2 breathes, RGB LED on D3/D5/D6 cycles colours"],
  ["hal-buzzer-melody", "hal-buzzer-melody.elf", "HAL: TIM1 PWM plays a melody on a passive buzzer on D8"],
  ["hal-adc-servo", "hal-adc-servo.elf", "HAL: ADC reads a potentiometer, LDR and TMP36; the pot steers a servo (TIM3 50 Hz), light sets a DC motor's speed"],
  ["hal-i2c-oled", "hal-i2c-oled.elf", "HAL: I2C bus with an SSD1306 OLED, DS3231 RTC and AHT20 — a clock and thermometer; B1 zeroes the seconds"],
  ["hal-i2c-oled-dma", "hal-i2c-oled-dma.elf", "HAL: I2C1 with DMA — SSD1306 frames and DS3231 reads while the CPU sleeps; B1 compares with polling"],
  ["hal-spi-slave", "hal-spi-slave.elf", "HAL: SPI1 (master) and SPI2 (slave, hardware NSS, interrupt) on one board, with CRC-8; B1 gives the slave a wrong polynomial"],
  ["hal-i2c-slave", "hal-i2c-slave.elf", "HAL: I2C3 as a register device at 0x42 (listen mode), read and written by I2C1 on the same board"],
  ["hal-i2c-interrupts", "hal-i2c-interrupts.elf", "HAL: DS3231 alarm on SQW and MPU-6050 data-ready INT with its FIFO; the MCU sleeps until a pin calls"],
  ["hal-spi-sd-logger", "hal-spi-sd-logger.elf", "HAL: SD card (SPI, FatFs) logs time-stamped temperature/humidity to LOG.CSV; SPI OLED; B1 prints the file"],
  ["hal-sdio-fatfs", "hal-sdio-fatfs.elf", "HAL: SD card on the 4-bit SD bus (SDIO at 24 MHz, DMA2, FatFs) — writes and reads 128 KiB and prints the speed; B1 measures again"],
  ["hal-i2s-speaker", "hal-i2s-speaker.elf", "HAL: a melody over I2S (48 kHz, circular DMA) on a MAX98357A amplifier; B1 starts and stops it"],
  ["hal-i2s-mic", "hal-i2s-mic.elf", "HAL: an I2S microphone (INMP441, 16 kHz, DMA) — prints the loudness in dB and the pitch"],
  ["hal-usb-cdc", "hal-usb-cdc.elf", "HAL: the MCU's USB as a device — a serial port (CDC-ACM) written on HAL_PCD; type led on, led off or time in the USB (PC) tab, B1 sends a line"],
  ["hal-usb-host-keyboard", "hal-usb-host-keyboard.elf", "HAL: the MCU as a USB host — enumerates a keyboard and prints what is typed in the USB keyboard tab"],
  ["hal-neopixel-dma", "hal-neopixel-dma.elf", "HAL: a rainbow on a 12-LED NeoPixel ring — TIM3 PWM at 800 kHz with DMA feeding the duty values; B1 changes brightness"],
  ["hal-dht-capture", "hal-dht-capture.elf", "HAL: DHT22 read with TIM2 input capture on both edges; B1 prints the pulse widths"],
  ["hal-timer-sync", "hal-timer-sync.elf", "HAL: timers linked together — TIM2 counts a signal on ETR while TIM4 gates it (frequency counter); a button starts a 500 ms one-pulse on TIM1; B1 changes the signal"],
  ["hal-adc-timer", "hal-adc-timer.elf", "HAL: ADC conversions started by TIM3's updates, stored by a circular DMA — exact 1/5/0.2 kHz sampling of a pot on A0; B1 steps the rate"],
  ["hal-adc-injected", "hal-adc-injected.elf", "HAL: injected ADC conversions triggered by TIM3 CC4 in the middle of a PWM pulse, next to regular ones that hit it by chance; a pot on A0 sets the duty"],
  ["hal-7seg-keypad", "hal-7seg-keypad.elf", "HAL: 4-digit 7-segment display multiplexed by a timer interrupt; digits typed on a 4×4 keypad"],
  ["hal-encoder-stepper-lcd", "hal-encoder-stepper-lcd.elf", "HAL: rotary encoder (TIM3 encoder mode) turns a stepper; 16×2 I2C LCD shows the angle and a thermistor's temperature"],
  ["hal-sonar-onewire", "hal-sonar-onewire.elf", "HAL: HC-SR04 distance by input capture and a DS18B20 over bit-banged 1-Wire with DWT delays"],
  ["hal-imu-matrix", "hal-imu-matrix.elf", "HAL: MPU-6050 tilt over I2C rolls a dot on a MAX7219 8×8 LED matrix driven by SPI1, a second matrix on its DOUT shows |a| — drag the sensor to tilt it, press Shake to shake it"],
  ["hal-ir-remote", "hal-ir-remote.elf", "HAL: NEC IR remote decoded with TIM2 input capture; prints each code and the repeat codes"],
  ["hal-onewire-multi", "hal-onewire-multi.elf", "HAL: three DS18B20 on one 1-Wire line — SEARCH ROM finds every ROM code, MATCH ROM reads each temperature; touch one to warm it"],
  ["hal-bluetooth-led", "hal-bluetooth-led.elf", "HAL: HC-05 Bluetooth module on USART1 (9600 baud) — commands from the phone (on, off, blink, status) switch LD2; see the Bluetooth tab"],
  ["hal-relay", "hal-relay.elf", "HAL: a button toggles a 5 V relay module that switches an LED on its own supply through COM–NO"],
  ["hal-servos-multi", "hal-servos-multi.elf", "HAL: three servos on TIM3 CH1/CH2 and TIM1 CH1, sweeping a third of a period apart"],
  ["hal-shift-register", "hal-shift-register.elf", "HAL: a 74HC595 shift register on SPI1 (SCK → SHCP, MOSI → DS, D10 → STCP latch) runs a Knight Rider on eight LEDs"],
  ["hal-shift-input", "hal-shift-input.elf", "HAL: a 74HC165 shift register on SPI1 (SCK → CP, Q7 → MISO, D10 → PL) reads four buttons and a board number wired to D4–D7 — eight inputs on three pins"],
  ["hal-tm1637-clock", "hal-tm1637-clock.elf", "HAL: TM1637 4-digit display bit-banged on D2/D3 with DWT delays — a minutes:seconds clock with a blinking colon, ACK checked; B1 changes the brightness"],
  ["hal-tm1637-keys", "hal-tm1637-keys.elf", "HAL: TM1637 module with six digits and 16 keys, bit-banged on D2/D3 — command 0x42 reads the key scan, the keys type a number into the display"],
  ["hal-joystick-oled", "hal-joystick-oled.elf", "HAL: KY-023 joystick on ADC1 (A0, A1) and D4 moves a dot on an SSD1306 OLED — drag the stick, click it to press"],
  ["hal-pir-alarm", "hal-pir-alarm.elf", "HAL: HC-SR501 PIR on D7 (EXTI) lights an LED on D6 and logs motion — drag the person through the sensor's view"],
  ["hal-bmp280", "hal-bmp280.elf", "HAL: BMP280 on I2C1 — trimming registers, forced measurements and the Bosch compensation code print temperature, pressure and altitude"],
  ["hal-bme280", "hal-bme280.elf", "HAL: BME280 on SPI1 (CSB on D10) in normal mode — humidity as well as temperature and pressure with the Bosch compensation code; B1 switches the IIR filter"],
  ["hal-rfid-rc522", "hal-rfid-rc522.elf", "HAL: RC522 RFID reader on SPI1 — REQA, anticollision and SELECT print the UID of the card dragged onto the antenna; the key fob is allowed (green LED, a visit counter written to block 5), other cards are denied (red LED); MIFARE Classic block 4 and Ultralight pages read"],
  ["hal-tft-st7735", "hal-tft-st7735.elf", "HAL: a 1.8\" ST7735S colour TFT on SPI1 — init sequence, colour bars, text, a counter and a bouncing box drawn with CASET/RASET/RAMWR; B1 inverts the colours"],
  ["hal-thermocouple", "hal-thermocouple.elf", "HAL: K-type thermocouples — a MAX6675 and a MAX31855K on SPI1 receive-only (B1: bit-banged), °C and faults every 250 ms, a heater LED with hysteresis; heat the probe with the lighter, unplug it"],
  ["hal-can-mcp2515", "hal-can-mcp2515.elf", "HAL: two MCP2515 CAN modules on SPI1 (CS D10/D9) on one bus — node A sends a counter frame every 100 ms, node B an extended frame; received frames are printed; B1 puts node B at another bit rate (no ACK, TEC climbs)"],
  ["hal-neopixel-chain", "hal-neopixel-chain.elf", "HAL: a 12-LED NeoPixel ring with an 8-LED strip on its DOUT, one 20-LED frame by TIM3 PWM + DMA"],
  ["hal-stepper-a4988", "hal-stepper-a4988.elf", "HAL: NEMA17 stepper on an A4988 — TIM2 PWM STEP pulses with an acceleration ramp, 1/8 steps, back and forth one revolution; B1 switches the driver off so the shaft turns by hand"],
  ["hal-stepper-l298n", "hal-stepper-l298n.elf", "HAL: NEMA17 stepper on an L298N H-bridge — the half-step sequence on IN1–IN4 from a TIM4 interrupt, ENA/ENB 80 % PWM"],
  ["hal-esc-bldc", "hal-esc-bldc.elf", "HAL: brushless motor on a hobby ESC — 50 Hz servo pulses, arming at minimum throttle, then a pot on A0 sets the throttle; B1 cuts the signal (failsafe)"],
  ["hal-bldc-hall", "hal-bldc-hall.elf", "HAL: BLDC with hall sensors — EXTI on the halls commutates a 3-phase bridge six-step; B1 swaps two halls (wrong commutation: it stalls)"],
  ["hal-bldc-pwm", "hal-bldc-pwm.elf", "HAL: BLDC on TIM1 complementary PWM — CH1–CH3 and CH1N–CH3N with 500 ns dead time, six-step by COM events from the hall interrupts, a pot on A0 sets the duty; B1 breaks (EGR.BG) and resumes"],
  ["hal-bldc-hall-timer", "hal-bldc-hall-timer.elf", "HAL: BLDC with the timer hall interface — TIM2 (TI1S) times the sectors and its TRGO makes TIM1's COM event (CCUS); pot on A1 sets the duty"],
  ["hal-bldc-sensorless", "hal-bldc-sensorless.elf", "HAL: sensorless BLDC — TIM1 center-aligned complementary PWM (RCR 1: one update per period at its centre) samples the floating phase against a virtual neutral on the ADC; align, open-loop ramp, then commutation 30° after each back-EMF zero crossing (TIM2); a pot on A0 sets the duty"],
  ["hal-swv-trace", "hal-swv-trace.elf", "HAL: SWV — printf over ITM port 0, the loop count on port 1, a triangle-wave variable for data trace, TIM2 at 1 kHz and a slow filter() for the profile; see the SWV tab"],
  ["hal-rtc-calendar", "hal-rtc-calendar.elf", "HAL: the chip's RTC on the LSE — calendar kept over a reset by a backup register, wake-up timer, alarm A; B1 takes a timestamp"],
  ["hal-low-power", "hal-low-power.elf", "HAL: Stop mode woken by the RTC or B1, then Standby mode, which starts the program anew"],
  ["hal-wwdg", "hal-wwdg.elf", "HAL: window watchdog — B1 makes a refresh too late or too early; the early wake-up interrupt saves a record with its CRC-32"],
  ["freertos-two-tasks", "freertos-two-tasks.elf", "FreeRTOS (CMSIS-RTOS v2): Blink, Count and Button threads; B1 releases a semaphore — see the RTOS tab"],
  ["freertos-queue-uart", "freertos-queue-uart.elf", "FreeRTOS: UART RX ISR → queue → echo task; sensor → queue → logger with heap/stack stats"],
  ["lesson-led-on", "lesson-led-on.elf", "Lesson: D7 driven high once — the first GPIO output lights an LED"],
  ["lesson-button-poll", "lesson-button-poll.elf", "Lesson: a button on D2 (internal pull-up) read every 10 ms; the LED on D7 follows it"],
  ["lesson-knight-rider", "lesson-knight-rider.elf", "Lesson: a Knight Rider light over four LEDs on D2–D5 from a table of pins"],
  ["lesson-timer-irq", "lesson-timer-irq.elf", "Lesson: a 1 ms TIM2 interrupt toggles D7 every 100 ms and LD2 every second; D6 from HAL_Delay drifts"],
  ["lesson-ldr-nightlight", "lesson-ldr-nightlight.elf", "Lesson: an LDR on A1 sets the PWM brightness of an LED on D6 — a night light"],
  ["lesson-joystick-servos", "lesson-joystick-servos.elf", "Lesson: a joystick on A0/A1 steers a pan servo on D5 and a tilt servo on D9"],
  ["lesson-uart-cmd", "lesson-uart-cmd.elf", "Lesson: a command line on the virtual COM port — help, led on/off, blink <ms>, status"],
  ["lesson-sleep-wfi", "lesson-sleep-wfi.elf", "Lesson: sleep with WFI between TIM2 interrupts vs busy-waiting (B1), with the share of time asleep"],
  ["lesson-scope-mystery", "lesson-scope-mystery.elf", "Lesson: mystery PWM signals on D3/D5/D6/D9 and a secret UART line on D8 to find with the scope"],
  ["lesson-debug-average", "lesson-debug-average.elf", "Lesson: a smoothed pot reading should switch an LED on D7 — find the bug with the debugger"],
  ["lesson-thermostat", "lesson-thermostat.elf", "Lesson project: AHT20 thermostat with hysteresis switching a heater relay on D7, OLED display, B1 set point"],
  ["lesson-parking", "lesson-parking.elf", "Lesson project: HC-SR04 parking sensor — green/yellow/red LEDs on D4–D6 and a beeping buzzer on D8"],
  ["lesson-digital-clock", "lesson-digital-clock.elf", "Lesson project: DS3231 time on a TM1637 display, D4 sets the hour and B1 the minute"],
  [
    "hal-bootloader",
    "hal-bootloader.elf",
    "HAL: a bootloader on the virtual COM port — 'u' receives a new application over XMODEM, erases and programs flash, verifies it and jumps to it; two image slots, the independent watchdog rolls back an image that does not start properly; send the images from the console, watch the FLASH tab",
    {
      files: [
        ["iap-app", "iap-app-v1.bin", "Application image v1"],
        ["iap-app", "iap-app-v2.bin", "Application image v2"],
        ["iap-app", "iap-app-bad.bin", "A bad application image: the watchdog resets it and the bootloader rolls back to the previous one"],
      ],
    },
  ],
  ["bare-blinky", "bare-blinky.elf", "Bare metal: toggle PA5 with register writes"],
  // The application examples: described in catalog-apps.mjs.
  ...Object.entries(APPS).map(([name, a]) => [name, `${name}.elf`, `Application: ${a.en.summary}`]),
];

/** Every firmware directory the examples and their files to send come from. */
function projectDirs() {
  return EXAMPLES.flatMap(([p, , , opt]) => [p, ...(opt?.files ?? []).map(([fp]) => fp)]);
}

const args = process.argv.slice(2);
if (args.includes("--projects")) {
  // (With the projects the files to send come from.)
  console.log([...new Set(projectDirs())].join(" "));
  process.exit(0);
}
const strict = args.includes("--strict");

/**
 * M33: an example the code editor can start from — a HAL project of the
 * shared template (hal-common; what it takes from elsewhere, the font and
 * FatFs, is in the prebuilt library) built with its default settings.
 * Its own files become the editable copy.
 */
function editable(project, file) {
  // Those that are not: their own start-up, less flash, another clock.
  if (project === "bare-blinky") return { template: "bare", main: "bare-blinky/main.c", more: ["bare-blinky/startup.c"] };
  if (project === "hal-bootloader") return { template: "boot", main: "hal-bootloader/main.c", more: ["hal-bootloader/bootmeta.c", "hal-bootloader/bootmeta.h"] };
  const clock = /^hal-blinky-(hse-\w+)\.elf$/.exec(file)?.[1].toUpperCase().replace("-", "_");
  if (clock) return { template: "hal", main: "hal-blinky/main.c", more: [clockVariant(file.replace(".elf", ""), clock)] };
  const mk = join(root, project, "Makefile");
  if (file !== `${project}.elf` || !existsSync(mk)) return null;
  const text = readFileSync(mk, "utf8");
  const by = /^include \.\.\/(hal-common\/hal|freertos-common\/freertos)\.mk$/m.exec(text);
  if (!by) return null;
  if (/^LDSCRIPT\b/m.test(text)) return null; // linked its own way
  const srcs = /^SRCS\s*:=\s*(.*)$/m.exec(text)?.[1].trim().split(/\s+/) ?? [];
  const own = srcs.filter((s) => /^\w+\.c$/.test(s));
  const prebuilt = ["../hal-common/Src/font5x7.c", "$(FATFS)/ff.c"];
  if (!own.includes("main.c") || !srcs.every((s) => own.includes(s) || prebuilt.includes(s))) return null;
  // (ffconf.h is FatFs's, which is built already.)
  const more = [...own.filter((s) => s !== "main.c"), ...readdirSync(join(root, project)).filter((f) => f.endsWith(".h") && f !== "ffconf.h")];
  return { template: by[1].startsWith("hal") ? "hal" : "rtos", main: `${project}/main.c`, ...(more.length ? { more: more.map((f) => `${project}/${f}`) } : {}) };
}

/** hal-common's clock_config.c with the clock the Makefile picks by -D (made with the other sources). */
const variants = [];
function clockVariant(name, clock) {
  const path = `${name}/clock_config.c`;
  const text = readFileSync(join(root, "hal-common", "Src", "clock_config.c"), "utf8");
  variants.push([path, text.replace('#include "main.h"', `#define CLOCK_${clock}\n#include "main.h"`)]);
  return path;
}

/** Try-its (by index) that need what only the PC screen has: editing code of several files. */
const CODE = /코드 탭|코드에서/;
const pcOnly = (entry) => (entry.ko?.tryIt ?? []).flatMap((s, i) => (CODE.test(s) && !entry.code ? [i] : []));
/** Those that look at one of the tabs the phone screen has together as "보드 속". */
const INSIDE = /(레지스터|SFR|메모리|FLASH|SWV|RTOS) 탭/;
const inside = (entry) => (entry.ko?.tryIt ?? []).flatMap((s, i) => (INSIDE.test(s) ? [i] : []));

/** Does the example read the board's button B1 (PC13)? The phone screen leaves out one that does nothing. */
function usesB1(project) {
  const files = (dir) =>
    !existsSync(dir)
      ? []
      : readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
          d.isDirectory() ? (d.name === "build" ? [] : files(join(dir, d.name))) : /\.[ch]$/i.test(d.name) ? [join(dir, d.name)] : [],
        );
  const code = files(join(root, project)).map((f) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, ""));
  return !code.length || code.some((c) => /\bBUTTON\b|PIN_13\b|\bB1|EXTI15_10|GPIOC\b/.test(c));
}

mkdirSync(out, { recursive: true });
const index = [];
const missing = [];
for (const [project, file, description, opt] of EXAMPLES) {
  const src = join(root, project, "build", file);
  if (!existsSync(src)) {
    console.warn(`skip ${file}: not built (${src})`);
    missing.push(file);
    continue;
  }
  copyFileSync(src, join(out, file));
  const name = file.replace(/\.elf$/, "");
  // Category, level, titles and hints of the example window (scripts/catalog.mjs).
  const entry = { name, file, description, ...CATALOG[name] };
  const code = editable(project, file);
  if (code) entry.code = code;
  const pc = pcOnly(entry);
  if (pc.length) entry.pcOnly = pc;
  const seen = inside(entry);
  if (seen.length) entry.inside = seen;
  if (!usesB1(project)) entry.b1 = false;
  // A project with the wiring the firmware expects (web/examples/<name>.simucleo.json).
  const projectFile = `${entry.name}.simucleo.json`;
  const projectSrc = join(dirname(fileURLToPath(import.meta.url)), "..", "examples", projectFile);
  if (existsSync(projectSrc)) {
    copyFileSync(projectSrc, join(out, projectFile));
    entry.project = projectFile;
  }
  // Files to send to the board (XMODEM); a missing one is left out.
  const files = [];
  for (const [fproject, f, fdescription] of opt?.files ?? []) {
    const fsrc = join(root, fproject, "build", f);
    if (!existsSync(fsrc)) {
      console.warn(`warning: ${file}: file to send ${f} not built (${fsrc})`);
      missing.push(f);
      continue;
    }
    copyFileSync(fsrc, join(out, f));
    files.push({ file: f, description: fdescription });
  }
  if (files.length) entry.files = files;
  index.push(entry);
}
writeFileSync(join(out, "index.json"), JSON.stringify(index, null, 2) + "\n");
// Finished lesson circuits (`finished` in web/lessons/*.json) that belong to no example.
const solutions = join(dirname(fileURLToPath(import.meta.url)), "..", "e2e", "solutions");
for (const f of readdirSync(solutions)) copyFileSync(join(solutions, f), join(out, f));

// The examples' own sources (not the vendored libraries), for the source
// view: public/examples/src/<path under firmware/> and a list of them.
const sources = [];
const srcOut = join(out, "src");
function copySources(rel) {
  const dir = join(root, rel);
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const r = `${rel}/${name}`;
    const full = join(root, r);
    if (statSync(full).isDirectory()) {
      if (name !== "build") copySources(r);
    } else if (/\.(c|h|s)$/i.test(name)) {
      mkdirSync(dirname(join(srcOut, r)), { recursive: true });
      copyFileSync(full, join(srcOut, r));
      sources.push(r);
    }
  }
}
// With the libraries the examples are built from (HAL drivers, FreeRTOS,
// FatFs, CMSIS core): a stop inside HAL_Delay or a FreeRTOS call shows
// that code, as CubeIDE does, instead of "no source".
const LIBRARIES = ["vendor/stm32f4xx_hal_driver/Src", "vendor/freertos", "vendor/fatfs", "vendor/CMSIS/Include", "vendor/CMSIS/RTOS2/Include"];
for (const project of new Set([...projectDirs(), "hal-common", "freertos-common", ...LIBRARIES])) copySources(project);
// (Their licences go with them, next to the sources.)
for (const l of ["vendor/stm32f4xx_hal_driver/LICENSE.md", "vendor/freertos/LICENSE.md", "vendor/fatfs/LICENSE.md", "vendor/CMSIS/LICENSE.txt"]) {
  if (!existsSync(join(root, l))) continue;
  mkdirSync(dirname(join(srcOut, l)), { recursive: true });
  copyFileSync(join(root, l), join(srcOut, l));
}
for (const [path, text] of variants) {
  mkdirSync(dirname(join(srcOut, path)), { recursive: true });
  writeFileSync(join(srcOut, path), text);
}
writeFileSync(join(out, "sources.json"), JSON.stringify(sources.sort()) + "\n");
console.log(`${sources.length} source files → public/examples/src`);
console.log(`${index.length} examples → public/examples (${index.filter((e) => e.code).length} editable in the code tab)`);
if (strict && missing.length) {
  console.error(`--strict: ${missing.length} example(s) or file(s) not built: ${missing.join(" ")}`);
  process.exit(1);
}
