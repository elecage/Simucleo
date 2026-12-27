// Every English dictionary (M34), merged. A key may appear in more than one
// group only with the same English (test/i18n.test.ts checks).
import { APP } from "./app.ts";
import { CAN } from "./can.ts";
import { CODE } from "./code.ts";
import { CUBE } from "./cube.ts";
import { DATA } from "./data.ts";
import { FLASH } from "./flash.ts";
import { HELP } from "./help.ts";
import { LESSONS } from "./lessons.ts";
import { PARTS } from "./parts.ts";
import { CLASSES } from "./classes.ts";
import { PHONE } from "./phone.ts";
import { PHONECHECK } from "./phonecheck.ts";
import { REAL } from "./real.ts";
import { RFID } from "./rfid.ts";
import { RUN } from "./run.ts";
import { SFR } from "./sfr.ts";
import { TFT } from "./tft.ts";
import { TIER10 } from "./tier10.ts";
import { THERMOCOUPLE } from "./thermocouple.ts";
import { WARNINGS } from "./warnings.ts";

export const GROUPS: Record<string, Record<string, string>> = { APP, CAN, CLASSES, CODE, CUBE, DATA, FLASH, HELP, LESSONS, PARTS, PHONE, PHONECHECK, REAL, RFID, RUN, SFR, TFT, THERMOCOUPLE, TIER10, WARNINGS };
export const EN: Record<string, string> = Object.assign({}, ...Object.values(GROUPS));
