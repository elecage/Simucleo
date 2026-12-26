// From a circuit to the real thing: what to get, what to plug in where and in
// which order, and what to look at before the power goes on. Made from the
// project's own data, so it can say nothing the drawing does not.
// Tested on every example in test/real.test.ts.
import type { PinRef, PlacedPart, Project, WireModel } from "../../editor/model";
import { pinKey, pinPosition } from "../../editor/model";
import { projectNets } from "../../editor/nets";
import { COLOR_NAME } from "../../editor/PropField";
import { t } from "../../i18n";
import { PART_BY_KIND } from "../../parts";
import { nucleoF401re, nucleoSignal } from "../../parts/nucleo";
import { colorCode, formatOhms, parseOhms, type BandCount } from "../../parts/ohms";
import { holeName, nameOf } from "../lessons";
import { REAL } from "./parts";

type Circuit = Pick<Project, "parts" | "wires">;
const BOARD = nucleoF401re.kind;
const isBreadboard = (kind: string | undefined) => !!kind?.startsWith("breadboard");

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
/** What one asks for in a shop: "LED 5mm 빨강", "저항 330 Ω (…)". */
export function shopName(p: PlacedPart): string {
  const more = [
    p.props.color !== undefined && (COLOR_NAME[String(p.props.color)] ?? String(p.props.color)),
    p.props.ohms !== undefined && ohmsOf(p),
    p.props.model !== undefined && String(p.props.model),
    p.kind === "battery" && `${p.props.voltage} V`,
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

/** Any end of a wire, in words. */
export function placeName(r: PinRef, parts: PlacedPart[], names = partNames(parts)): string {
  const kind = parts.find((p) => p.id === r.part)?.kind;
  if (kind === BOARD) return boardPlace(r.pin);
  if (isBreadboard(kind)) {
    const boards = parts.filter((p) => isBreadboard(p.kind));
    return boards.length > 1 ? `${boards.findIndex((p) => p.id === r.part) + 1}: ${holeName(r.pin)}` : holeName(r.pin);
  }
  return `${names.get(r.part) ?? r.part} · ${r.pin}`;
}

// ---------------------------------------------------------------- the steps

export interface Leg {
  /** Of the breadboard. */
  at: string;
  pin: string;
  hole: string;
}
export type Step =
  | { key: string; kind: "place"; part: PlacedPart; name: string; legs: Leg[]; turn?: string }
  | { key: string; kind: "stand"; part: PlacedPart; name: string; note?: string }
  | { key: string; kind: "wire"; wire: WireModel; color: string | null; from: string; to: string; /** From the board: the power comes last. */ power: boolean; /** Where something is in the hole or on the pin already. */ full?: string };

const POWER = new Set(["3V3", "5V", "VIN", "E5V", "U5V", "VDD", "AVDD", "IOREF", "VBAT"]);

/** The breadboard's hole a leg is in. */
function holeAt(p: PlacedPart, pin: string, parts: PlacedPart[]): PinRef | null {
  const at = pinPosition(p, pin)!;
  for (const b of parts) {
    const h = isBreadboard(b.kind) && PART_BY_KIND[b.kind].pins.find((h) => b.x + h.x === at.x && b.y + h.y === at.y);
    if (h) return { part: b.id, pin: h.id };
  }
  return null;
}
/** Where each part's legs are in breadboards. */
const legsOf = (p: PlacedPart, parts: PlacedPart[]): Leg[] =>
  (PART_BY_KIND[p.kind]?.pins ?? []).flatMap((pin) => {
    const hole = holeAt(p, pin.id, parts);
    return hole ? [{ at: pinKey(hole), pin: pin.id, hole: placeName(hole, parts) }] : [];
  });

/** The drawing lets two wires meet at one pin; a real hole takes one. */
function fullNote(taken: PinRef[], parts: PlacedPart[], names: Map<string, string>): string {
  return taken
    .map((r) => {
      const place = placeName(r, parts, names);
      return isBreadboard(parts.find((p) => p.id === r.part)?.kind)
        ? t("{place}에는 이미 꽂힌 것이 있습니다. 이어져 있는 같은 줄의 빈 구멍에 꽂으세요.", { place })
        : t("{place}에는 이미 선이 있습니다. 그 선의 다른 쪽 끝이 있는 브레드보드 줄에 꽂거나, 브레드보드의 빈 줄에서 둘을 모아 이으세요.", { place });
    })
    .join(" ");
}

/** In the order of a careful hand: parts, wires on the breadboard, signals, and the board's power last. */
export function stepsOf(c: Circuit): Step[] {
  const names = partNames(c.parts);
  const kindOf = (id: string) => c.parts.find((p) => p.id === id)?.kind;
  const things = c.parts.filter((p) => p.kind !== BOARD && !isBreadboard(p.kind) && PART_BY_KIND[p.kind]).sort((a, b) => a.x - b.x || a.y - b.y);
  const placed: Step[] = [];
  const standing: Step[] = [];
  for (const part of things) {
    const legs = legsOf(part, c.parts);
    const name = names.get(part.id)!;
    if (legs.length) placed.push({ key: `place:${part.id}:${part.kind}:${legs.map((l) => `${l.pin}=${l.at}`).join()}`, kind: "place", part, name, legs, turn: REAL[part.kind]?.turn });
    else standing.push({ key: `stand:${part.id}:${part.kind}`, kind: "stand", part, name, note: REAL[part.kind]?.note });
  }
  /** Holes and pins with something in them. */
  const used = new Set<string>();
  for (const p of things) for (const pin of PART_BY_KIND[p.kind].pins) {
    const hole = holeAt(p, pin.id, c.parts);
    if (hole) used.add(pinKey(hole));
  }
  const signals = (w: WireModel) => [w.a, w.b].filter((r) => kindOf(r.part) === BOARD).map((r) => nucleoSignal(r.pin) ?? "");
  const battery = (w: WireModel) => [w.a, w.b].some((r) => kindOf(r.part) === "battery");
  const rank = (w: WireModel) => {
    const s = signals(w);
    if (battery(w)) return 6;
    if (s.some((x) => POWER.has(x))) return 5;
    if (s.includes("GND")) return 4;
    if (s.length) return 3;
    return [w.a, w.b].every((r) => isBreadboard(kindOf(r.part))) ? 1 : 2;
  };
  const wires = c.wires
    .filter((w) => kindOf(w.a.part) && kindOf(w.b.part))
    .map((w, i) => ({ w, i, r: rank(w) }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map(({ w, r }): Step => {
      const taken = [w.a, w.b].flatMap((r) => {
        const k = pinKey(r);
        const was = used.has(k);
        used.add(k);
        return was ? [r] : [];
      });
      // From what is there already to the board.
      const [a, b] = kindOf(w.a.part) === BOARD ? [w.b, w.a] : [w.a, w.b];
      const ends = [`${w.a.part}:${w.a.pin}`, `${w.b.part}:${w.b.pin}`].sort().join("~");
      return { key: `wire:${ends}`, kind: "wire", wire: w, color: wireColorName(w.color), from: placeName(a, c.parts, names), to: placeName(b, c.parts, names), power: r >= 5, full: taken.length ? fullNote(taken, c.parts, names) : undefined };
    });
  return [...placed, ...standing, ...wires];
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
  return ({ plug: "male", pins: "female", bare: "bare" } as const)[REAL[kind ?? ""]?.end ?? "bare"];
}

export function needsOf(c: Circuit): Need[] {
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
  for (const p of c.parts) {
    if (p.kind === BOARD || isBreadboard(p.kind) || !PART_BY_KIND[p.kind]) continue;
    const name = shopName(p);
    add(`${p.kind}:${name}`, REAL[p.kind]?.model ? t("{name} — 여러 부품으로 만드는 것", { name }) : name, REAL[p.kind]?.note);
  }
  const JUMPER: Record<string, string> = {
    "male-male": t("점퍼선 수-수 (양쪽이 핀)"),
    "female-male": t("점퍼선 암-수 (한쪽이 구멍)"),
    "female-female": t("점퍼선 암-암 (양쪽이 구멍)"),
    bare: t("부품의 전선이나 단자에 잇는 선"),
  };
  const known = new Set(c.parts.map((p) => p.id));
  for (const w of c.wires) {
    if (!known.has(w.a.part) || !known.has(w.b.part)) continue;
    const ends = [endFor(w.a, c.parts), endFor(w.b, c.parts)].sort();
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

export function beforePower(c: Circuit): Look[] {
  const out: Look[] = [];
  const names = partNames(c.parts);
  const kindOf = (id: string) => c.parts.find((p) => p.id === id)?.kind ?? "";
  const nets = projectNets(c).map((pins) => ({
    pins,
    signals: new Set(pins.filter((p) => kindOf(p.part) === BOARD).map((p) => nucleoSignal(p.pin) ?? "")),
    /** Everything but the board and the breadboards. */
    parts: pins.filter((p) => kindOf(p.part) !== BOARD && !isBreadboard(kindOf(p.part))),
  }));
  const netOf = (part: string, pin: string) => nets.find((n) => n.pins.some((p) => p.part === part && p.pin === pin));
  const of = (kind: string) => c.parts.filter((p) => p.kind === kind);
  const gnd = (n?: (typeof nets)[number]) => !!n && (n.signals.has("GND") || n.signals.has("AGND"));

  const shorted = nets.filter((n) => gnd(n) && [...n.signals].some((s) => POWER.has(s))).length > 0
    || of("battery").some((b) => { const [p, m] = [netOf(b.id, "+"), netOf(b.id, "-")]; return !!p && (p === m || gnd(p)); });
  out.push({ key: "short", ok: !shorted, say: shorted ? t("회로 그림에서 전원과 GND가 바로 이어져 있습니다. 이대로 전원을 넣으면 안 됩니다.") : t("회로 그림에서 전원과 GND가 바로 이어진 곳이 없습니다.") });
  if (nets.some((n) => n.signals.has("3V3") && (n.signals.has("5V") || n.signals.has("VIN") || n.signals.has("E5V")))) out.push({ key: "supplies", ok: false, say: t("3.3V와 5V가 이어져 있습니다. 보드가 상할 수 있습니다.") });

  const volts5 = (n?: (typeof nets)[number]) => !!n && ["5V", "VIN", "E5V", "U5V"].some((s) => n.signals.has(s));
  for (const p of c.parts) {
    const only = REAL[p.kind]?.only3v3;
    if (only && ["VCC", "3V3", "VIN"].some((pin) => volts5(netOf(p.id, pin)))) out.push({ key: `5v:${p.id}`, ok: false, say: t("{name|은/는} 3.3V 부품인데 5V에 이어져 있습니다. {why}", { name: names.get(p.id)!, why: only }) });
  }
  const bare = c.parts.filter((p) => {
    if (p.kind !== "led-5mm") return false;
    const [a, k] = [netOf(p.id, "A"), netOf(p.id, "K")];
    return !!a && !!k && a !== k && a.signals.size > 0 && k.signals.size > 0;
  });
  if (bare.length) out.push({ key: "led", ok: false, say: t("저항 없이 이어진 LED가 있습니다: {names}. 220~330 Ω 저항을 넣으세요.", { names: bare.map((p) => names.get(p.id)).join(", ") }) });
  else if (of("led-5mm").length) out.push({ key: "led", ok: true, say: t("LED마다 보드와 바로 이어지지 않고 저항이나 다른 부품을 거칩니다.") });
  for (const b of of("battery")) if (!gnd(netOf(b.id, "-"))) out.push({ key: `ground:${b.id}`, ok: false, say: t("{name}의 −가 보드의 GND와 이어져 있지 않습니다. 신호의 기준이 달라 제대로 움직이지 않습니다.", { name: names.get(b.id)! }) });

  const fed = c.parts.filter((p) => REAL[p.kind]?.hungry && ["VCC", "V+", "+", "5V"].some((pin) => netOf(p.id, pin)?.signals.has("5V")));
  if (fed.length) out.push({ key: "hungry", ok: null, say: t("보드의 5V를 쓰는 부품: {names}. 보드와 부품을 합쳐 300 mA가 넘으면 5V 전원을 따로 쓰고 GND끼리 이으세요. 모자라면 보드가 자꾸 다시 시작합니다.", { names: [...new Set(fed.map((p) => names.get(p.id)))].join(", ") }) });
  if (of("battery").some((b) => ["VIN", "E5V"].some((s) => netOf(b.id, "+")?.signals.has(s)))) out.push({ key: "jp5", ok: null, say: t("전원을 VIN이나 E5V로 넣으려면 보드의 점퍼 JP5를 E5V 쪽으로 옮기고, 그 전원을 먼저 켠 뒤 USB를 꽂으세요.") });
  const turned = [...new Set(c.parts.filter((p) => REAL[p.kind]?.turn).map((p) => p.kind))];
  for (const kind of turned) out.push({ key: `turn:${kind}`, ok: null, say: `${nameOf(kind)}: ${REAL[kind].turn}` });
  out.push({ key: "rails", ok: null, say: t("빨간 줄(+)과 파란 줄(−)을 바꿔 꽂은 선이 없습니다.") });
  out.push({ key: "touch", ok: null, say: t("맨살이 드러난 다리나 전선이 서로 닿지 않습니다.") });
  out.push({ key: "smell", ok: null, say: t("전원을 넣은 뒤 뜨거워지거나 냄새가 나면 바로 USB와 전원을 뽑으세요.") });
  return out;
}
