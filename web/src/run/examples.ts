// The bundled examples as public/examples/index.json lists them
// (scripts/examples.mjs, texts from scripts/catalog.mjs).
import { lang, t } from "../i18n/index.ts";

export interface ExampleText {
  title: string;
  /** What it does, in one line. */
  summary: string;
  /** What to operate once it runs. */
  tryIt: string[];
}

export interface Example {
  name: string;
  file: string;
  description: string;
  category?: string;
  /** 1 easy – 3 hard. */
  level?: number;
  ko?: ExampleText;
  en?: ExampleText;
  /** Indexes in `tryIt` that only the PC screen can do. */
  pcOnly?: number[];
  /** Those done in the phone screen's "보드 속" tab. */
  inside?: number[];
  /** false: the firmware never reads the board's button B1. */
  b1?: boolean;
  /** A project file with the wiring this firmware expects. */
  project?: string;
  /** M33: the code tab can start from it (its main.c, and its other files, under examples/src/). */
  code?: { template: "hal" | "rtos"; main: string; more?: string[] };
  /** M37: files to send to the board (the console's XMODEM transfer), under examples/. */
  files?: { file: string; description: string }[];
}

export const CATEGORY_ORDER = ["start", "home", "life", "robot", "tool", "sensor", "output", "motor", "system", "lesson"];
export const CATEGORY_LABEL: Record<string, string> = {
  start: t("처음 시작하기"),
  home: t("스마트홈"),
  life: t("생활 속 장치"),
  robot: t("로봇"),
  tool: t("계측·기록 응용"),
  sensor: t("센서·입력 기초"),
  output: t("표시·소리 기초"),
  motor: t("모터 제어"),
  system: t("통신·시스템"),
  lesson: t("실습 완성본"),
};

/** The example's texts in this page's language. */
export const exampleText = (ex: Example): ExampleText => ex[lang()] ?? { title: ex.name, summary: ex.description, tryIt: [] };

/** Everything the example suggests needs the PC screen. */
export const forPc = (ex: Example): boolean => !!ex.pcOnly?.length && ex.pcOnly.length === exampleText(ex).tryIt.length;

/** Does every word of `query` occur in the example's texts (either language) or name? */
export function matchesExample(ex: Example, query: string): boolean {
  const hay = [ex.name, ex.description, ex.ko?.title, ex.ko?.summary, ex.en?.title, ex.en?.summary, CATEGORY_LABEL[ex.category ?? ""]].join(" ").toLowerCase();
  return query.toLowerCase().split(/\s+/).every((w) => hay.includes(w));
}

/** The examples by category, in the window's order; ones without a category last. */
export function groupExamples(examples: Example[]): [string, Example[]][] {
  const out: [string, Example[]][] = CATEGORY_ORDER.map((c) => [CATEGORY_LABEL[c], examples.filter((e) => e.category === c)]);
  out.push([t("그 밖에"), examples.filter((e) => !e.category || !CATEGORY_ORDER.includes(e.category))]);
  return out.filter(([, list]) => list.length);
}
