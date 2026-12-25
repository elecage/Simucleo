// "과제": what is asked, how far one has come, and sending it to the teacher.
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { idbGet, idbSet } from "../editor/project";
import { t } from "../i18n";
import { seal } from "../lessons/integrity";
import { STUDENT_KEY, type ResultsFile } from "../lessons/progress";
import { evaluateWiring, wiringLabel } from "../lessons/wiring";
import { changedSince, taskResults, type TaskWork } from "../share/task";
import { ReplyNote } from "../share/ReplyNote";
import { Challenges } from "./Challenges";
import { context, onBoard } from "./lessons";
import { challengesOf } from "./ownGoals";

type Props = Omit<ComponentProps<typeof Challenges>, "only" | "changed" | "head" | "foot"> & {
  work: TaskWork;
  onSend: (r: ResultsFile) => void;
};

export function TaskPanel({ work, onSend, ...rest }: Props) {
  const { task } = work;
  const { parts, wires } = rest.project;
  const wiring = useMemo(() => {
    if (!task.wiring.length) return [];
    const ctx = context({ parts, wires });
    return task.wiring.map((c) => {
      const r = evaluateWiring(c, ctx);
      return { label: onBoard(c.label ?? wiringLabel(c, ctx)), pass: r.pass, hint: onBoard(c.hint ?? r.hint ?? "") };
    });
  }, [task, parts, wires]);
  const [student, setStudent] = useState("");
  useEffect(() => void idbGet<string>(STUDENT_KEY).then((s) => typeof s === "string" && setStudent((x) => x || s)), []);
  const passed = wiring.filter((c) => c.pass).length + task.goals.filter((g) => rest.done.includes(g.id)).length;
  const total = wiring.length + task.goals.length;
  const changed = useMemo(() => changedSince(work, rest.done, rest.project, challengesOf(task.goals, rest.devices, rest.project.parts).map((c) => c.id)), [work, task, rest.done, rest.project, rest.devices]);
  const next = wiring.find((c) => !c.pass);
  return (
    <Challenges
      {...rest}
      only={task.goals}
      changed={changed}
      head={
        <>
          <p>
            <b className="task-title">{task.title}</b> <b data-testid="task-score">{passed}/{total}</b>
          </p>
          <ReplyNote to={task.id} startedAt={work.startedAt} />
          {task.note && <p className="task-note">{task.note}</p>}
          {wiring.length > 0 && (
            <section className="task-wiring" data-testid="task-wiring">
              <b>{t("배선")}</b>
              <ul>
                {wiring.map((c, i) => (
                  <li key={i} data-pass={c.pass}>{c.pass ? "✔" : "○"} {c.label}</li>
                ))}
              </ul>
              {next && <p className="hint">{next.hint} <button onClick={rest.onWiring}>{t("배선하러 가기")}</button></p>}
            </section>
          )}
        </>
      }
      foot={
        <section className="task-send">
          <label>
            {t("내 이름")}
            <input
              value={student}
              maxLength={40}
              placeholder={t("예: 3학년 2반 7번 김하나")}
              onChange={(e) => {
                setStudent(e.target.value);
                void idbSet(STUDENT_KEY, e.target.value);
              }}
            />
          </label>
          <button className="primary" disabled={!student.trim()} onClick={() => void seal(taskResults(work, wiring, rest.done, changed, student, new Date().toISOString())).then(onSend)}>
            {t("📤 선생님께 보내기")}
          </button>
          <p className="hint">{!student.trim() ? t("이름을 써야 보낼 수 있습니다.") : changed.length ? t("고친 뒤 다시 확인하지 않은 목표가 있습니다. 선생님께도 그렇게 보입니다.") : passed < total ? t("다 하지 못해도 보낼 수 있고, 나중에 다시 보내도 됩니다.") : t("모두 했습니다. 보내세요!")}</p>
        </section>
      }
    />
  );
}
