import { breadboardHalf } from "./breadboard";
import { buzzerActive, buzzerPassive, led5mm, resistor, rgbLed, tactSwitch, tactSwitch6mm } from "./basic";
import { nucleoF401re, nucleoSignal } from "./nucleo";
import { dcMotor, ldr, potentiometer, servo, tempSensor } from "./analog";
import { aht20, oledI2c, oledSpi, rtc, sdCard, sdSocket } from "./bus";
import { dht, neopixelMatrix, neopixelRing, neopixelStrip } from "./timing";
import { ds18b20, keypad, lcdI2c, rotaryEncoder, sevenSegment, sevenSegment4, stepper, thermistor, ultrasonic } from "./more";
import { irReceiver, max7219, mpu6050 } from "./tier6";
import { hc05, relay } from "./tier7";
import { bme280, bmp280, hc165, hc595, joystick, pir, tm1637, tm1637Keys } from "./tier8";
import { rfidRc522 } from "./rfid";
import { canMcp2515 } from "./can";
import { a4988, battery, bldcHall, bldcSensorless, bridge3ph, escBldc, l298n, stepperNema17 } from "./tier9";
import { tftIli9341, tftSt7735 } from "./tft";
import { max31855, max6675 } from "./thermocouple";
import { TIER10 } from "./tier10";
import { usbKeyboard, usbPc } from "./usb";
import { i2sAmp, i2sMic } from "./audio";
import type { PartDef } from "./types";

export const PARTS: PartDef[] = [nucleoF401re, breadboardHalf, led5mm, rgbLed, resistor, tactSwitch, buzzerActive, buzzerPassive,
  potentiometer, ldr, tempSensor, servo, dcMotor, oledI2c, oledSpi, rtc, aht20, sdCard, sdSocket, usbPc, usbKeyboard, i2sAmp, i2sMic, neopixelStrip, neopixelRing, neopixelMatrix, dht,
  sevenSegment, sevenSegment4, lcdI2c, keypad, rotaryEncoder, thermistor, ultrasonic, ds18b20, stepper,
  mpu6050, max7219, irReceiver, hc05, relay, hc595, hc165, tm1637, tm1637Keys, joystick, pir, bmp280, bme280,
  battery, stepperNema17, a4988, l298n, escBldc, bldcHall, bldcSensorless, bridge3ph, rfidRc522,
  tftSt7735, tftIli9341, max6675, max31855, canMcp2515, ...TIER10];

/** (With the one that is only drawn on the table: it is not offered as a part.) */
export const PART_BY_KIND: Record<string, PartDef> = Object.fromEntries([...PARTS, tactSwitch6mm].map((p) => [p.kind, p]));

/** Internal buses of every part kind, in the shape the Rust core expects. */
export function busCatalog(): Record<string, string[][]> {
  return Object.fromEntries(Object.values(PART_BY_KIND).filter((p) => p.buses).map((p) => [p.kind, p.buses!]));
}

/** Board pin id → MCU/board signal (`D13` → `PA5`), for the simulator. */
export function boardSignals(): Record<string, string> {
  // NC pins stay separate (each keeps its own id).
  return Object.fromEntries(
    nucleoF401re.pins.map((p) => [p.id, nucleoSignal(p.id)!] as const).filter(([, s]) => s !== "NC"),
  );
}
