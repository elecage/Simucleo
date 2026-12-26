// "새 프로젝트": choose the parts, and the circuit comes wired with a
// program that uses them.
import { useMemo, useState } from "react";
import { MAIN_C } from "../code/project";
import { wiredPinsOf } from "../cube/wiredPins";
import { defaultProject, type Project } from "../editor/model";
import { projectNets } from "../editor/nets";
import { t } from "../i18n";
import { addWired, RECIPES } from "./autowire";
import { Back } from "./back";
import { nameOf } from "./lessons";
import { devicesOf, starterCode } from "./snippets";

const GROUPS: [string, string[]][] = [
  [t("누르고 재는 것"), ["tact-switch", "potentiometer", "ldr", "temp-sensor", "dht", "hc-sr04", "pir", "touch-ttp223", "ir-obstacle", "soil-moisture", "joystick"]],
  [t("움직이고 켜지는 것"), ["led-5mm", "buzzer-passive", "servo", "neopixel-ring", "fan-5v"]],
  [t("보여 주는 것"), ["oled-ssd1306", "lcd-i2c", "tm1637"]],
];
const IDEAS: [string, string[]][] = [
  [t("버튼 전등"), ["tact-switch", "led-5mm"]],
  [t("어두우면 켜지는 전등"), ["ldr", "led-5mm"]],
  [t("손잡이로 돌리는 서보"), ["potentiometer", "servo"]],
  [t("가까우면 울리는 경보"), ["hc-sr04", "buzzer-passive", "led-5mm"]],
  [t("온습도 표시기"), ["dht", "lcd-i2c"]],
  [t("색이 바뀌는 무드등"), ["potentiometer", "neopixel-ring"]],
  [t("사람이 오면 도는 팬"), ["pir", "fan-5v"]],
];
const devices = (p: Project) => devicesOf(wiredPinsOf(p.parts, projectNets(p).map((pins) => ({ pins }))));

interface Props {
  /** A name to go by if none is given. */
  name: string;
  onMake: (project: Project, name: string) => void;
  onClose: () => void;
}

export function NewProject({ name, onMake, onClose }: Props) {
  const [title, setTitle] = useState("");
  /** The parts, in the order chosen. */
  const [kinds, setKinds] = useState<string[]>([]);
  // Wired as they are chosen: what the board has no pin for cannot be.
  const project = useMemo(() => kinds.reduce((p, k) => addWired(p, k)?.project ?? p, defaultProject()), [kinds]);
  const count = (k: string) => kinds.filter((x) => x === k).length;
  const add = (k: string) => {
    if (addWired(project, k)) setKinds([...kinds, k]);
  };
  const drop = (k: string) => setKinds(kinds.filter((_, i) => i !== kinds.lastIndexOf(k)));
  const idea = IDEAS.find(([, list]) => list.length === kinds.length && list.every((k) => kinds.includes(k)));
  const make = (p: Project, ready: boolean) => {
    const called = title.trim() || (ready && idea?.[0]) || name;
    const code = { template: "hal" as const, files: [{ path: MAIN_C, text: starterCode(devices(p), called) }], active: MAIN_C };
    onMake(ready ? { ...p, code } : p, called);
  };
  const chosen = kinds.length ? devices(project) : [];
  return (
    <div className="overlay new-project" role="dialog" aria-modal="true" aria-label={t("새 프로젝트")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("새 프로젝트")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          <input value={title} maxLength={60} placeholder={idea?.[0] ?? name} onChange={(e) => setTitle(e.target.value)} aria-label={t("프로젝트 이름")} />
          <p className="touch-hint">{t("부품을 고르면 배선과 시작 코드가 함께 만들어집니다. 만든 뒤 마음대로 고치세요.")}</p>
          <div className="chips ideas" role="group" aria-label={t("이런 것은 어때요?")}>
            {IDEAS.map(([label, list]) => (
              <button key={label} className={idea?.[0] === label ? "on" : ""} aria-pressed={idea?.[0] === label} onClick={() => setKinds(list)}>{label}</button>
            ))}
          </div>
          {GROUPS.map(([label, list]) => (
            <div key={label} className="new-parts" role="group" aria-label={label}>
              <span>{label}</span>
              {list.map((k) => {
                const n = count(k);
                const full = n >= RECIPES[k].max;
                return (
                  <div key={k} className={n ? "new-part on" : "new-part"} data-kind={k}>
                    <button className="name" onClick={() => (n ? drop(k) : add(k))} aria-pressed={n > 0}>{nameOf(k)}</button>
                    {n > 0 && RECIPES[k].max > 1 && (
                      <>
                        <b>{n}</b>
                        <button className="icon" onClick={() => add(k)} disabled={full} aria-label={t("{name} 하나 더", { name: nameOf(k) })}>＋</button>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <footer>
          {chosen.length > 0 && (
            <p className="new-pins" data-testid="new-pins">
              {chosen.map((d) => <span key={d.part}>{d.name} <b>{[...new Set(Object.values(d.pins))].join(" ")}</b></span>)}
            </p>
          )}
          <button onClick={() => make(defaultProject(), false)}>{t("빈 회로로")}</button>
          <button className="primary" disabled={!kinds.length} onClick={() => make(project, true)}>{t("만들기")}</button>
        </footer>
      </div>
    </div>
  );
}
