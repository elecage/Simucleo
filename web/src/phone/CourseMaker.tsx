// "수업 묶음 만들기" (선생님): lessons and tasks put in an order. Kept as it is
// typed, like a lesson.
import { useEffect, useState } from "react";
import { taskPart } from "./lessons";
import { lang, t } from "../i18n";
import type { Lesson } from "../lessons/types";
import { itemTitle, tellApart, MAX_ITEMS, type Course, type CourseItem } from "../share/course";
import { Back } from "./back";
import { loadSent, newerOf, type SentTask } from "./sentTasks";

interface Props {
  course: Course;
  /** Those everybody has. */
  bundled: Lesson[];
  mine: Lesson[];
  onChange: (c: Course) => void;
  onSend: (c: Course) => void;
  onClose: () => void;
}

/** Tells tasks of one name apart. */
const sentAt = (at: number) => t("{time}에 보냄", { time: new Date(at).toLocaleString(lang() === "ko" ? "ko-KR" : "en-US", { dateStyle: "short", timeStyle: "short" }) });

export function CourseMaker({ course, bundled, mine, onChange, onSend, onClose }: Props) {
  const [c, setC] = useState(course);
  const [sent, setSent] = useState<SentTask[]>([]);
  const [tried, setTried] = useState(false);
  useEffect(() => void loadSent().then(setSent), []);
  const set = (x: Partial<Course>) => {
    const next = { ...c, ...x, changed: new Date().toISOString() };
    setC(next);
    onChange(next);
  };
  const add = (x: CourseItem) => set({ items: [...c.items, x] });
  const move = (i: number, d: number) => {
    const items = [...c.items];
    [items[i], items[i + d]] = [items[i + d], items[i]];
    set({ items });
  };
  const titleOf = (id: string) => bundled.find((l) => l.id === id)?.title;
  const full = c.items.length >= MAX_ITEMS;
  const has = (test: (x: CourseItem) => boolean) => c.items.some(test);
  const own = mine.filter((l) => !has((x) => "made" in x && x.made.id === l.id));
  const tasks = sent.filter((s) => !has((x) => "task" in x && x.task.id === s.task.id));
  /** (Not if that one is in the course as well: then they are two tasks.) */
  const newer = (x: CourseItem) => {
    const s = "task" in x ? newerOf(x.task.id, sent) : undefined;
    return s && tasks.includes(s) ? s : undefined;
  };
  const tracks = [...new Set(bundled.map((l) => l.track ?? t("기타")))];
  const wrong = !c.title.trim() ? t("묶음 이름을 쓰세요.") : !c.items.length ? t("레슨이나 과제를 하나 이상 넣으세요.") : null;
  const apart = tellApart(c.items, taskPart);
  return (
    <div className="overlay new-project task-maker course-maker" role="dialog" aria-modal="true" aria-label={t("수업 묶음 만들기")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("수업 묶음 만들기")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          <p className="touch-hint">{t("고친 것은 바로 저장됩니다.")}</p>
          <input value={c.title} maxLength={60} placeholder={t("묶음 이름 (예: 3주차 수업)")} onChange={(e) => set({ title: e.target.value })} aria-label={t("묶음 이름")} />
          <textarea value={c.note} maxLength={1000} rows={2} placeholder={t("학생에게 할 말 (안 써도 됩니다)")} onChange={(e) => set({ note: e.target.value })} aria-label={t("학생에게 할 말")} />
          <b>{t("하는 순서")}</b>
          {!c.items.length && <p className="touch-hint">{t("아래에서 골라 넣으세요.")}</p>}
          <ol className="course-items" data-testid="course-items">
            {c.items.map((x, i) => {
              const when = "task" in x && c.items.some((y, j) => j !== i && "task" in y && y.task.title === x.task.title) && sent.find((s) => s.task.id === x.task.id)?.at;
              return (
              <li key={i} className="own-goal">
                <b>{i + 1}. {itemTitle(x, titleOf)}</b> <small>{"task" in x ? t("과제") : t("레슨")}{when && ` · ${sentAt(when)}`}</small>{apart[i] && <small> {apart[i]}</small>}
                <span className="own-do">
                  <button disabled={i === 0} onClick={() => move(i, -1)} aria-label={t("{title|을/를} 위로", { title: itemTitle(x, titleOf) })}>↑</button>
                  <button disabled={i === c.items.length - 1} onClick={() => move(i, 1)} aria-label={t("{title|을/를} 아래로", { title: itemTitle(x, titleOf) })}>↓</button>
                  <button onClick={() => set({ items: c.items.filter((_, j) => j !== i) })}>{t("빼기")}</button>
                </span>
                {newer(x) && (
                  <span className="course-newer">
                    <small>{t("이 회로로 더 나중에 보낸 과제가 있습니다: {title}", { title: newer(x)!.task.title })}</small>
                    <button onClick={() => set({ items: c.items.map((y, j) => (j === i ? { task: newer(x)!.task, project: JSON.parse(newer(x)!.project) } : y)) })}>{t("바꾸기")}</button>
                  </span>
                )}
              </li>
              );
            })}
          </ol>
          <fieldset disabled={full} className="course-add">
            <legend>{t("넣을 것")}</legend>
            <b>{t("보낸 과제")}</b>
            {!sent.length && <p className="touch-hint">{t("‘과제로 내기’에서 링크를 한 번 만든 과제가 여기에 나옵니다.")}</p>}
            {sent.length > 0 && !tasks.length && <p className="touch-hint">{t("모두 넣었습니다.")}</p>}
            {tasks.map((s) => <button key={s.task.id} onClick={() => add({ task: s.task, project: JSON.parse(s.project) })}>＋ {s.task.title}{sent.some((x) => x !== s && x.task.title === s.task.title) && <small> {[sentAt(s.at), s.task.note.trim().split("\n")[0].slice(0, 40)].filter(Boolean).join(" · ")}</small>}</button>)}
            <b>{t("내 레슨")}</b>
            {!mine.length && <p className="touch-hint">{t("‘내 것’에서 만든 레슨이 여기에 나옵니다.")}</p>}
            {mine.length > 0 && !own.length && <p className="touch-hint">{t("모두 넣었습니다.")}</p>}
            {own.map((l) => <button key={l.id} onClick={() => add({ made: l })}>＋ {l.title}</button>)}
            <b>{t("기본 실습")}</b>
            <select
              value=""
              aria-label={t("기본 실습")}
              onChange={(e) => e.target.value && add({ lesson: e.target.value })}
            >
              <option value="">{t("골라서 넣기…")}</option>
              {tracks.map((track) => (
                <optgroup key={track} label={track}>
                  {bundled.filter((l) => (l.track ?? t("기타")) === track && !has((x) => "lesson" in x && x.lesson === l.id)).map((l) => <option key={l.id} value={l.id}>{l.title}</option>)}
                </optgroup>
              ))}
            </select>
          </fieldset>
        </div>
        <footer>
          {tried && wrong && <p className="touch-hint wrong" role="alert">{wrong}</p>}
          <button
            className="primary"
            onClick={() => {
              setTried(true);
              if (!wrong) onSend(c);
            }}
          >
            {t("링크·파일로 보내기")}
          </button>
        </footer>
      </div>
    </div>
  );
}
