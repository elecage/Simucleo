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
import type { Task } from "../share/task";
import { Back } from "./back";
import { challengesFor } from "./challenges";
import { context, onBoard } from "./lessons";
import type { Device } from "./snippets";

type Start = "whole" | "parts" | "empty";
/** What was chosen the last time: the same choices make the same task again. */
interface Draft {
  title: string;
  note: string;
  start: Start;
  code: boolean;
  goals: string[];
  wiring: boolean;
}
export const draftKey = (id: string) => `task-draft:${id}`;

interface Props {
  /** What the circuit is kept under. */
  id: string;
  title: string;
  project: Project;
  devices: Device[];
  /** The goals reached with it. */
  done: string[];
  onSend: (task: Task, project: Project) => void;
  onClose: () => void;
}

export function TaskMaker({ id, title, project, devices, done, onSend, onClose }: Props) {
  const all = useMemo(() => challengesFor(devices), [devices]);
  const [d, setD] = useState<Draft | null>(null);
  // (Parts that are given need not be looked for.)
  const wiring = useMemo(() => checksFromWiring(context(project)).filter((c) => d?.start === "empty" || c.type !== "part"), [project, d?.start]);
  useEffect(() => {
    void idbGet<Draft>(draftKey(id)).then((old) => setD(old ?? { title, note: "", start: "whole", code: false, goals: done.filter((g) => all.some((c) => c.id === g)), wiring: true }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!d) return null;
  const set = (x: Partial<Draft>) => setD({ ...d, ...x });
  const chosen = all.filter((c) => d.goals.includes(c.id));
  // (With the whole circuit given there is no wiring to check.)
  const checks = d.start !== "whole" && d.wiring ? wiring : [];
  const { code } = project;
  const send = () => {
    void idbSet(draftKey(id), d);
    const goals = chosen.map(({ id, title, goal }) => ({ id, title, goal }));
    const name = d.title.trim() || title;
    const given = d.start === "empty" ? defaultProject() : { ...project, wires: d.start === "parts" ? [] : project.wires };
    const { code: _, ...bare } = given;
    onSend(
      {
        // The same task sent again gathers its results in one place.
        id: `task-${fnv1a(canonicalJson({ id, goals: chosen.map((c) => c.id), checks }))}${fnv1a(name)}`,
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
    <div className="overlay new-project task-maker" role="dialog" aria-label={t("과제로 내기")}>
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
              {radio("code", true, t("지금 이 코드"), t("목표를 이미 이룬 코드라면 답을 주는 셈입니다."))}
            </fieldset>
          )}
          <fieldset>
            <legend>{t("확인할 목표")}</legend>
            {all.length === 0 && <p className="touch-hint">{t("이 회로의 부품으로 낼 목표가 없습니다. 버튼이나 센서, LED를 더하거나 배선만 확인하세요.")}</p>}
            {all.map((c) => (
              <label key={c.id} className="task-choice" data-goal={c.id}>
                <input type="checkbox" checked={d.goals.includes(c.id)} onChange={(e) => set({ goals: e.target.checked ? [...d.goals, c.id] : d.goals.filter((g) => g !== c.id) })} />
                <span>{c.title}{done.includes(c.id) && <em> {t("✔ 이 회로로 이룸")}</em>}<small>{c.goal}</small></span>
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
          {!chosen.length && !checks.length && <p className="touch-hint">{t("확인할 것을 하나 넘게 고르세요.")}</p>}
          <button className="primary" disabled={!chosen.length && !checks.length} onClick={send}>{t("링크·QR 만들기")}</button>
        </footer>
      </div>
    </div>
  );
}
