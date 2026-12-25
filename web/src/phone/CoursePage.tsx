// "수업 묶음": its table of contents, how far one has come, and on from there.
import { useEffect, useState } from "react";
import { idbGet } from "../editor/project";
import { t } from "../i18n";
import { PROGRESS_KEY, type Progress } from "../lessons/progress";
import type { Lesson } from "../lessons/types";
import { itemTitle, stateOfItem, tellApart, type CourseItem, type Started } from "../share/course";
import { ConfirmButton } from "./ConfirmButton";
import { taskPart } from "./lessons";
import { loadCourses, loadStarted, type KeptCourse } from "./courses";

interface Props {
  id: string;
  lessonById: (id: string) => Lesson | undefined;
  onPick: (x: CourseItem) => void;
  onEdit: (k: KeptCourse) => void;
  onDelete: () => void;
  onClose: () => void;
}

export function CoursePage({ id, lessonById, onPick, onEdit, onDelete, onClose }: Props) {
  const [kept, setKept] = useState<KeptCourse | null | undefined>();
  const [progress, setProgress] = useState<Progress>({});
  const [started, setStarted] = useState<Started[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all([loadCourses(), idbGet<Progress>(PROGRESS_KEY), loadStarted()]).then(([all, p, s]) => {
      if (!live) return;
      setProgress(p ?? {});
      setStarted(s);
      setKept(all.find((k) => k.course.id === id) ?? null);
    });
    return () => {
      live = false;
    };
  }, [id]);
  if (kept === undefined) return null;
  const items = kept?.course.items ?? [];
  const states = items.map((x) => stateOfItem(x, progress, started));
  const apart = tellApart(items, taskPart);
  const next = states.findIndex((s) => s !== "done");
  /** On this phone there is such a lesson, and it is one for the phone. */
  const missing = (x: CourseItem) => {
    if ("task" in x) return null;
    const l = lessonById("made" in x ? x.made.id : x.lesson);
    return !l ? t("이 브라우저에 없는 레슨입니다.") : l.pcOnly ? t("PC 화면에서") : null;
  };
  /** (A lesson of one's own may go by another name since.) */
  const titleOf = (x: CourseItem) => ("made" in x && lessonById(x.made.id)?.title) || itemTitle(x, (l) => lessonById(l)?.title);
  return (
    <div className="overlay new-project course-page" role="dialog" aria-modal="true" aria-label={t("수업 묶음")}>
      <div className="overlay-box">
        <header>
          <button className="icon" onClick={onClose} aria-label={t("목록으로")}>‹</button>
          <b>{kept?.course.title ?? t("수업 묶음")}</b>
        </header>
        <div className="new-body">
          {!kept && <p role="alert">{t("이 폰에 없는 수업 묶음입니다.")}</p>}
          {kept?.course.note && <p className="task-note">{kept.course.note}</p>}
          {kept && <p data-testid="course-score"><b>{states.filter((s) => s === "done").length}/{items.length}</b> {t("했습니다.")}</p>}
          <ol className="course-items">
            {items.map((x, i) => {
              const no = missing(x);
              return (
                <li key={i}>
                  <button className="gallery-card" disabled={!!no} data-state={states[i]} data-item={i} onClick={() => onPick(x)}>
                    <span className="goal-mark" data-done={states[i] === "done"}>{states[i] === "done" ? "✔" : i + 1}</span>
                    <span>
                      <b>{titleOf(x)}</b>
                      {apart[i] && <span>{apart[i]}</span>}
                      <span className="dim">{["task" in x ? t("과제") : t("레슨"), no ?? (states[i] === "started" && t("하던 중"))].filter(Boolean).join(" · ")}</span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {kept && (
            <div className="own-do">
              {kept.own && <button onClick={() => onEdit(kept)}>{t("고치기·보내기")}</button>}
              <ConfirmButton label={t("지우기")} question={t("이 수업 묶음을 목록에서 지울까요? 하던 레슨과 과제는 그대로 남습니다.")} yes={t("지우기")} onYes={onDelete} />
            </div>
          )}
        </div>
        {next >= 0 && !missing(items[next]) && (
          <footer>
            <button className="primary" onClick={() => onPick(items[next])}>{states.some((s) => s !== "new") ? t("이어서: {title}", { title: [titleOf(items[next]), apart[next]].filter(Boolean).join(" · ") }) : t("시작하기")}</button>
          </footer>
        )}
      </div>
    </div>
  );
}
