// "선 꽂기": which board pin does each wire go to? The lesson's own wiring
// checks answer, as on the PC screen.
import { useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../editor/model";
import { t } from "../i18n";
import type { Lesson } from "../lessons/types";
import { wiringLabel } from "../lessons/wiring";
import { ConfirmButton } from "./ConfirmButton";
import { askLabels, BOARD_PINS, checkCount, failingChecks, nameOf, pinName } from "./lessons";
import { pinChoices, type Ask, type Picks, type PinChoice } from "./wires";

interface Props {
  lesson: Lesson;
  asks: Ask[];
  picks: Picks;
  /** The circuit without the wires asked for. */
  base: Project;
  /** The circuit with the wires chosen so far. */
  project: Project;
  /** The wire being placed, marked in the circuit. */
  active: string | null;
  onActive: (wire: string | null) => void;
  onPick: (wire: string, signal: string | null) => void;
  onDone: () => void;
  /** Wire by hand instead. */
  onFree: () => void;
}

export function WirePicker({ lesson, asks, picks, base, project, active, onActive, onPick, onDone, onFree }: Props) {
  // Recomputed for wires and parts only, not while a knob is turned.
  const kinds = base.parts.map((p) => p.id).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const labels = useMemo(() => askLabels(asks, base), [asks, kinds, base.wires]);
  const choices = useMemo(() => pinChoices(BOARD_PINS, asks), [asks]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const failing = useMemo(() => failingChecks(lesson, project), [lesson, kinds, project.wires]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const judged = useMemo(() => failingChecks(lesson, base).length > 0, [lesson, asks]);
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector("li.open")?.scrollIntoView({ block: "nearest" });
  }, [active]);
  const left = asks.filter((a) => !picks[a.wire.id]).length;
  const groups: [string, PinChoice[]][] = [
    // First where a lesson needs them: they would be the last to be scrolled to.
    [t("모르포 핀 (바깥쪽 두 줄)"), choices.morpho],
    [t("전원"), choices.power],
    [t("디지털"), choices.digital],
    [t("아날로그"), choices.analog],
  ];
  const pick = (ask: Ask, signal: string) => {
    const again = picks[ask.wire.id] === signal;
    onPick(ask.wire.id, again ? null : signal);
    // On to the next wire without a pin.
    const i = asks.indexOf(ask);
    const next = again ? ask : [...asks.slice(i + 1), ...asks.slice(0, i)].find((a) => !picks[a.wire.id]);
    onActive(next?.wire.id ?? null);
  };
  return (
    <div className="wires" data-testid="wires">
      <p className="touch-hint">{t("부품은 꽂혀 있습니다. 각 선을 보드의 어느 핀에 꽂을지 고르세요. 핀은 '실습' 탭의 설명에 있습니다.")}</p>
      <ul ref={list}>
        {asks.map((ask, i) => {
          const id = ask.wire.id;
          const open = active === id;
          return (
            <li key={id} className={open ? "open" : ""} data-wire={id}>
              <button className="wire-row" onClick={() => onActive(open ? null : id)} aria-expanded={open}>
                <i style={{ background: ask.wire.color }} aria-hidden="true" />
                <span>{labels[i]}</span>
                <b className={picks[id] ? "" : "none"}>{picks[id] ? pinName(picks[id]) : t("핀 고르기")}</b>
              </button>
              {open &&
                groups.map(
                  ([name, pins]) =>
                    pins.length > 0 && (
                      <div key={name} className="pin-group" role="group" aria-label={name}>
                        <span>{name}</span>
                        {pins.map((p) => (
                          <button key={p.signal} className={picks[id] === p.signal ? "on" : ""} aria-pressed={picks[id] === p.signal} onClick={() => pick(ask, p.signal)}>
                            {pinName(p.signal)}
                            {/^P[A-H]\d/.test(p.signal) && pinName(p.signal) !== p.signal && <small>{p.signal}</small>}
                          </button>
                        ))}
                      </div>
                    ),
                )}
            </li>
          );
        })}
      </ul>
      {left > 0 ? (
        <p className="wires-result" data-testid="wires-result">{t("남은 선 {n}개", { n: left })}</p>
      ) : !judged ? (
        <p className="wires-result" data-testid="wires-result">
          {t("다 꽂았습니다. 맞게 꽂았는지는 채점해서 확인하세요.")} <button onClick={onDone}>{t("실습으로")}</button>
        </p>
      ) : failing.length === 0 ? (
        <p className="wires-result ok" data-testid="wires-result">
          ✅ {t("배선이 맞습니다.")} <button onClick={onDone}>{t("실습으로")}</button>
        </p>
      ) : (
        <div className="wires-result bad" data-testid="wires-result">
          <b>{t("배선 검사 {total}개 중 {n}개가 아직 맞지 않습니다.", { total: checkCount(lesson), n: failing.length })}</b>
          <ul>
            {(all ? failing : failing.slice(0, 2)).map(({ check, hint }, i) => (
              <li key={i}>
                ❌ {check.label ?? wiringLabel(check, { nameOf })}
                {hint && <span className="check-hint">{hint}</span>}
              </li>
            ))}
          </ul>
          {failing.length > 2 && <button onClick={() => setAll(!all)}>{all ? t("접기") : t("모두 보기")}</button>}
        </div>
      )}
      <div className="wires-free">
        <ConfirmButton
          label={t("직접 배선하기")}
          question={t("핀 고르기 대신 회로에서 선을 직접 꽂고 부품도 바꿀까요? 지금까지 꽂은 선은 그대로 있습니다. 핀 고르기로 돌아오려면 실습을 처음부터 다시 열어야 합니다.")}
          yes={t("직접 배선하기")}
          onYes={onFree}
        />
      </div>
    </div>
  );
}
