// Goals a teacher words: a check of the lessons' grader (blink, level,
// console, …) by the kind of part, tried on whatever pins the student wired.
import { behaviourLabel, evaluateBehaviour, literalOf, windowMs } from "../lessons/behaviour";
import { TIME } from "../lessons/when.ts";
import type { BehaviourCheck } from "../lessons/types";
import { planGrade } from "../lessons/when";
import { shortName } from "../lessons/wiring";
import { fnv1a } from "../lessons/progress";
import { canonicalJson } from "../lessons/integrity";
import { t } from "../i18n";
import type { Project } from "../editor/model";
import type { TaskGoal } from "../share/task";
import { challengesFor, type Act, type Challenge } from "./challenges.ts";
import { nameOf } from "./lessons";
import type { Device } from "./snippets";

const short = (kind: string) => shortName({ nameOf }, kind);
export const sayGoal = (c: BehaviourCheck) => c.label || behaviourLabel(c, short);
/** An LCD has these three in places of its own: how a string of C says them. (Octal: hex would take a letter after it along.) */
export function lcdInCode(kind: string, text: string): string {
  if (kind !== "lcd-i2c" || !/[°µΩ]/.test(text)) return "";
  const code = text.replace(/[\\"]/g, "\\$&").replace(/[°µΩ]/g, (c) => ({ "°": "\\337", "µ": "\\344", "Ω": "\\364" })[c]!);
  return t("LCD는 °, µ, Ω를 다르게 씁니다. 코드에는 이렇게 쓰세요: {code}", { code: `"${code}"` });
}
export const ownGoal = (check: BehaviourCheck): TaskGoal => ({ id: `own${fnv1a(canonicalJson(check))}`, title: sayGoal(check), goal: "", check });

/** What is not in the goal's own words: how long it is looked at, where that decides. */
export const watched = (c: BehaviourCheck): string =>
  c.type === "console" && (c.count ?? 1) > 1 && c.when?.kind === TIME
    ? [t("{s}초 동안 나온 횟수를 셉니다.", { s: +((c.when.to! - c.when.from!) / 1000).toFixed(1) }), c.when.to! - c.when.from! < 1000 * c.count! + 200 ? t("1초마다 나오는 글을 {n}번 세려면 {s}초 넘게 잡으세요.", { n: c.count!, s: c.count! + 0.2 }) : ""].filter(Boolean).join(" ")
  : c.type === "display" && c.when?.kind === TIME ? t("정한 시간이 끝날 때도 나와 있어야 합니다.")
  : c.type === "console" && (c.count ?? 1) > 1 ? t("{s}초 동안 나온 횟수를 셉니다.", { s: Math.round(windowMs(c) / 1000) })
  : c.type === "level" && c.when?.how === "tap" ? t("손을 뗀 뒤 약 2초 동안 그 상태가 이어져야 합니다.")
  : "";

type Part = Pick<Project["parts"][number], "id" | "kind" | "props">;
/** Switched by another part (a relay): on no pin of the board. */
const INDIRECT = new Set(["fan-5v", "solenoid-lock"]);
/** The parts a goal can be about: those the board is wired to. */
export const partsInUse = (devices: Device[], parts: Part[]): Part[] => parts.filter((p) => INDIRECT.has(p.kind) || devices.some((d) => d.part === p.id));

/** The goal, tried like the others; null: a part it needs is not wired yet. */
export function ownChallenge({ id, title, check }: TaskGoal, devices: Device[], parts: Part[]): Challenge | null {
  if (!check) return null;
  const used = partsInUse(devices, parts);
  const ids = (kind: string, color?: string) => used.filter((p) => p.kind === kind && (!color || p.props.color === color)).map((p) => p.id);
  if ("kind" in check && !ids(check.kind, "color" in check ? check.color : undefined).length) return null;
  const by = check.when?.kind;
  if (by && by !== "B1" && !ids(by).length) return null;
  const base = check.when ? 0 : windowMs(check) + 500;
  const plan = planGrade([check], base, windowMs, undefined, (kind, prop) => used.find((p) => p.kind === kind)?.props[prop]);
  const acts = plan.stimuli.flatMap((s): Act[] => {
    if ("press" in s) {
      const press = s.press === "B1" ? "B1" : ids(s.press)[0];
      return [{ at: s.at, press, down: true }, { at: s.at + s.ms!, press, down: false }];
    }
    return "set" in s ? [{ at: s.at, set: ids(s.set.kind)[0], props: { [s.set.prop]: Number(s.set.value) } }] : [];
  });
  return {
    id,
    title: check ? sayGoal(check) : title,
    goal: check.type === "display" ? lcdInCode(check.kind, literalOf(check.text ?? "") ?? "") : check.type === "console" ? [t("대소문자와 띄어쓰기까지 같아야 합니다."), watched(check)].filter(Boolean).join(" ") : watched(check),
    hint: "",
    ms: plan.ms,
    acts,
    judge: (_, __, rec) => {
      if (!rec) return t("실행한 기록이 없습니다.");
      const span = plan.span(check);
      // (What the start-up does is not the program yet.)
      const r = evaluateBehaviour(check, rec.part(span && check.when ? span : [check.type === "level" || check.type === "blink" ? 500 : 0, plan.ms]), ids, short);
      return r.pass ? null : (r.hint ?? t("아직 아닙니다."));
    },
  };
}

/** A task's goals that can be tried with this circuit. */
export function challengesOf(goals: TaskGoal[], devices: Device[], parts: Part[]): Challenge[] {
  const all = challengesFor(devices);
  return goals.flatMap((g) => (g.check ? ownChallenge(g, devices, parts) : all.find((c) => c.id === g.id)) ?? []);
}
