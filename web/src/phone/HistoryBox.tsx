// "이전 상태로": the circuit and its code as they were at each build that worked.
import { useEffect, useState } from "react";
import { parse } from "../editor/project";
import type { Project } from "../editor/model";
import { t } from "../i18n";
import { Back } from "./back";
import { ConfirmBox } from "./ConfirmButton";
import { loadStates, type State } from "./work";

interface Props {
  id: string;
  project: Project;
  onPick: (s: State) => void;
  onClose: () => void;
}

/** Lines of one that the other does not have. */
function differing(a: string, b: string): string[] {
  const left = new Map<string, number>();
  for (const l of b.split("\n")) left.set(l, (left.get(l) ?? 0) + 1);
  return a.split("\n").filter((l) => {
    const n = left.get(l) ?? 0;
    if (n) left.set(l, n - 1);
    return !n && l.trim();
  });
}
const codeOf = (p: Project) => p.code?.files.map((f) => f.text).join("\n") ?? "";
const circuitOf = (p: Project) => JSON.stringify([p.parts.map(({ id, kind, x, y }) => [id, kind, x, y]), p.wires.map((w) => [w.a, w.b])]);

function when(at: number): string {
  const d = new Date(at);
  const time = d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString()} ${time}`;
}

/** (One that came with a backup says when it was changed, not when it came.) */
const changed = (s: State) => (typeof s.left === "string" && s.work.at) || s.at;

export function HistoryBox({ id, project, onPick, onClose }: Props) {
  const [states, setStates] = useState<(State & { project: Project })[] | null>(null);
  const [asking, setAsking] = useState<State | null>(null);
  useEffect(() => void loadStates(id).then((all) => setStates(all.map((s) => ({ ...s, project: parse(s.work.project).project })).reverse())), [id]);
  const about = (p: Project) => {
    const [there, here] = [differing(codeOf(p), codeOf(project)), differing(codeOf(project), codeOf(p))];
    const lines = Math.max(there.length, here.length);
    const parts = p.parts.length - project.parts.length;
    const said = [
      lines ? t("코드 {n}줄 다름", { n: lines }) : "",
      parts ? t("부품 {n}개", { n: parts > 0 ? `+${parts}` : `−${-parts}` }) : circuitOf(p) !== circuitOf(project) ? t("배선 다름") : "",
    ].filter(Boolean);
    return (
      <>
        <span>{said.length ? said.join(" · ") : t("지금과 같음")}</span>
        {there[0] && <code>{there[0].trim()}</code>}
      </>
    );
  };
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={t("이전 상태로 돌아가기")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Back to={onClose} />
      <div className="overlay-box confirm-box history-box">
        <b>{t("이전 상태로 돌아가기")}</b>
        <p className="hint">{t("빌드에 성공할 때마다 회로와 코드를 남겨 둡니다 (최근 12번). 돌아가도 지금 것이 목록에 남습니다.")}</p>
        {states?.length === 0 && <p>{t("아직 없습니다. 코드 탭에서 빌드에 성공하면 생깁니다.")}</p>}
        <ul>
          {states?.map((s) => (
            <li key={s.at}>
              <button onClick={() => setAsking(s)}>
                <b>{when(changed(s))}</b> {about(s.project)} {s.left && <em>{s.left === "backup" ? t("백업에서") : s.left === "before" ? t("되살리기 전") : t("돌아가기 직전")}</em>}
              </button>
            </li>
          ))}
        </ul>
        <button onClick={onClose}>{t("닫기")}</button>
      </div>
      {asking && <ConfirmBox question={t("{when}의 회로와 코드로 돌아갈까요?", { when: when(changed(asking)) })} yes={t("돌아가기")} onYes={() => onPick(asking)} onNo={() => setAsking(null)} />}
    </div>
  );
}
