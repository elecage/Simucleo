// "배선": wires and parts of any circuit, by finger. A hole is smaller than
// a fingertip, so a tap only aims; the arrows correct it and a button plugs
// the wire in. The drawing (Canvas) shows what is aimed at.
import { useMemo, useRef, useState } from "react";
import type { Aim, Tap } from "../editor/Canvas";
import { CATEGORY_LABEL, freeSpot, WIRE_COLORS, wireRoute } from "../editor/edits";
import { newId, pinKey, pinPosition, type PinRef, type Point, type Project } from "../editor/model";
import { projectNets } from "../editor/nets";
import { t } from "../i18n";
import { PART_BY_KIND, PARTS } from "../parts";
import { nucleoF401re, nucleoSignal } from "../parts/nucleo";
import { choosePin } from "../schematic/wiring";
import { BOARD_PINS, holeName, nameOf, pinName } from "./lessons";
import { nextPin, wireColor, type PlacedPin } from "./pins";
import { Settings } from "./Settings";
import { pinChoices } from "./wires";

type SetProject = (f: (p: Project) => Project) => void;

interface Edit extends Aim {
  /** Joining pins, or picking a wire or part to change. */
  mode: "pins" | "pick";
  /** The wire end being plugged in elsewhere. */
  moving: { wire: string; end: "a" | "b" } | null;
  /** The wire or part picked. */
  sel: string | null;
  adding: boolean;
  /** What was just done. */
  said: string | null;
}
const START: Edit = { mode: "pins", at: null, from: null, moving: null, sel: null, adding: false, said: null };
const CHOICES = pinChoices(BOARD_PINS, []);
const BOARD = nucleoF401re.kind;
const isBreadboard = (kind?: string) => !!kind?.startsWith("breadboard");

export type Wiring = ReturnType<typeof useWiring>;

export function useWiring(project: Project, setProject: SetProject) {
  const [edit, setEdit] = useState<Edit>(START);
  /** The middle of the view (grid units): new parts go there. */
  const center = useRef<Point>({ x: 40, y: 20 });
  const [reveal, setReveal] = useState<{ id: string; seq: number }>();
  const change = (e: Partial<Edit>) => setEdit((x) => ({ ...x, said: null, ...e }));
  const has = (r: PinRef | null) => r && project.parts.some((p) => p.id === r.part) ? r : null;
  const known = project.parts.some((p) => p.id === edit.sel) || project.wires.some((w) => w.id === edit.sel);
  // What undo or a deletion took away is not edited any more.
  const now: Edit = {
    ...edit,
    at: has(edit.at),
    from: has(edit.from),
    sel: known ? edit.sel : null,
    moving: edit.moving && project.wires.some((w) => w.id === edit.moving!.wire) ? edit.moving : null,
  };
  const { from, moving } = now;

  /** The board's signals on the nets of these pins, `without` a wire about to leave. */
  const signalsAt = (at: PinRef[], without?: string) =>
    projectNets({ parts: project.parts, wires: project.wires.filter((w) => w.id !== without) })
      .filter((n) => n.some((q) => at.some((p) => pinKey(p) === pinKey(q))))
      .flat()
      .concat(at)
      .flatMap((q) => (project.parts.find((p) => p.id === q.part)?.kind === BOARD ? nucleoSignal(q.pin) ?? [] : []));

  /** The aimed pin is the one: start there, or plug in. */
  const plug = (at: PinRef) => {
    if (moving) {
      const w = project.wires.find((x) => x.id === moving.wire)!;
      const other = moving.end === "a" ? w.b : w.a;
      if (pinKey(other) === pinKey(at)) return change({ said: t("선의 양 끝을 같은 곳에 꽂을 수 없습니다.") });
      // To ground or a supply it takes that colour, as a new wire does, and away from there one of the others.
      const telling = wireColor(["GND"], 0, []) === w.color || wireColor(["3V3"], 0, []) === w.color;
      const color = wireColor(signalsAt([at, other], w.id), project.wires.length, telling ? WIRE_COLORS.slice(1, -1) : [w.color]);
      const next = { ...w, [moving.end]: at, color };
      setProject((p) => ({ ...p, wires: p.wires.map((x) => (x.id === w.id ? { ...next, points: wireRoute(p, next.a, next.b) } : x)) }));
      return change({ mode: "pick", at: null, moving: null, sel: w.id, said: t("옮겨 꽂았습니다.") });
    }
    if (!from) return change({ from: at, at: null });
    if (pinKey(from) === pinKey(at)) return change({ said: t("선의 양 끝을 같은 곳에 꽂을 수 없습니다.") });
    const signals = signalsAt([from, at]);
    setProject((p) => {
      const points = wireRoute(p, from, at);
      const id = newId("w", new Set([...p.parts, ...p.wires].map((x) => x.id)));
      const color = wireColor(signals, p.wires.length, WIRE_COLORS.slice(1, -1));
      return { ...p, wires: [...p.wires, { id, a: from, b: at, color, ...(points.length ? { points } : {}) }] };
    });
    change({ from: null, at: null, said: t("선을 꽂았습니다.") });
  };

  const onTap = (hit: Tap) => {
    if (now.adding) return change({ adding: false });
    if (now.mode === "pins") return hit.pin ? change({ at: hit.pin }) : undefined;
    // What lies on top of each other takes turns.
    const both = [hit.wire, hit.part].filter((x): x is string => x !== null);
    change({ sel: both.length > 1 && both[0] === now.sel ? both[1] : (both[0] ?? null) });
  };

  const add = (kind: string) => {
    const id = newId(kind.split("-")[0], new Set([...project.parts, ...project.wires].map((x) => x.id)));
    setProject((p) => ({ ...p, parts: [...p.parts, { id, kind, ...freeSpot(p.parts, kind, center.current), props: { ...PART_BY_KIND[kind].props } }] }));
    change({ mode: "pick", sel: id, adding: false, at: null, from: null, moving: null });
    setReveal((r) => ({ id, seq: (r?.seq ?? 0) + 1 }));
  };
  const move = (id: string, f: (at: Point) => Point) =>
    setProject((p) => ({ ...p, parts: p.parts.map((q) => (q.id === id ? { ...q, ...f(q) } : q)) }));
  const remove = (id: string) => {
    setProject((p) => ({
      ...p,
      parts: p.parts.filter((x) => x.id !== id),
      wires: p.wires.filter((w) => w.id !== id && w.a.part !== id && w.b.part !== id),
    }));
    change({ sel: null });
  };
  const moveTo = (id: string, x: number, y: number) => move(id, () => ({ x, y }));
  return { edit: now, change, plug, onTap, add, move, moveTo, remove, center, reveal };
}

/** Four arrows; `label` says what they move. */
function Arrows({ label, onStep }: { label: string; onStep: (d: Point) => void }) {
  const keys: [string, string, Point][] = [
    ["◀", t("왼쪽"), { x: -1, y: 0 }],
    ["▲", t("위"), { x: 0, y: -1 }],
    ["▼", t("아래"), { x: 0, y: 1 }],
    ["▶", t("오른쪽"), { x: 1, y: 0 }],
  ];
  return (
    <div className="arrows" role="group" aria-label={label}>
      {keys.map(([key, name, d]) => (
        <button key={key} onClick={() => onStep(d)} aria-label={name}>{key}</button>
      ))}
    </div>
  );
}

interface Props {
  wiring: Wiring;
  project: Project;
  setProject: SetProject;
  onSetting: (id: string, key: string, value: string) => void;
  history: { undo(): void; redo(): void; canUndo: boolean; canRedo: boolean };
}

export function WiringPanel({ wiring, project, setProject, onSetting, history }: Props) {
  const { edit, change, plug, add, move, remove } = wiring;
  const { mode, at, from, moving, sel, adding, said } = edit;
  const { parts, wires } = project;
  // (Not while a knob is turned.)
  const places = parts.map((p) => `${p.id},${p.x},${p.y}`).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const nets = useMemo(() => projectNets({ parts, wires }), [places, wires]);
  const pins = useMemo<PlacedPin[]>(
    () => parts.flatMap((p) => (PART_BY_KIND[p.kind]?.pins ?? []).map((q) => ({ part: p.id, pin: q.id, x: p.x + q.x, y: p.y + q.y }))),
    [places], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const partOf = (id: string) => parts.find((p) => p.id === id);
  const partTitle = (id: string) => {
    const kind = partOf(id)?.kind ?? "";
    if (isBreadboard(kind)) return t("브레드보드");
    return parts.filter((p) => p.kind === kind).length > 1 ? `${nameOf(kind)} ${id}` : nameOf(kind);
  };
  /** A pin by name: `D7 (PA8)`, `브레드보드 j11`, `LED 5mm · A`. */
  const title = (r: PinRef): string => {
    const kind = partOf(r.part)?.kind;
    if (kind === BOARD) {
      const signal = nucleoSignal(r.pin) ?? r.pin;
      const name = pinName(signal);
      return name === signal ? signal : `${name} (${signal})`;
    }
    if (isBreadboard(kind)) return holeName(r.pin);
    const pin = PART_BY_KIND[kind ?? ""]?.pins.find((p) => p.id === r.pin);
    return `${partTitle(r.part)} · ${pin?.label ?? r.pin}`;
  };
  /** What a pin is joined to, breadboard holes aside. */
  const joined = (r: PinRef) => {
    const net = nets.find((n) => n.some((q) => pinKey(q) === pinKey(r))) ?? [];
    const names = net.filter((q) => pinKey(q) !== pinKey(r) && !isBreadboard(partOf(q.part)?.kind)).map((q) => (partOf(q.part)?.kind === BOARD ? pinName(nucleoSignal(q.pin) ?? q.pin) : `${partTitle(q.part)} ${q.pin}`));
    return [...new Set(names)].filter((n) => n !== title(r));
  };
  const spot = (r: PinRef) => {
    const p = pins.find((q) => pinKey(q) === pinKey(r));
    return p && `${p.x},${p.y}`;
  };
  const together = !!at && !!from && nets.some((n) => [at, from].every((r) => n.some((q) => pinKey(q) === pinKey(r))));
  const here = at ? wires.filter((w) => [w.a, w.b].some((e) => spot(e) === spot(at))) : [];
  const wire = wires.find((w) => w.id === sel);
  const part = sel ? partOf(sel) : undefined;
  const board = parts.find((p) => p.kind === BOARD);
  const busy = !!from || !!moving;
  const pick = (id: string) => change({ mode: "pick", sel: id, at: null, from: null, moving: null });

  const near = (r: PinRef) => {
    const names = joined(r);
    return names.length > 0 && <span className="dim">{t("이어진 곳: {names}", { names: names.slice(0, 6).join(", ") + (names.length > 6 ? " …" : "") })}</span>;
  };

  return (
    <div className="wiring" data-testid="wiring">
      <div className="wiring-bar">
        <div className="segmented" role="group" aria-label={t("할 일")}>
          <button className={mode === "pins" && !adding ? "on" : ""} aria-pressed={mode === "pins" && !adding} onClick={() => change({ mode: "pins", adding: false, sel: null })}>{t("선 잇기")}</button>
          <button className={mode === "pick" && !adding ? "on" : ""} aria-pressed={mode === "pick" && !adding} onClick={() => change({ mode: "pick", adding: false, at: null, from: null, moving: null })}>{t("고르기")}</button>
        </div>
        <button onClick={() => change({ adding: !adding })} aria-pressed={adding}>{t("＋ 부품")}</button>
        <button className="icon" onClick={history.undo} disabled={!history.canUndo} aria-label={t("되돌리기")}>↶</button>
        <button className="icon" onClick={history.redo} disabled={!history.canRedo} aria-label={t("다시 하기")}>↷</button>
      </div>
      {said && <p className="wiring-said" role="status">{said}</p>}
      {adding ? (
        <PartList onAdd={add} />
      ) : mode === "pins" ? (
        <>
          {from && <p className="wiring-from"><b>{t("시작")}</b> {title(from)}</p>}
          {moving && <p className="wiring-from">{t("{name} 쪽은 그대로 두고 다른 끝을 옮깁니다.", { name: title(wires.find((w) => w.id === moving.wire)![moving.end === "a" ? "b" : "a"]) })}</p>}
          {at ? (
            <div className="aimed" data-testid="aimed">
              <b>{title(at)}</b>
              {together ? <span className="dim">{t("시작한 곳과 이미 이어져 있습니다.")}</span> : near(at)}
              <Arrows
                label={t("옆 구멍으로")}
                onStep={(d) => {
                  const p = nextPin(pins, at, d);
                  if (p) change({ at: { part: p.part, pin: p.pin } });
                }}
              />
            </div>
          ) : (
            <p className="touch-hint all">
              {busy ? t("꽂을 곳을 회로에서 누르거나 아래에서 보드 핀을 고르세요.") : t("선을 꽂을 곳을 회로에서 누르세요. 처음 누르면 그곳이 커집니다. 빗나가면 화살표로 옮깁니다.")}
            </p>
          )}
          <div className="wiring-do">
            {at && <button className="primary" onClick={() => plug(at)}>{moving ? t("여기로 옮기기") : from ? t("여기에 꽂기") : t("여기서 선 시작")}</button>}
            {(busy || at) && <button onClick={() => change({ at: null, from: null, moving: null })}>{t("취소")}</button>}
          </div>
          {here.length > 0 && !busy && (
            <ul className="wires-here" aria-label={t("여기 꽂힌 선")}>
              {here.map((w) => (
                <li key={w.id}>
                  <button className="wire-row" onClick={() => pick(w.id)}>
                    <i style={{ background: w.color }} aria-hidden="true" />
                    <span>→ {title(spot(w.a) === spot(at!) ? w.b : w.a)}</span>
                    <b className="none">{t("고르기")}</b>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {board && (
            <details className="ranges board-pins" key={String(busy)} open={busy || undefined}>
              <summary>{t("보드 핀에서 고르기")}</summary>
              {([[t("디지털"), CHOICES.digital], [t("아날로그"), CHOICES.analog], [t("전원"), CHOICES.power]] as const).map(([name, list]) => (
                <div key={name} className="pin-group" role="group" aria-label={name}>
                  <span>{name}</span>
                  {list.map((p) => (
                    <button
                      key={p.signal}
                      onClick={() => {
                        // Of the board's pins of that signal, the one to use.
                        const used = new Set(wires.flatMap((w) => [pinKey(w.a), pinKey(w.b)]));
                        const all = BOARD_PINS.filter((q) => q.signal === p.signal).map((q) => ({
                          id: q.id,
                          at: pinPosition(board, q.id)!,
                          used: used.has(pinKey({ part: board.id, pin: q.id })),
                        }));
                        const moved = moving && wires.find((w) => w.id === moving.wire)!;
                        const other = moved ? (moving.end === "a" ? moved.b : moved.a) : from;
                        const far = other && partOf(other.part) && pinPosition(partOf(other.part)!, other.pin);
                        plug({ part: board.id, pin: choosePin(all, far ?? all[0].at)!.id });
                      }}
                    >
                      {pinName(p.signal)}
                      {pinName(p.signal) !== p.signal && <small>{p.signal}</small>}
                    </button>
                  ))}
                </div>
              ))}
            </details>
          )}
        </>
      ) : wire ? (
        <div className="picked" data-testid="picked">
          <b>{t("선")}</b>
          <p>{title(wire.a)} ↔ {title(wire.b)}</p>
          <div className="swatches" role="group" aria-label={t("와이어 색")}>
            {WIRE_COLORS.map((c) => (
              <button
                key={c}
                className={c === wire.color ? "swatch on" : "swatch"}
                style={{ background: c }}
                aria-label={t("와이어 색 {color}", { color: c })}
                aria-pressed={c === wire.color}
                onClick={() => setProject((p) => ({ ...p, wires: p.wires.map((w) => (w.id === wire.id ? { ...w, color: c } : w)) }))}
              />
            ))}
          </div>
          <span className="dim">{t("옮겨 꽂을 끝")}</span>
          <div className="wiring-do">
            {(["a", "b"] as const).map((end) => (
              <button key={end} onClick={() => change({ mode: "pins", moving: { wire: wire.id, end }, at: null, from: null, sel: null })}>{title(wire[end])}</button>
            ))}
          </div>
          <div className="wiring-do"><button className="danger" onClick={() => remove(wire.id)}>{t("선 지우기")}</button></div>
        </div>
      ) : part ? (
        <div className="picked" data-testid="picked">
          <b>{partTitle(part.id)}</b>
          {!isBreadboard(part.kind) && part.kind !== BOARD && <p className="touch-hint all">{t("끌거나 화살표로 옮깁니다. 다리가 브레드보드 구멍에 닿으면 꽂힙니다.")}</p>}
          <Arrows label={t("부품 옮기기")} onStep={(d) => move(part.id, (q) => ({ x: q.x + d.x, y: q.y + d.y }))} />
          <Settings key={part.id} part={part} onChange={onSetting} />
          {part.kind !== BOARD && <div className="wiring-do"><button className="danger" onClick={() => remove(part.id)}>{t("부품 지우기")}</button></div>}
        </div>
      ) : (
        <p className="touch-hint all">{t("바꿀 선이나 부품을 회로에서 누르세요. 겹쳐 있으면 한 번 더 누르면 바뀝니다.")}</p>
      )}
    </div>
  );
}

/** Every part, by category. */
function PartList({ onAdd }: { onAdd: (kind: string) => void }) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const found = PARTS.filter((p) => p.kind !== BOARD && (!q || `${p.name} ${p.kind} ${p.description ?? ""}`.toLowerCase().includes(q)));
  return (
    <div className="part-list" data-testid="part-list">
      <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("부품 찾기")} aria-label={t("부품 찾기")} />
      {Object.entries(CATEGORY_LABEL).map(([cat, name]) => {
        const list = found.filter((p) => p.category === cat);
        return (
          list.length > 0 && (
            <div key={cat} className="part-group" role="group" aria-label={name}>
              <span>{name}</span>
              {list.map((p) => <button key={p.kind} onClick={() => onAdd(p.kind)}>{p.name}</button>)}
            </div>
          )
        );
      })}
      {!found.length && <p className="hint">{t("찾는 부품이 없습니다.")}</p>}
    </div>
  );
}
