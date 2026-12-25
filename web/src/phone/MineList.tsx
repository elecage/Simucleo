// "내 것": the circuits and the lessons this phone keeps for its user, and
// where files come in.
import { useEffect, useRef, useState } from "react";
import { lang, t } from "../i18n";
import type { LessonEntry } from "../lessons";
import type { Lesson } from "../lessons/types";
import { ConfirmButton } from "./ConfirmButton";
import { loadCourses, type KeptCourse } from "./courses";
import { listMine, type MyCircuit } from "./work";

const when = (at: number) => new Date(at).toLocaleString(lang() === "ko" ? "ko-KR" : "en-US", { dateStyle: "medium", timeStyle: "short" });

interface Props {
  /** Changes when the circuits may have. */
  seq: unknown;
  lessons: LessonEntry[];
  onFile: (f: File) => void;
  onPick: (id: string) => void;
  /** "결과 모아 보기". */
  onResults: () => void;
  onBackup: () => void;
  onLesson: (l: Lesson) => void;
  onRemoveLesson: (id: string) => void;
  /** Make a lesson of one of the circuits, or change one. */
  onMakeLesson: (circuit: string) => void;
  onEditLesson: (l: Lesson) => void;
  onCopyLesson: (l: Lesson) => void;
  onCourse: (id: string) => void;
  onMakeCourse: () => void;
}

export function MineList({ seq, lessons, onFile, onPick, onResults, onBackup, onLesson, onRemoveLesson, onMakeLesson, onEditLesson, onCopyLesson, onCourse, onMakeCourse }: Props) {
  const [mine, setMine] = useState<MyCircuit[] | null>(null);
  const [courses, setCourses] = useState<KeptCourse[]>([]);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let live = true;
    void listMine().then((l) => live && setMine(l));
    void loadCourses().then((l) => live && setCourses(l));
    return () => {
      live = false;
    };
  }, [seq]);
  return (
    <div className="gallery-list lesson-cards" data-testid="mine">
      <div className="mine-new">
        <button onClick={() => file.current?.click()}>{t("📂 파일 열기")}</button>
        <button onClick={onBackup}>{t("🧳 백업·옮기기")}</button>
        <button onClick={onResults}>{t("👩‍🏫 결과 모아 보기")}</button>
        <input
          ref={file}
          type="file"
          hidden
          data-testid="file-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) onFile(f);
          }}
        />
      </div>
      <section>
        <h3>{t("내 회로")}</h3>
        {mine?.length === 0 && <p className="hint">{t("‘새 프로젝트 만들기’로 시작하거나, PC 화면에서 저장한 프로젝트 파일(.simucleo.json)을 여세요. 예제는 열어서 ⋯ 메뉴의 ‘내 회로로 복사’로 가져옵니다.")}</p>}
        <div className="gallery-cards">
          {mine?.map((c) => (
            <button key={c.id} className="gallery-card" data-mine={c.id} onClick={() => onPick(c.id)}>
              <b>{c.name || t("(이름 없음)")}</b>
              {c.task?.note && <span>{c.task.note.slice(0, 60)}</span>}
              <span className="dim">{c.task && `📝 ${t("과제")} · `}{when(c.at)}</span>
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>{t("내 레슨")}</h3>
        {lessons.length === 0 && <p className="hint">{t("선생님이 준 레슨 링크나 파일(.json)을 열면 여기에 나옵니다.")}</p>}
        <div className="gallery-cards">
          {lessons.map(({ lesson: l, errors }) => (
            <div key={l.id} className="mine-lesson">
              <button className="gallery-card" data-lesson={l.id} disabled={errors.length > 0 || l.pcOnly} onClick={() => onLesson(l)}>
                <b>{l.title || l.id}</b>
                <span>{errors[0] ?? l.goal.replace(/[`*]/g, "")}</span>
                <span className="dim">{[l.level, l.pcOnly && t("PC 화면에서")].filter(Boolean).join(" · ")}</span>
              </button>
              <div className="mine-do">
              <button onClick={() => onEditLesson(l)}>{t("고치기·보내기")}</button>
              <button onClick={() => onCopyLesson(l)}>{t("복사")}</button>
              <ConfirmButton label={t("지우기")} question={t("레슨 '{title}'을(를) 이 폰에서 지울까요?", { title: l.title })} yes={t("지우기")} onYes={() => onRemoveLesson(l.id)} />
              </div>
            </div>
          ))}
        </div>
        <details className="result-more make-lesson">
          <summary>{t("＋ 레슨 만들기 (선생님)")}</summary>
          <p className="hint">{mine?.length ? t("어느 회로로 만들까요? 완성된 회로에서 시작하면 배선과 동작을 골라서 확인할 수 있습니다.") : t("먼저 레슨에 쓸 회로를 ‘새 프로젝트 만들기’로 만드세요.")}</p>
          {mine?.map((c) => <button key={c.id} onClick={() => onMakeLesson(c.id)}>{c.name || t("(이름 없음)")}</button>)}
        </details>
      </section>
      <section aria-label={t("수업 묶음")}>
        <h3>{t("수업 묶음")}</h3>
        {courses.length === 0 && <p className="hint">{t("레슨과 과제 여러 개를 차례대로 하는 묶음입니다. 선생님이 준 링크나 파일을 열면 여기에 나옵니다.")}</p>}
        <div className="gallery-cards">
          {courses.map(({ course: c, own }) => (
            <button key={c.id} className="gallery-card" data-course={c.id} onClick={() => onCourse(c.id)}>
              <b>🎒 {c.title || t("(이름 없음)")}</b>
              <span className="dim">{[t("{n}개", { n: c.items.length }), own && t("내가 만듦")].filter(Boolean).join(" · ")}</span>
            </button>
          ))}
        </div>
        <button className="add-goal" onClick={onMakeCourse}>{t("＋ 수업 묶음 만들기 (선생님)")}</button>
      </section>
    </div>
  );
}
