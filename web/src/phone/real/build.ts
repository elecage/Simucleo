// From a circuit to the real thing: what to get, what to plug in where and in
// which order, and what to look at before the power goes on. Made from the
// project's own data, so it can say nothing the drawing does not.
// Tested on every example in test/real.test.ts.
import type { PinRef, PlacedPart, Project, WireModel } from "../../editor/model";
import { pinKey } from "../../editor/model";
import { projectNets } from "../../editor/nets";
import { COLOR_NAME } from "../../editor/PropField";
import { t } from "../../i18n";
import { PART_BY_KIND } from "../../parts";
import { breadboardHalf } from "../../parts/breadboard";
import { nucleoF401re, nucleoSignal } from "../../parts/nucleo";
import { colorCode, formatOhms, parseOhms, type BandCount } from "../../parts/ohms";
import { holeName, nameOf, pinName } from "../lessons";
import { REAL } from "./parts";
import { holeAt, isBreadboard, legHoles } from "./table";

type Circuit = Pick<Project, "parts" | "wires">;
const BOARD = nucleoF401re.kind;

// ---------------------------------------------------------------- names

/** A colour as people call it; null: one without a name here. */
const WIRE_NAME: [hex: string, name: string][] = [
  ["#e53935", t("빨강")], ["#1e88e5", t("파랑")], ["#43a047", t("초록")], ["#fdd835", t("노랑")], ["#fb8c00", t("주황")],
  ["#8e24aa", t("보라")], ["#212121", t("검정")], ["#00acc1", t("청록")], ["#6d4c41", t("갈색")], ["#757575", t("회색")], ["#ec407a", t("분홍")], ["#fafafa", t("흰색")],
];
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
export function wireColorName(hex: string): string | null {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) return null;
  const c = rgb(hex);
  const far = (h: string) => Math.hypot(...rgb(h).map((v, i) => v - c[i]));
  return [...WIRE_NAME].sort((a, b) => far(a[0]) - far(b[0]))[0][1];
}

const ohmsOf = (p: PlacedPart) => {
  const r = parseOhms(p.props.ohms);
  if (!r || p.kind !== "resistor") return r ? formatOhms(r) : null;
  const code = colorCode(r, (Number(p.props.bands) || 4) as BandCount, p.props.tolerance === undefined ? undefined : String(p.props.tolerance));
  return `${formatOhms(r)} (${code.colors.map((c) => COLOR_NAME[c] ?? c).join("-")})`;
};
/** What one asks for in a shop: "LED 5mm 빨강", "저항 330 Ω (…)". `buying`: with the kind that is told from others only when it is bought. */
export function shopName(p: PlacedPart, buying = false): string {
  const more = [
    p.props.color !== undefined && (COLOR_NAME[String(p.props.color)] ?? String(p.props.color)),
    p.props.ohms !== undefined && ohmsOf(p),
    p.props.model !== undefined && String(p.props.model),
    p.kind === "battery" && `${p.props.voltage} V`,
    buying && p.props.common !== undefined && (p.props.common === "anode" ? t("공통 애노드(+)") : t("공통 캐소드(−)")),
    buying && p.kind === "relay" && (p.props.trigger === "high" ? t("· High에 켜지는 것") : t("· Low에 켜지는 것")),
    p.kind.startsWith("neopixel") && t("LED {n}개", { n: Number(p.props.count) }),
  ].filter(Boolean);
  return [nameOf(p.kind), ...more].join(" ");
}

/** The part among the others: numbered where its name fits more than one. */
export function partNames(parts: PlacedPart[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of parts) {
    const same = parts.filter((q) => shopName(q) === shopName(p)).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
    out.set(p.id, same.length > 1 ? `${shopName(p)} ${same.indexOf(p) + 1}` : shopName(p));
  }
  return out;
}

const GND_PLACE: Record<string, string> = {
  GND_D: t("보드의 GND (D13 옆)"),
  GND_P1: t("보드의 GND (5V 옆)"),
  GND_P2: t("보드의 GND (VIN 옆)"),
};
/** Where on the board a pin is, as it is printed there. */
export function boardPlace(pin: string): string {
  if (GND_PLACE[pin]) return GND_PLACE[pin];
  const morpho = /^(CN\d+)_(\d+)$/.exec(pin);
  if (morpho) return t("보드 바깥쪽 {cn}의 {n}번 핀 ({signal})", { cn: morpho[1], n: Number(morpho[2]), signal: nucleoSignal(pin) ?? "" });
  return t("보드의 {pin}", { pin: pin.replace(/_.*/, "") });
}

const SWITCH_LEG: Record<string, string> = { "1a": t("왼쪽 위 다리"), "1b": t("왼쪽 아래 다리"), "2a": t("오른쪽 위 다리"), "2b": t("오른쪽 아래 다리") };
/** A part's pin as it is printed there: the second GND is a GND too. */
export function pinWord(kind: string, pin: string): string {
  if (kind === "tact-switch-6mm") return SWITCH_LEG[pin];
  const first = PART_BY_KIND[kind]?.buses?.find((b) => b.includes(pin))?.[0];
  return first && pin.startsWith(first) ? first : pin;
}

/** Any end of a wire, in words. */
export function placeName(r: PinRef, parts: PlacedPart[], names = partNames(parts)): string {
  const kind = parts.find((p) => p.id === r.part)?.kind;
  if (kind === BOARD) return boardPlace(r.pin);
  if (isBreadboard(kind)) {
    const boards = parts.filter((p) => isBreadboard(p.kind));
    return boards.length > 1 ? `${boards.findIndex((p) => p.id === r.part) + 1}: ${holeName(r.pin)}` : holeName(r.pin);
  }
  return `${names.get(r.part) ?? r.part} · ${pinWord(kind ?? "", r.pin)}`;
}

// ---------------------------------------------------------------- the steps

export interface Leg {
  /** Of the breadboard. */
  at: string;
  pin: string;
  hole: string;
}
export type Step =
  | { key: string; kind: "place"; part: PlacedPart; name: string; legs: Leg[]; turn?: string; add?: string }
  | { key: string; kind: "stand"; part: PlacedPart; name: string; note?: string; turn?: string; add?: string }
  | {
      key: string;
      kind: "wire";
      wire: WireModel;
      color: string | null;
      /** Where its ends go; not where they are drawn where something is there already (`full` says so). */
      from: string;
      to: string;
      /** From the board: the power comes last. */
      power: boolean;
      full?: string;
      /** To know before it is plugged in. */
      note?: string;
    }
  /** Look at it all, before the battery's + is plugged in. */
  | { key: string; kind: "check" };

const POWER = new Set(["3V3", "5V", "VIN", "E5V", "U5V", "VDD", "AVDD", "IOREF", "VBAT"]);

/** Where each part's legs are in breadboards. */
const legsOf = (p: PlacedPart, parts: PlacedPart[]): Leg[] =>
  (PART_BY_KIND[p.kind]?.pins ?? []).flatMap((pin) => {
    const hole = holeAt(p, pin.id, parts);
    return hole ? [{ at: pinKey(hole), pin: pinWord(p.kind, pin.id), hole: placeName(hole, parts) }] : [];
  });

/** The breadboard that is needed only to bring wires together. */
const EXTRA = "~extra";

interface Plan {
  steps: Step[];
  /** The kinds of the jumpers' ends, those that join rows and pins with them. */
  jumpers: End[][];
  /** A breadboard more than drawn. */
  extra: boolean;
}

/**
 * In the order of a careful hand: parts, wires on the breadboard, signals,
 * GND, the board's supply, and a battery's + when all has been looked at.
 * The drawing lets wires meet at one pin; a real hole or pin takes one, and
 * the next one goes to another hole of the same row.
 */
function planOf(c: Circuit): Plan {
  const parts: PlacedPart[] = [...c.parts, { id: EXTRA, kind: breadboardHalf.kind, x: 1e6, y: 0, props: {} }];
  const said = (r: PinRef) => placeName(r, r.part === EXTRA ? parts : c.parts, names);
  const names = partNames(c.parts);
  const kindOf = (id: string) => parts.find((p) => p.id === id)?.kind;
  const things = c.parts.filter((p) => p.kind !== BOARD && !isBreadboard(p.kind) && PART_BY_KIND[p.kind]).sort((a, b) => a.x - b.x || a.y - b.y);
  // (Alike ones by their numbers: 1 before 2.)
  const order = things.map((p) => {
    const alike = things.filter((q) => shopName(q) === shopName(p));
    return [...alike].sort((a, b) => names.get(a.id)!.localeCompare(names.get(b.id)!, "ko", { numeric: true }))[alike.indexOf(p)];
  });
  const placed: Step[] = [];
  const standing: Step[] = [];
  const added = new Set<string>();
  for (const part of order) {
    const legs = legsOf(part, c.parts);
    const name = names.get(part.id)!;
    const real = REAL[part.kind];
    const add = real?.add && !(real.add.once && added.has(part.kind)) && !hasPullUp(c, part) ? real.add.say : undefined;
    added.add(part.kind);
    if (legs.length) placed.push({ key: `place:${part.id}:${part.kind}:${legs.map((l) => `${l.pin}=${l.at}`).join()}`, kind: "place", part, name, legs, turn: real?.turn, add });
    else standing.push({ key: `stand:${part.id}:${part.kind}`, kind: "stand", part, name, note: real?.note, turn: real?.turn, add });
  }

  const signals = (w: WireModel) => [w.a, w.b].filter((r) => kindOf(r.part) === BOARD).map((r) => nucleoSignal(r.pin) ?? "");
  const battery = (w: WireModel, pin: string) => [w.a, w.b].some((r) => kindOf(r.part) === "battery" && r.pin === pin);
  const rank = (w: WireModel) => {
    const s = signals(w);
    if (battery(w, "+")) return 6;
    if (s.some((x) => POWER.has(x))) return 5;
    if (s.includes("GND") || battery(w, "-")) return 4;
    if (s.length) return 3;
    return [w.a, w.b].every((r) => isBreadboard(kindOf(r.part))) ? 1 : 2;
  };
  const sorted = c.wires
    .filter((w) => kindOf(w.a.part) && kindOf(w.b.part))
    .map((w, i) => ({ w, i, r: rank(w) }))
    .sort((x, y) => x.r - y.r || x.i - y.i);

  // ---- a second wire at one place
  const legs = new Set(legHoles(c.parts).keys());
  /** Holes that are or will be used: none of them is given to another wire. */
  const wanted = new Set([...legs, ...sorted.flatMap(({ w }) => [pinKey(w.a), pinKey(w.b)])]);
  /** Places with a wire (and where that wire's other end is) or a leg in them. */
  const used = new Map<string, PinRef | null>([...legs].map((k) => [k, null]));
  /** The row where a pin's wires are brought together. */
  const joints = new Map<string, string[]>();
  const stripOf = (r: PinRef) => (PART_BY_KIND[kindOf(r.part)!].buses ?? []).find((b) => b.includes(r.pin))!.map((pin) => pinKey({ part: r.part, pin }));
  const refOf = (key: string): PinRef => ({ part: key.slice(0, key.indexOf(":")), pin: key.slice(key.indexOf(":") + 1) });
  const take = (strip: string[], near?: PinRef): PinRef | null => {
    const at = near ? strip.indexOf(pinKey(near)) : 0;
    const free = strip.filter((k) => !wanted.has(k)).sort((x, y) => Math.abs(strip.indexOf(x) - at) - Math.abs(strip.indexOf(y) - at))[0];
    if (!free) return null;
    wanted.add(free);
    return refOf(free);
  };
  let extra = false;
  /** An empty row: a rail for a supply or GND, a short one for a signal. */
  const emptyStrip = (r: PinRef): string[] => {
    const s = kindOf(r.part) === BOARD ? (nucleoSignal(r.pin) ?? "") : "";
    const rail = POWER.has(s) ? "p" : s === "GND" ? "n" : null;
    const strips = (id: string) => (PART_BY_KIND[kindOf(id)!].buses ?? []).map((b) => b.map((pin) => pinKey({ part: id, pin })));
    const long = (keys: string[]) => /:[tb][pn]\d+$/.test(keys[0]);
    const fits = (keys: string[]) => keys.every((k) => !wanted.has(k)) && (rail ? keys[0].includes(`:t${rail}`) || keys[0].includes(`:b${rail}`) : !long(keys));
    for (const b of c.parts.filter((p) => isBreadboard(p.kind))) {
      const found = strips(b.id).filter(fits);
      if (found.length) return found[0];
    }
    extra = true;
    return strips(EXTRA).find(fits) ?? strips(EXTRA).find((keys) => !long(keys) && keys.every((k) => !wanted.has(k)))!;
  };
  const jumpers: End[][] = [];
  /** `opposite`: the wire's other end. */
  const put = (r: PinRef, opposite: PinRef): { at: PinRef; full?: string } => {
    const key = pinKey(r);
    if (!used.has(key)) return { at: r };
    if (isBreadboard(kindOf(r.part))) {
      const at = take(stripOf(r), r);
      return at ? { at, full: t("그림의 {place}에는 이미 꽂힌 것이 있습니다. 안에서 이어진 같은 줄의 빈 구멍입니다.", { place: said(r) }) } : { at: r, full: t("{place}에는 이미 꽂힌 것이 있습니다. 그 선과 함께 이으세요.", { place: said(r) }) };
    }
    const joint = joints.get(key);
    if (joint) {
      const at = take(joint);
      if (at) return { at, full: t("{place}에 이을 선을 모은 줄입니다.", { place: said(r) }) };
    }
    const other = used.get(key);
    if (!joint && other && isBreadboard(kindOf(other.part))) {
      const row = stripOf(other);
      const at = take(row, other);
      if (at) {
        joints.set(key, row);
        return { at, full: t("{place}에는 이미 선이 있습니다. 그 선의 다른 쪽 끝이 꽂힌 줄이라 같은 곳에 이어집니다.", { place: said(r) }) };
      }
    }
    // A terminal or a bare lead takes both.
    if (endFor(r, c.parts) === "bare") return { at: r, full: t("{place}에는 이미 선이 있습니다. 같은 자리에 두 선을 함께 이으세요.", { place: said(r) }) };
    // This wire comes from a row: what is at the pin goes there.
    if (!joint && isBreadboard(kindOf(opposite.part))) {
      const row = stripOf(opposite);
      const to = take(row, opposite);
      if (to) {
        joints.set(key, row);
        return { at: r, full: t("{place}에는 이미 선이 있습니다. 먼저 그 선을 거기서 빼 {to}에 꽂고, 그 자리에 이 선을 꽂으세요.", { place: said(r), to: said(to) }) };
      }
    }
    const row = emptyStrip(r);
    const [moved, link, at] = [take(row)!, take(row)!, take(row)!];
    joints.set(key, row);
    jumpers.push(["male", endFor(r, c.parts)]);
    return { at, full: t("{place}에는 이미 선이 있습니다. 먼저 그 선을 거기서 빼 {moved}에 꽂고, 점퍼선 하나로 {link|과/와} {place|을/를} 이으세요. 그다음 이 선을 꽂으세요.", { place: said(r), moved: said(moved), link: said(link) }) };
  };

  const heavy = loadOf(c);
  const wires = sorted.map(({ w, r }): Step => {
    // From what is there already to the board.
    const [a, b] = kindOf(w.a.part) === BOARD ? [w.b, w.a] : [w.a, w.b];
    const [x, y] = [put(a, b), put(b, a)];
    for (const [end, there] of [[a, y.at], [b, x.at]] as const) if (!used.has(pinKey(end))) used.set(pinKey(end), there);
    jumpers.push([x, y].map((e) => (e.at.part === EXTRA ? "male" : endFor(e.at, c.parts))));
    const ends = [`${w.a.part}:${w.a.pin}`, `${w.b.part}:${w.b.pin}`].sort().join("~");
    const note = r === 6
      ? t("전지나 어댑터의 + 선은 맨 마지막입니다. 어댑터는 콘센트에서 뺀 채로 꽂으세요. +와 −를 바꾸면 부품이 바로 상합니다.")
      : heavy.mA > BOARD_MA && signals(w).includes("5V")
        ? t("이 회로의 부품들은 움직일 때 보드가 USB로 줄 수 있는 것보다 전기를 많이 씁니다(대략 {mA} mA). 이 선은 보드 대신 따로 준비한 5V 전원의 +에 잇고, 그 전원의 −는 보드의 GND와 이으세요.", { mA: heavy.mA })
        : undefined;
    return { key: `wire:${ends}`, kind: "wire", wire: w, color: wireColorName(w.color), from: said(x.at), to: said(y.at), power: r >= 5, full: [x.full, y.full].filter(Boolean).join(" ") || undefined, note };
  });
  const live = sorted.findIndex(({ r }) => r === 6);
  if (live >= 0) wires.splice(live, 0, { key: "check:battery", kind: "check" });
  return { steps: [...placed, ...standing, ...wires], jumpers, extra };
}
export const stepsOf = (c: Circuit): Step[] => planOf(c).steps;

/** The drawing has the resistor that a 1-Wire bus needs. */
function hasPullUp(c: Circuit, p: PlacedPart): boolean {
  if (p.kind !== "ds18b20") return false;
  const nets = projectNets(c);
  const near = (pin: string) => nets.find((n) => n.some((r) => r.part === p.id && r.pin === pin)) ?? [];
  const resistors = (pin: string) => near(pin).filter((r) => c.parts.find((q) => q.id === r.part)?.kind === "resistor").map((r) => r.part);
  return resistors("DQ").some((id) => resistors("VDD").includes(id));
}

// ---------------------------------------------------------------- the power

/** What the board gives from USB, with itself (mA). */
const BOARD_MA = 300;
const SUPPLY = ["VCC", "V+", "+", "5V", "+5V", "VDD", "VIN", "VS", "3V3"];

interface Net {
  pins: PinRef[];
  /** Of the board's pins in it. */
  signals: Set<string>;
}
const netsOf = (c: Circuit): Net[] =>
  projectNets(c).map((pins) => ({ pins, signals: new Set(pins.filter((p) => c.parts.find((q) => q.id === p.part)?.kind === BOARD).map((p) => nucleoSignal(p.pin) ?? "")) }));

/** The parts that work from the board's 5 V, a relay's load with them, and what they take. */
export function loadOf(c: Circuit): { parts: PlacedPart[]; mA: number } {
  const nets = netsOf(c);
  const netOf = (part: string, pin: string) => nets.find((n) => n.pins.some((p) => p.part === part && p.pin === pin));
  const live = new Set(nets.filter((n) => n.signals.has("5V")));
  for (const r of c.parts.filter((p) => p.kind === "relay")) {
    const com = netOf(r.id, "COM");
    if (com && live.has(com)) for (const pin of ["NO", "NC"]) { const n = netOf(r.id, pin); if (n) live.add(n); }
  }
  const parts = c.parts.filter((p) => REAL[p.kind]?.mA && ["VCC", "V+", "+", "5V"].some((pin) => { const n = netOf(p.id, pin); return !!n && live.has(n); }));
  const mA = parts.reduce((sum, p) => sum + (REAL[p.kind].mA ?? 0) * (p.kind.startsWith("neopixel") ? Number(p.props.count) || 1 : 1), 0);
  return { parts, mA: Math.round(mA / 10) * 10 };
}

// ---------------------------------------------------------------- what to get

export interface Need {
  key: string;
  name: string;
  n: number;
  note?: string;
}

type End = "male" | "female" | "bare";
/** What the end of a jumper has to be to go there. */
function endFor(r: PinRef, parts: PlacedPart[]): End {
  const kind = parts.find((p) => p.id === r.part)?.kind;
  if (isBreadboard(kind)) return "male";
  // The inner headers are sockets, the outer ones pins.
  if (kind === BOARD) return /^CN\d+_/.test(r.pin) ? "female" : "male";
  const real = REAL[kind ?? ""];
  if (real?.screw?.includes(r.pin)) return "bare";
  return ({ plug: "male", pins: "female", bare: "bare" } as const)[real?.end ?? "bare"];
}

export function needsOf(c: Circuit): Need[] {
  const plan = planOf(c);
  const out = new Map<string, Need>();
  const add = (key: string, name: string, note?: string) => {
    const old = out.get(key);
    if (old) old.n++;
    else out.set(key, { key, name, n: 1, note });
  };
  for (const p of c.parts) {
    if (p.kind === BOARD) {
      add(p.kind, nameOf(p.kind));
      add("usb", t("USB 케이블 (Mini-B)"), t("충전만 되는 케이블이 아니라 데이터도 되는 것이어야 합니다."));
    }
  }
  for (const p of c.parts) if (isBreadboard(p.kind)) add(p.kind, nameOf(p.kind), t("30줄짜리 작은 브레드보드입니다. 63줄짜리 큰 것도 됩니다."));
  if (plan.extra) add("extra", t("브레드보드 (선을 모으는 데)"), t("그림에는 없습니다. 보드나 모듈의 핀 하나에는 선을 하나만 꽂을 수 있어서, 여러 선이 만날 때 씁니다."));
  for (const p of c.parts) {
    if (p.kind === BOARD || isBreadboard(p.kind) || !PART_BY_KIND[p.kind]) continue;
    const name = shopName(p, true);
    add(`${p.kind}:${name}`, REAL[p.kind]?.model ? t("{name} — 여러 부품으로 만드는 것", { name }) : name, REAL[p.kind]?.note);
  }
  const JUMPER: Record<string, string> = {
    "male-male": t("점퍼선 수-수 (양쪽이 핀)"),
    "female-male": t("점퍼선 암-수 (한쪽이 구멍)"),
    "female-female": t("점퍼선 암-암 (양쪽이 구멍)"),
    bare: t("부품의 전선이나 단자에 잇는 선"),
  };
  const once = new Set<string>();
  for (const p of c.parts) {
    const more = REAL[p.kind]?.add;
    if (!more || (more.once && once.has(p.kind)) || hasPullUp(c, p)) continue;
    once.add(p.kind);
    add(`add:${p.kind}`, more.need, t("회로 그림에는 없지만 실물에는 필요합니다."));
  }
  const heavy = loadOf(c);
  if (heavy.mA > BOARD_MA) add("supply", t("5V 전원 ({n} A 이상)", { n: Math.max(1, Math.ceil((heavy.mA * 2) / 1000)) }), t("모터나 LED를 돌릴 전원입니다. 보드의 5V로는 모자랍니다."));
  for (const jumper of plan.jumpers) {
    const ends = [...jumper].sort();
    const kind = ends.includes("bare") ? "bare" : ends.join("-");
    add(`jumper:${kind}`, JUMPER[kind], kind === "bare" ? t("납땜하거나 나사 단자, 집게 전선으로 잇습니다.") : kind === "male-male" ? undefined : t("모듈에 핀이 달려 있다고 보고 셌습니다. 모듈을 브레드보드에 꽂으면 수-수로도 됩니다."));
  }
  return [...out.values()];
}

// ---------------------------------------------------------------- before the power

export interface Look {
  key: string;
  /** null: to be looked at on the table; the drawing cannot tell. */
  ok: boolean | null;
  say: string;
}

/** The most a supply pin takes (V), where it is more than what 5 V parts do. */
const MOST: Record<string, Record<string, number>> = {
  servo: { "V+": 6 }, l298n: { "12V": 35 }, a4988: { VMOT: 35 }, "bridge-3ph": { PVDD: 60 }, pir: { VCC: 20 }, "esc-bldc": { "BAT+": 17 },
  "solenoid-lock": { "+": 13 }, "buzzer-active": { "+": 6 }, hc05: { VCC: 6 }, hc595: { VCC: 6 }, pca9685: { "V+": 6 },
};
const LAMP_PINS: Record<string, { on: string[]; common: string[] }> = {
  "led-5mm": { on: ["A"], common: ["K"] },
  "rgb-led": { on: ["R", "G", "B"], common: ["COM"] },
  "seven-segment": { on: ["a", "b", "c", "d", "e", "f", "g", "dp"], common: ["COM"] },
  "seven-segment-4": { on: ["a", "b", "c", "d", "e", "f", "g", "dp"], common: ["D1", "D2", "D3", "D4"] },
};
const isPin = (signal: string) => /^P[A-H]\d+$/.test(signal);

export function beforePower(c: Circuit): Look[] {
  const out: Look[] = [];
  const names = partNames(c.parts);
  const nets = netsOf(c);
  const netOf = (part: string, pin: string) => nets.find((n) => n.pins.some((p) => p.part === part && p.pin === pin));
  const of = (kind: string) => c.parts.filter((p) => p.kind === kind);
  const gnd = (n?: Net) => !!n && (n.signals.has("GND") || n.signals.has("AGND"));
  const bad = (key: string, say: string) => out.push({ key, ok: false, say });

  const shorted = nets.some((n) => gnd(n) && [...n.signals].some((s) => POWER.has(s)))
    || of("battery").some((b) => { const [p, m] = [netOf(b.id, "+"), netOf(b.id, "-")]; return !!p && (p === m || gnd(p)); });
  if (shorted) bad("short", t("회로 그림에서 전원과 GND가 바로 이어져 있습니다. 이대로 전원을 넣으면 안 됩니다."));
  if (nets.some((n) => n.signals.has("3V3") && (n.signals.has("5V") || n.signals.has("VIN") || n.signals.has("E5V")))) bad("supplies", t("3.3V와 5V가 이어져 있습니다. 보드가 상할 수 있습니다."));

  // A battery at the board, or at a part that cannot take it.
  for (const b of of("battery")) {
    const net = netOf(b.id, "+");
    const volts = Number(b.props.voltage);
    if (!net || !Number.isFinite(volts)) continue;
    const at = [...net.signals].filter((s) => s !== "GND" && !(s === "VIN" && volts >= 7 && volts <= 12) && !(s === "E5V" && volts >= 4.75 && volts <= 5.25));
    if (at.length && !gnd(net)) bad(`battery:${b.id}`, t("{name}의 +({v} V)가 보드의 {pins}에 이어져 있습니다. 보드가 바로 상합니다.", { name: names.get(b.id)!, v: volts, pins: at.map((s) => (isPin(s) ? pinName(s) : s)).join(", ") }));
    for (const p of c.parts) {
      if (p.kind === BOARD || p.kind === "battery") continue;
      for (const pin of new Set([...SUPPLY, ...Object.keys(MOST[p.kind] ?? {})])) {
        if (netOf(p.id, pin) !== net) continue;
        const most = MOST[p.kind]?.[pin] ?? 5.5;
        if (volts > most) bad(`volts:${p.id}`, t("{name|은/는} {most} V까지 견디는데 {v} V에 이어져 있습니다. 부품이 상합니다.", { name: names.get(p.id)!, most, v: volts }));
      }
    }
  }
  const volts5 = (n?: Net) => !!n && ["5V", "VIN", "E5V", "U5V"].some((s) => n.signals.has(s));
  for (const p of c.parts) {
    const only = REAL[p.kind]?.only3v3;
    if (only && ["VCC", "3V3", "VIN"].some((pin) => volts5(netOf(p.id, pin)))) bad(`5v:${p.id}`, t("{name|은/는} 3.3V 부품인데 5V에 이어져 있습니다. {why}", { name: names.get(p.id)!, why: only }));
    // A knob between 5 V and GND gives an analog pin up to 5 V.
    const ends: [string[], string[]] | null = p.kind === "potentiometer" ? [["1", "2"], ["W"]] : p.kind === "joystick" ? [["+5V"], ["VRx", "VRy"]] : null;
    if (ends && ends[0].some((pin) => volts5(netOf(p.id, pin))) && ends[1].some((pin) => [...(netOf(p.id, pin)?.signals ?? [])].some(isPin))) bad(`analog:${p.id}`, t("{name|이/가} 5V를 써서 보드의 아날로그 핀에 3.3V보다 높은 전압이 들어갈 수 있습니다. 5V 대신 3V3에 이으세요.", { name: names.get(p.id)! }));
  }
  const lamps = c.parts.filter((p) => LAMP_PINS[p.kind]);
  const bare = lamps.filter((p) => {
    const { on, common } = LAMP_PINS[p.kind];
    return on.some((a) => common.some((k) => { const [x, y] = [netOf(p.id, a), netOf(p.id, k)]; return !!x && !!y && x !== y && x.signals.size > 0 && y.signals.size > 0; }));
  });
  if (bare.length) bad("led", t("저항 없이 이어진 LED가 있습니다: {names}. 220~330 Ω 저항을 넣으세요.", { names: bare.map((p) => names.get(p.id)).join(", ") }));
  for (const b of of("battery")) if (!gnd(netOf(b.id, "-"))) bad(`ground:${b.id}`, t("{name}의 −가 보드의 GND와 이어져 있지 않습니다. 신호의 기준이 달라 제대로 움직이지 않습니다.", { name: names.get(b.id)! }));
  // (What is right is said only as far as it was looked at.)
  if (!shorted) out.push({ key: "short", ok: true, say: t("회로 그림에서 전원과 GND가 바로 이어진 곳이 없습니다.") });
  if (lamps.length && !bare.length) out.push({ key: "led", ok: true, say: t("LED마다 보드와 바로 이어지지 않고 저항이나 다른 부품을 거칩니다.") });

  const { parts: fed, mA } = loadOf(c);
  if (fed.length) {
    const who = [...new Set(fed.map((p) => names.get(p.id)))].join(", ");
    out.push({ key: "hungry", ok: null, say: mA > BOARD_MA
      ? t("5V로 움직이는 부품({names})이 대략 {mA} mA를 씁니다. 보드가 USB로 줄 수 있는 것은 300 mA쯤이라 모자랍니다. 5V 전원을 따로 쓰고, 그 전원의 −와 보드의 GND를 이었습니다.", { names: who, mA })
      : t("보드의 5V로 움직이는 부품({names})이 대략 {mA} mA를 씁니다. 보드가 USB로 줄 수 있는 것은 300 mA쯤입니다. 보드가 자꾸 다시 시작하면 5V 전원을 따로 쓰고 GND끼리 이으세요.", { names: who, mA }) });
  }
  if (of("battery").some((b) => ["VIN", "E5V"].some((s) => netOf(b.id, "+")?.signals.has(s)))) out.push({ key: "jp5", ok: null, say: t("전원을 VIN이나 E5V로 넣으려면 보드의 점퍼 JP5를 E5V 쪽으로 옮기고, 그 전원을 먼저 켠 뒤 USB를 꽂으세요.") });
  // The two + rows may carry different supplies.
  const rails = c.parts.filter((p) => isBreadboard(p.kind)).flatMap((b) => ["t", "b"].flatMap((side) => {
    const n = nets.find((n) => n.pins.some((p) => p.part === b.id && p.pin.startsWith(`${side}p`)));
    const cell = n?.pins.find((p) => c.parts.find((q) => q.id === p.part)?.kind === "battery" && p.pin === "+");
    const v = cell ? `${c.parts.find((q) => q.id === cell.part)!.props.voltage}V` : n?.signals.has("5V") ? "5V" : n?.signals.has("3V3") ? "3.3V" : null;
    return v ? [{ v, place: placeName({ part: b.id, pin: `${side}p1` }, c.parts, names) }] : [];
  }));
  if (new Set(rails.map((r) => r.v)).size > 1) out.push({ key: "two-rails", ok: null, say: t("+ 줄마다 전압이 다릅니다({rails}). 선이 맞는 줄에 꽂혀 있습니다.", { rails: rails.map((r) => `${r.place} ${r.v}`).join(", ") }) });
  const turned = [...new Set(c.parts.filter((p) => REAL[p.kind]?.turn).map((p) => p.kind))];
  for (const kind of turned) out.push({ key: `turn:${kind}`, ok: null, say: `${nameOf(kind)}: ${REAL[kind].turn}` });
  out.push({ key: "rails", ok: null, say: t("빨간 줄(+)과 파란 줄(−)을 바꿔 꽂은 선이 없습니다.") });
  out.push({ key: "touch", ok: null, say: t("맨살이 드러난 다리나 전선이 서로 닿지 않습니다.") });
  out.push({ key: "smell", ok: null, say: t("전원을 넣은 뒤 뜨거워지거나 냄새가 나면 바로 USB와 전원을 뽑으세요.") });
  return out;
}
