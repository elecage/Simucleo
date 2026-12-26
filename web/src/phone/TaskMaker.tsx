// "과제로 내기": one's own circuit as a task for others. What they start
// from, what is checked; sent as a link or a QR code.
import { useEffect, useMemo, useState } from "react";
import { defaultProject, type Project } from "../editor/model";
import { idbGet, idbSet } from "../editor/project";
import { t } from "../i18n";
import { checksFromWiring } from "../lessons/fromWiring";
import { canonicalJson } from "../lessons/integrity";
import { fnv1a } from "../lessons/progress";
import { wiringLabel } from "../lessons/wiring";
import type { Task, TaskGoal } from "../share/task";
import { Back } from "./back";
import { challengesFor } from "./challenges";
import { ConfirmButton } from "./ConfirmButton";
import { GoalForm } from "./GoalForm";
import { context, onBoard } from "./lessons";
import { ownGoal, partsInUse, sayGoal } from "./ownGoals";
import type { Device } from "./snippets";

type Start = "whole" | "parts" | "empty";
/** What was chosen the last time: the same choices make the same task again. */
interface Draft {
  title: string;
  note: string;
  start: Start;
  code: boolean;
  goals: string[];
  /** Those worded by the teacher. */
  own?: TaskGoal[];
  wiring: boolean;
}
export const draftKey = (id: string) => `task-draft:${id}`;
/** The goals made for the task of a circuit: tried in its "도전" tab too. */
export const draftGoals = async (id: string): Promise<TaskGoal[]> => (await idbGet<Draft>(draftKey(id)))?.own ?? [];

interface Props {
  /** What the circuit is kept under. */
  id: string;
  title: string;
  project: Project;
  devices: Device[];
  /** The goals reached with it. */
  done: string[];
  onSend: (task: Task, project: Project) => void;
  /** Try one of the own goals with this circuit. */
  onTry: (own: TaskGoal[], id: string) => void;
  onClose: () => void;
}

export function TaskMaker({ id, title, project, devices, done, onSend, onTry, onClose }: Props) {
  const all = useMemo(() => challengesFor(devices), [devices]);
  const [d, setD] = useState<Draft | null>(null);
  /** The own goal in the form; "": a new one. */
  const [making, setMaking] = useState<string | null>(null);
  // (Parts that are given need not be looked for.)
  const wiring = useMemo(() => checksFromWiring(context(project)).filter((c) => d?.start === "empty" || c.type !== "part"), [project, d?.start]);
  useEffect(() => {
    void idbGet<Draft>(draftKey(id)).then((old) => setD(old ?? { title, note: "", start: "whole", code: false, goals: done.filter((g) => all.some((c) => c.id === g)), wiring: true }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null;
  // (Kept as it is typed, like a lesson.)
  const set = (x: Partial<Draft>) => {
    const next = { ...d, ...x };
    setD(next);
    void idbSet(draftKey(id), next);
  };
  const own = d.own ?? [];
  const canTry = !!project.code?.built;
  const chosen = all.filter((c) => d.goals.includes(c.id));
  // (With the whole circuit given there is no wiring to check.)
  const checks = d.start !== "whole" && d.wiring ? wiring : [];
  const { code } = project;
  const send = () => {
    const goals = [...own.map((g) => ownGoal(g.check!)), ...chosen.map(({ id, title, goal }) => ({ id, title, goal }))];
    const name = d.title.trim() || title;
    const given = d.start === "empty" ? defaultProject() : { ...project, wires: d.start === "parts" ? [] : project.wires };
    const { code: _, ...bare } = given;
    onSend(
      {
        // The same task sent again gathers its results in one place.
        id: `task-${fnv1a(canonicalJson({ id, goals: goals.map((c) => c.id), checks }))}${fnv1a(name)}`,
        title: name,
        note: d.note.trim(),
        goals,
        wiring: checks,
      },
      d.code && code ? { ...bare, code: { ...code, built: undefined } } : bare,
    );
  };
  const radio = <K extends "start" | "code">(key: K, value: Draft[K], label: string, say: string) => (
    <label className="task-choice">
      <input type="radio" name={key} checked={d[key] === value} onChange={() => set({ [key]: value } as Partial<Draft>)} />
      <span>{label}<small>{say}</small></span>
    </label>
  );
  return (
    <div className="overlay new-project task-maker" role="dialog" aria-modal="true" aria-label={t("과제로 내기")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("과제로 내기")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          <input value={d.title} maxLength={60} placeholder={title} onChange={(e) => set({ title: e.target.value })} aria-label={t("과제 이름")} />
          <textarea value={d.note} maxLength={1000} rows={3} placeholder={t("학생에게 할 말 (안 써도 됩니다)")} onChange={(e) => set({ note: e.target.value })} aria-label={t("학생에게 할 말")} />
          <fieldset>
            <legend>{t("학생이 받는 회로")}</legend>
            {radio("start", "whole", t("완성된 회로"), t("코드만 고칩니다."))}
            {radio("start", "parts", t("부품만"), t("선은 학생이 잇습니다."))}
            {radio("start", "empty", t("빈 보드"), t("부품도 학생이 놓습니다."))}
          </fieldset>
          {code && (
            <fieldset>
              <legend>{t("학생이 받는 코드")}</legend>
              {radio("code", false, t("없음"), t("학생이 회로에 맞는 시작 코드를 만들어 고칩니다."))}
              {radio("code", true, t("지금 이 코드"), t("목표를 이미 달성한 코드라면 답을 주는 셈입니다."))}
            </fieldset>
          )}
          <fieldset>
            <legend>{t("확인할 목표")}</legend>
            {own.map((g) => making === g.id ? null : (
              <div key={g.id} className="own-goal" data-goal={g.id}>
                <b>{sayGoal(g.check!)}</b>
                {done.includes(g.id) && <em>{t("✔ 이 회로로 통과")}</em>}
                <span className="own-do">
                  <button disabled={!canTry} onClick={() => onTry(own, g.id)}>{t("내 회로로 해 보기")}</button>
                  <button onClick={() => setMaking(g.id)}>{t("고치기")}</button>
                  <ConfirmButton label={t("빼기")} question={t("이 목표를 뺄까요?")} yes={t("빼기")} onYes={() => set({ own: own.filter((x) => x !== g) })} />
                </span>
              </div>
            ))}
            {own.length > 0 && !canTry && <p className="touch-hint">{t("코드 탭에서 빌드하면 ‘내 회로로 해 보기’를 쓸 수 있습니다.")}</p>}
            {own.length > 0 && !(d.code && code) && <p className="touch-hint all">{t("학생은 시작 코드를 받아 시작합니다. ‘버튼을 누르면 켜진다’처럼 시작 코드만으로 통과하는 목표도 있으니, 다른 목표도 함께 넣으세요.")}</p>}
            {making !== null ? (
              <GoalForm
                key={making}
                check={own.find((g) => g.id === making)?.check}
                parts={partsInUse(devices, project.parts)}
                onDone={(check) => {
                  const goal = ownGoal(check);
                  const next = making ? own.map((g) => (g.id === making ? goal : g)) : [...own, goal];
                  set({ own: next.filter((g, i) => next.findIndex((x) => x.id === g.id) === i) });
                  setMaking(null);
                }}
                onCancel={() => setMaking(null)}
              />
            ) : (
              <button className="add-goal" disabled={own.length >= 15} onClick={() => setMaking("")}>{t("＋ 목표 직접 만들기")}</button>
            )}
            {all.length === 0 && <p className="touch-hint">{t("이 회로의 부품으로 미리 만들어 둔 목표는 없습니다. 직접 만들거나, 배선만 확인하세요.")}</p>}
            {all.map((c) => (
              <label key={c.id} className="task-choice" data-goal={c.id}>
                <input type="checkbox" checked={d.goals.includes(c.id)} onChange={(e) => set({ goals: e.target.checked ? [...d.goals, c.id] : d.goals.filter((g) => g !== c.id) })} />
                <span>{c.title}{done.includes(c.id) && <em> {t("✔ 이 회로로 통과")}</em>}<small>{c.goal}</small></span>
              </label>
            ))}
          </fieldset>
          {d.start !== "whole" && wiring.length > 0 && (
            <fieldset>
              <legend>{t("배선 확인")}</legend>
              <label className="task-choice">
                <input type="checkbox" checked={d.wiring} onChange={(e) => set({ wiring: e.target.checked })} />
                <span>{t("내 회로와 같은 핀에 이었는지 확인")}<small>{t("켜면 학생의 자동 배선이 꺼집니다. 끄면 어느 핀에 이어도 됩니다.")}</small></span>
              </label>
              {d.wiring && (
                <details>
                  <summary>{t("확인하는 배선 {n}개", { n: wiring.length })}</summary>
                  <ul>{wiring.map((c, i) => <li key={i}>{onBoard(wiringLabel(c, context(project)))}</li>)}</ul>
                </details>
              )}
            </fieldset>
          )}
        </div>
        <footer>
          {!chosen.length && !own.length && !checks.length && <p className="touch-hint">{t("확인할 것을 하나 이상 고르세요.")}</p>}
          {making !== null && <p className="touch-hint">{t("만들던 목표를 넣거나 취소한 뒤에 보낼 수 있습니다.")}</p>}
          <button className="primary" disabled={(!chosen.length && !own.length && !checks.length) || making !== null} onClick={send}>{t("링크·QR 만들기")}</button>
        </footer>
      </div>
    </div>
  );
}
