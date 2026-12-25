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
import { reword } from "./words";

const files = import.meta.glob<Lesson>("../../lessons/*.json", { eager: true, import: "default" });
const english = import.meta.glob<Record<string, string>>("../../lessons/en/*.json", { eager: true, import: "default" });

/** Lines said another way on the other screen, in both languages: what stands there → what is said here. */
const here = (() => {
  const phone = currentView() === "phone";
  const korean = phoneWords as unknown as Record<string, [ko: string, en: string]>;
  const pairs = Object.values(english).flatMap((map) => Object.entries(map).flatMap(([ko, en]) => (korean[ko] ? [[en, korean[ko][1]], [ko, korean[ko][0]]] : [])));
  return new Map(pairs.map(([pc, ph]) => (phone ? [pc, ph] : [ph, pc])));
})();
/** A lesson in the words of this screen, whichever it was copied on. (A line its author changed stays.) */
export const inWordsHere = (l: Lesson): Lesson => reword(l, here);

export interface LessonEntry {
  lesson: Lesson;
  /** Problems in the file (shown in the list instead of a start button). */
  errors: string[];
}

export const LESSONS: LessonEntry[] = Object.entries(files)
  .map(([path, lesson]) => {
    const map = lang() === "en" ? english[path.replace(/\/([^/]+)$/, "/en/$1")] : undefined;
    return {
      lesson: { ...inWordsHere(map ? translateLesson(lesson, map) : lesson), id: lesson.id ?? path.replace(/^.*\/|\.json$/g, "") },
      errors: validateLesson(lesson, new Set(Object.keys(PART_BY_KIND))),
    };
  })
  .sort((a, b) => (a.lesson.order ?? 0) - (b.lesson.order ?? 0));
