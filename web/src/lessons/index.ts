/// <reference types="vite/client" />
// The lessons bundled with the site: every web/lessons/*.json, in `order`.
// On an English page (M34) each is shown through web/lessons/en/<file>.json.
// The phone screen says some lines its own way (web/lessons/phone/words.json).
import phoneWords from "../../lessons/phone/words.json";
import { lang } from "../i18n/index.ts";
import { translateLesson } from "../i18n/lessons.ts";
import { PART_BY_KIND } from "../parts";
import { currentView } from "../phone/view";
import type { Lesson } from "./types";
import { validateLesson } from "./validate";

const files = import.meta.glob<Lesson>("../../lessons/*.json", { eager: true, import: "default" });
const english = import.meta.glob<Record<string, string>>("../../lessons/en/*.json", { eager: true, import: "default" });

/** A line about the PC's screen → what the phone says instead: Korean, English. */
const onPhone = Object.fromEntries(
  currentView() === "phone" ? Object.entries(phoneWords as unknown as Record<string, [string, string]>).map(([pc, [ko, en]]) => [pc, lang() === "en" ? en : ko]) : [],
);

export interface LessonEntry {
  lesson: Lesson;
  /** Problems in the file (shown in the list instead of a start button). */
  errors: string[];
}

export const LESSONS: LessonEntry[] = Object.entries(files)
  .map(([path, lesson]) => {
    const map = { ...(lang() === "en" ? english[path.replace(/\/([^/]+)$/, "/en/$1")] : {}), ...onPhone };
    return {
      lesson: { ...translateLesson(lesson, map), id: lesson.id ?? path.replace(/^.*\/|\.json$/g, "") },
      errors: validateLesson(lesson, new Set(Object.keys(PART_BY_KIND))),
    };
  })
  .sort((a, b) => (a.lesson.order ?? 0) - (b.lesson.order ?? 0));
