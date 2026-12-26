// "이 폰 점검하기": the results as a text to copy. Pure; test/phone-check.test.ts.
import { t } from "../i18n/index.ts";

export const ITEMS = ["speed", "store", "build", "tilt", "mic", "camera", "shake"] as const;
export type Item = (typeof ITEMS)[number];
/** `null`: not tried. */
export interface Outcome {
  ok: boolean | null;
  say: string;
}
export type Outcomes = Partial<Record<Item, Outcome>>;

export const itemName = (i: Item): string =>
  ({ speed: t("시뮬레이션 속도"), store: t("저장"), build: t("코드 빌드"), tilt: t("기울이기"), mic: t("마이크"), camera: t("카메라"), shake: t("진동") })[i];

export function checkText(outcomes: Outcomes, about: { agent: string; screen: string; text: number }): string {
  return [
    t("Simucleo 폰 점검 결과"),
    ...ITEMS.map((i) => {
      const o = outcomes[i];
      const mark = !o || o.ok === null ? "–" : o.ok ? "✔" : "✘";
      return `${mark} ${itemName(i)}: ${o?.say || t("해 보지 않음")}`;
    }),
    t("화면 {screen}, 글자 크기 {n}%", { screen: about.screen, n: Math.round(about.text * 100) }),
    about.agent,
  ].join("\n");
}
