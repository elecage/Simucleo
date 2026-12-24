// The lessons as the phone lists them, by track, with what is done.
import { useEffect, useState } from "react";
import { idbGet } from "../editor/project";
import { t } from "../i18n";
import { LESSONS } from "../lessons";
import { PROGRESS_KEY, type Progress } from "../lessons/progress";
import type { Lesson } from "../lessons/types";

const usable = LESSONS.filter((e) => !e.errors.length).map((e) => e.lesson);
const TRACKS = [...new Set(usable.map((l) => l.track))];

/** `seq`: changes when the progress may have. */
export function LessonList({ seq, onPick }: { seq: unknown; onPick: (l: Lesson) => void }) {
  const [progress, setProgress] = useState<Progress>({});
  useEffect(() => {
    let live = true;
    void idbGet<Progress>(PROGRESS_KEY).then((p) => live && setProgress(p ?? {}));
    return () => {
      live = false;
    };
  }, [seq]);
  return (
    <div className="gallery-list lesson-cards">
      {TRACKS.map((track) => {
        const list = usable.filter((l) => l.track === track);
        return (
          <section key={track ?? ""}>
            <h3>
              {track ?? t("기타")} <span className="dim">{t("{done}/{total} 완료", { done: list.filter((l) => progress[l.id]?.completedAt).length, total: list.length })}</span>
            </h3>
            <div className="gallery-cards">
              {list.map((l) => {
                const p = progress[l.id];
                return (
                  <button key={l.id} className="gallery-card" data-lesson={l.id} disabled={l.pcOnly} onClick={() => onPick(l)}>
                    <b>{p?.completedAt ? "✅ " : ""}{l.title}</b>
                    <span>{l.goal.replace(/[`*]/g, "")}</span>
                    <span className="dim">
                      {[l.level, l.minutes !== undefined && t("약 {n}분", { n: l.minutes }), l.pcOnly ? t("PC 화면에서") : p && !p.completedAt && t("하던 중")].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
