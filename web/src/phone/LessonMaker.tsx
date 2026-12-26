// "레슨 만들기" on the phone: steps with an explanation and what is checked,
// about one's own circuit. What is changed is kept at once in "내 레슨"; a
// lesson of the PC's editor opens here too, and keeps what this form does not show.
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { Project } from "../editor/model";
import { projectNets } from "../editor/nets";
import { t } from "../i18n";
import { wiredPinsOf } from "../cube/wiredPins";
import { checksFromWiring } from "../lessons/fromWiring";
import { isWiring, type BehaviourCheck, type Check, type InlineProject, type Lesson, type LessonStep } from "../lessons/types";
import { MoreFields, Theory } from "../lessons/MoreFields";
import { validateLesson } from "../lessons/validate";
import { wiringLabel } from "../lessons/wiring";
import { PART_BY_KIND } from "../parts";
import { Back } from "./back";
import { ConfirmButton } from "./ConfirmButton";
import { formFits, GoalForm } from "./GoalForm";
import { context, nameOf, onBoard, partName } from "./lessons";
import { Stimuli } from "./Stimuli";
import { partsInUse, sayGoal } from "./ownGoals";
import { devicesOf, starterCode } from "./snippets";

const CheckForm = lazy(() => import("../lessons/LessonEditor").then((m) => ({ default: m.CheckForm })));
const KINDS = new Set(Object.keys(PART_BY_KIND));

interface Props {
  lesson: Lesson;
  /** The finished circuit it is about, if it is on this phone. */
  circuit: Project | null;
  /** Kept as it is typed. */
  onChange: (l: Lesson) => void;
  onTry: (l: Lesson) => void;
  onSend: (l: Lesson) => void;
  onFile: (l: Lesson) => void;
  /** With the lesson as it is. */
  onClose: (l: Lesson) => void;
}

const lines = (s: string | string[] | undefined) => (Array.isArray(s) ? s.join("\n") : (s ?? ""));
const said = (c: Check) => onBoard(c.label ?? (isWiring(c) ? wiringLabel(c, { nameOf }) : sayGoal(c)));
/** A circuit as a lesson holds it. */
export const inline = (p: Project, wires = true): InlineProject => ({
  parts: p.parts.map(({ id, kind, x, y, props }) => ({ id, kind, x, y, ...(Object.keys(props).length ? { props } : {}) })),
  wires: wires ? p.wires.map((w) => ({ id: w.id, a: w.a, b: w.b, ...(w.color ? { color: w.color } : {}), ...(w.points?.length ? { points: w.points } : {}) })) : [],
});
const devicesIn = (p: Project) => devicesOf(wiredPinsOf(p.parts, projectNets(p).map((pins) => ({ pins }))));
/** Its code, if a lesson can start from it: one file on the examples' template. */
const codeOf = (p: Project) => (p.code?.template === "hal" && p.code.files.length === 1 ? p.code.files[0].text : null);
const BASE = "hal-blinky.elf";

/** A lesson about a circuit, to begin with. */
export const lessonAbout = (id: string, title: string, p: Project): Lesson => ({
  id,
  order: 200,
  title,
  level: t("초급"),
  goal: "",
  start: { project: inline(p) },
  code: { example: BASE, main: starterCode(devicesIn(p), title) },
  steps: [{ title: "", text: "", checks: [] }],
});

/** What is still to be written; the format itself is checked after that. */
export function lacks(l: Lesson): string[] {
  const out = [
    ...(l.title.trim() ? [] : [t("레슨 이름을 쓰세요.")]),
    ...(l.goal.trim() ? [] : [t("무엇을 하는 레슨인지 한 줄로 쓰세요.")]),
    ...l.steps.flatMap((s, i) => (s.title.trim() ? [] : [t("{n}번째 단계의 제목을 쓰세요.", { n: i + 1 })])),
    ...(l.steps.some((s) => s.checks.length) ? [] : [t("확인할 것을 하나 이상 넣으세요. 하나도 없으면 학생이 레슨을 끝낼 수 없습니다.")]),
  ];
  return out.length ? out : validateLesson(l, KINDS);
}

export function LessonMaker({ lesson, circuit, onChange, onTry, onSend, onFile, onClose }: Props) {
  const [l, setL0] = useState(lesson);
  const setL = (f: (old: Lesson) => Lesson) => setL0((old) => ({ ...f(old), changed: new Date().toISOString() }));
  /** Something is in a form that is not put in yet. */
  const [checking, setBusy] = useState(false);
  const [acting, setActing] = useState(false);
  const busy = checking || acting;
  const latest = useRef({ l, kept: l, onChange });
  latest.current = { ...latest.current, l, onChange };
  const keep = () => {
    const now = latest.current;
    if (now.l !== now.kept) {
      now.kept = now.l;
      now.onChange(now.l);
    }
  };
  useEffect(() => {
    const timer = setTimeout(keep, 300);
    return () => clearTimeout(timer);
  }, [l]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const hide = () => document.hidden && keep();
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      keep();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** The step that is open. */
  const [open, setOpen] = useState(0);
  const set = (x: Partial<Lesson>) => setL((old) => ({ ...old, ...x }));
  const setStep = (i: number, x: Partial<LessonStep>) => setL((old) => ({ ...old, steps: old.steps.map((s, j) => (j === i ? { ...s, ...x } : s)) }));
  const move = (i: number, d: number) => {
    const steps = [...l.steps];
    [steps[i], steps[i + d]] = [steps[i + d], steps[i]];
    set({ steps });
    setOpen(i + d);
  };

  // ---- what the student starts with
  const given = typeof l.start === "object" && "project" in l.start ? l.start.project : null;
  const start = l.finished || (typeof l.start === "object" && "example" in l.start) ? "keep" : !given ? "empty" : given.wires.length ? "whole" : "parts";
  const now = useMemo(() => circuit && { whole: inline(circuit), parts: inline(circuit, false) }, [circuit]);
  const old = !!now && !!given && (start === "whole" || start === "parts") && JSON.stringify(given) !== JSON.stringify(now[start]);
  const setStart = (s: typeof start) => set({ start: s === "empty" ? "empty" : { project: now![s as "whole" | "parts"] } });
  const mine = circuit && codeOf(circuit);
  const starter = useMemo(() => circuit && starterCode(devicesIn(circuit), l.title), [circuit]); // eslint-disable-line react-hooks/exhaustive-deps
  const main = l.code?.main === undefined ? null : lines(l.code.main);
  // (The name of the lesson stands in the starter's first lines.)
  const body = (s: string | null) => s?.slice(s.indexOf("#include")) ?? "";
  const code = !l.code ? (l.firmware ? "keep" : "none") : main === null ? "keep" : body(main) === body(starter) ? "starter" : main === mine ? "mine" : "keep";
  const setCode = (main: string | null) =>
    setL(({ code: _, firmware: __, ...rest }) => ({ ...rest, ...(main === null ? {} : { code: { example: BASE, main } }) }));
  const choice = (name: string, on: boolean, label: string, say: string, to: () => void) => (
    <label className="task-choice">
      <input type="radio" name={name} checked={on} onChange={to} />
      <span>{label}<small>{say}</small></span>
    </label>
  );

  // ---- what can be checked
  /** The parts goals can be about: of the circuit, or those the lesson names. */
  const parts = useMemo(() => {
    if (circuit) return partsInUse(devicesIn(circuit), circuit.parts);
    const there = (given?.parts ?? []).map((p) => ({ id: p.id, kind: p.kind, props: p.props ?? {} }));
    const named = l.steps.flatMap((s) => s.checks).flatMap((c) => ("kind" in c ? [c.kind] : c.type === "series" ? c.through.map((x) => x.split(":")[0]) : []));
    return [...there, ...[...new Set(named)].filter((k) => !there.some((p) => p.kind === k)).map((kind) => ({ id: kind, kind, props: {} }))];
  }, [circuit, given, l.steps]);
  /** "스위치 2 (D3)". */
  const partWords = (id: string) => {
    if (!parts.some((p) => p.id === id)) return id;
    const pins = circuit ? [...new Set(Object.values(devicesIn(circuit).find((d) => d.part === id)?.pins ?? {}))] : [];
    return partName(id, parts) + (pins.length ? ` (${pins.join(", ")})` : "");
  };
  const wiring = useMemo(() => (circuit ? checksFromWiring(context(circuit)) : []).filter((c) => start === "empty" || c.type !== "part"), [circuit, start]);
  const used = new Set(l.steps.flatMap((s) => s.checks.map((c) => JSON.stringify(c))));
  const unused = start === "whole" ? [] : wiring.filter((c) => !used.has(JSON.stringify(c)));
  const wrong = busy ? [t("만들던 확인 항목이나 조작을 먼저 넣거나 취소하세요.")] : lacks(l);
  const [tried, setTried] = useState(false);
  const go = (f: (l: Lesson) => void) => () => {
    setTried(true);
    if (wrong.length) return;
    keep();
    f(l);
  };

  return (
    <div className="overlay new-project task-maker lesson-maker" role="dialog" aria-modal="true" aria-label={t("레슨 만들기")}>
      <Back to={() => onClose(l)} />
      <div className="overlay-box">
        <header>
          <b>{t("레슨 만들기")}</b>
          <button className="icon" onClick={() => onClose(l)} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          <p className="touch-hint">{t("고친 것은 바로 ‘내 레슨’에 저장됩니다.")}</p>
          <input value={l.title} maxLength={60} placeholder={t("레슨 이름")} onChange={(e) => set({ title: e.target.value })} aria-label={t("레슨 이름")} />
          <textarea value={l.goal} maxLength={300} rows={2} placeholder={t("무엇을 하는 레슨인지 한 줄로")} onChange={(e) => set({ goal: e.target.value })} aria-label={t("레슨 소개")} />
          <details className="maker-start">
            <summary>{t("학생이 받는 회로와 코드")}</summary>
            {!circuit && <p className="touch-hint">{t("이 레슨을 만들 때 쓴 회로가 이 폰에 없어 바꿀 수 없습니다. 레슨에 든 회로를 그대로 씁니다.")}</p>}
            {circuit && (
              <>
                <fieldset>
                  <legend>{t("학생이 받는 회로")}</legend>
                  {start === "keep" && choice("lesson-start", true, t("지금 담긴 회로"), t("PC에서 고른 예제 회로입니다."), () => {})}
                  {choice("lesson-start", start === "whole", t("완성된 회로"), t("코드만 고칩니다."), () => setStart("whole"))}
                  {choice("lesson-start", start === "parts", t("부품만"), t("선은 학생이 잇습니다."), () => setStart("parts"))}
                  {choice("lesson-start", start === "empty", t("빈 보드"), t("부품도 학생이 놓습니다."), () => setStart("empty"))}
                  {old && <p className="touch-hint">{t("이 레슨을 만든 뒤에 내 회로가 바뀌었습니다.")} <button onClick={() => setStart(start)}>{t("지금 회로로 바꾸기")}</button></p>}
                </fieldset>
                <fieldset>
                  <legend>{t("학생이 받는 코드")}</legend>
                  {code === "keep" && choice("lesson-code", true, t("지금 담긴 코드"), t("이 레슨에 이미 들어 있는 코드입니다."), () => {})}
                  {choice("lesson-code", code === "starter", t("시작 코드"), t("회로의 부품을 읽고 켜는 짧은 코드에서 시작합니다. 이것만으로 통과하는 목표도 있으니 ‘해 보기’로 확인하세요."), () => setCode(starter))}
                  {mine !== null && choice("lesson-code", code === "mine", t("지금 내 코드"), t("목표를 이미 달성한 코드라면 답을 주는 셈입니다."), () => setCode(mine))}
                  {choice("lesson-code", code === "none", t("없음"), t("배선만 하는 레슨입니다. 동작은 확인하지 않습니다."), () => setCode(null))}
                  {circuit.code && mine === null && <p className="touch-hint">{t("내 코드는 파일이 여럿이거나 설정 도구로 만들어 레슨에 담을 수 없습니다.")}</p>}
                </fieldset>
              </>
            )}
          </details>
          {l.steps.map((s, i) => (
            <section key={i} className={i === open ? "goal on" : "goal"} data-step={i}>
              <button className="goal-head" aria-expanded={i === open} onClick={() => (busy ? setTried(true) : setOpen(i === open ? -1 : i))}>
                <span className="goal-mark">{i + 1}</span> {s.title || t("(제목 없음)")} <em>{t("확인 {n}개", { n: s.checks.length })}</em>
              </button>
              {i === open && (
                <div className="goal-body">
                  <input value={s.title} maxLength={80} placeholder={t("단계 제목")} onChange={(e) => setStep(i, { title: e.target.value })} aria-label={t("단계 제목")} />
                  <textarea value={lines(s.text)} rows={4} placeholder={t("설명: 무엇을 어떻게 하는지")} onChange={(e) => setStep(i, { text: e.target.value })} aria-label={t("설명")} />
                  <p className="touch-hint">{t("**굵게**, `코드`, 줄 앞에 - 를 쓰면 목록이 됩니다.")}</p>
                  <Theory step={s} onChange={(x) => setStep(i, x)} />
                  <textarea value={lines(s.hint)} rows={2} placeholder={t("힌트 (안 써도 됩니다)")} onChange={(e) => setStep(i, { hint: e.target.value || undefined })} aria-label={t("힌트")} />
                  <Checks checks={s.checks} parts={parts} unused={unused} code={code !== "none"} onBusy={setBusy} onChange={(checks) => setStep(i, { checks })} />
                  <div className="own-do">
                    <button disabled={busy || i === 0} onClick={() => move(i, -1)}>{t("단계 위로")}</button>
                    <button disabled={busy || i === l.steps.length - 1} onClick={() => move(i, 1)}>{t("단계 아래로")}</button>
                    {l.steps.length > 1 && (
                      <ConfirmButton
                        label={t("단계 지우기")}
                        question={t("‘{title}’ 단계를 지울까요?", { title: s.title })}
                        yes={t("지우기")}
                        onYes={() => {
                          set({ steps: l.steps.filter((_, j) => j !== i) });
                          setOpen(Math.max(0, i - 1));
                        }}
                      />
                    )}
                  </div>
                </div>
              )}
            </section>
          ))}
          <button
            className="add-goal"
            disabled={busy || l.steps.length >= 30}
            onClick={() => {
              set({ steps: [...l.steps, { title: "", text: "", checks: [] }] });
              setOpen(l.steps.length);
            }}
          >
            {t("＋ 단계 더하기")}
          </button>
          <MoreFields lesson={l} onChange={set} />
          {code !== "none" && <Stimuli lesson={l} parts={parts} names={partWords} onBusy={setActing} onChange={(grade) => setL(({ grade: _, ...rest }) => ({ ...rest, ...(grade ? { grade } : {}) }))} />}
          <button className="add-goal" onClick={go(onFile)}>{t("💾 레슨 파일로 저장 (PC의 레슨 편집기에서도 열립니다)")}</button>
        </div>
        <footer>
          {tried && wrong.length > 0 && <p className="touch-hint wrong" role="alert">{wrong[0]}</p>}
          <button onClick={go(onTry)}>{t("해 보기")}</button>
          <button className="primary" onClick={go(onSend)}>{t("링크·QR 만들기")}</button>
        </footer>
      </div>
    </div>
  );
}

interface ChecksProps {
  checks: Check[];
  parts: ReturnType<typeof partsInUse>;
  /** Wiring checks of the circuit that are in no step yet. */
  unused: Check[];
  /** There is a program whose doings can be checked. */
  code: boolean;
  onBusy: (yes: boolean) => void;
  onChange: (c: Check[]) => void;
}

/** What one step checks. */
function Checks({ checks, parts, unused, code, onBusy, onChange }: ChecksProps) {
  /** The one in a form, by its place; -1: a new one. */
  const [at, setAt] = useState<number | null>(null);
  const [wires, setWires] = useState<Set<number> | null>(null);
  const inGoalForm = (c: Check | undefined) => !c || (!isWiring(c) && formFits(c));
  const busy = wires !== null || (at !== null && inGoalForm(checks[at]));
  useEffect(() => {
    onBusy(busy);
    return () => onBusy(false);
  }, [busy, onBusy]);
  const change = (i: number, c: Check) => onChange(checks.map((x, j) => (j === i ? c : x)));
  const form = (i: number) => {
    const c = checks[i];
    if (inGoalForm(c))
      return (
        <GoalForm
          key={i}
          check={c as BehaviourCheck | undefined}
          parts={parts}
          timed
          onDone={(made) => {
            if (c) change(i, made);
            else onChange([...checks, made]);
            setAt(null);
          }}
          onCancel={() => setAt(null)}
        />
      );
    return (
      <div key={i} className="goal-form">
        <Suspense fallback={<p>{t("불러오는 중…")}</p>}>
          <ul className="editor-checks">
            <CheckForm c={c} onChange={(x) => change(i, x)} onRemove={() => (onChange(checks.filter((_, j) => j !== i)), setAt(null))} />
          </ul>
        </Suspense>
        <button onClick={() => setAt(null)}>{t("다 됨")}</button>
      </div>
    );
  };
  return (
    <div className="maker-checks">
      <b>{t("확인할 것")}</b>
      {checks.map((c, i) =>
        at === i ? form(i) : (
          <div key={i} className="own-goal" data-check={i}>
            <span>{isWiring(c) ? "🔌" : "▶"} {said(c)}</span>
            <span className="own-do">
              <button onClick={() => setAt(i)}>{t("고치기")}</button>
              <button onClick={() => onChange(checks.filter((_, j) => j !== i))}>{t("빼기")}</button>
            </span>
          </div>
        ),
      )}
      {at === -1 && form(-1)}
      {wires && (
        <div className="goal-form" data-testid="wire-checks">
          {unused.map((c, i) => (
            <label key={i} className="task-choice">
              <input
                type="checkbox"
                checked={wires.has(i)}
                onChange={(e) => setWires(new Set(e.target.checked ? [...wires, i] : [...wires].filter((x) => x !== i)))}
              />
              <span>{said(c)}</span>
            </label>
          ))}
          <div className="goal-do">
            <button
              className="primary"
              disabled={!wires.size}
              onClick={() => {
                onChange([...checks, ...unused.filter((_, i) => wires.has(i))]);
                setWires(null);
              }}
            >
              {t("{n}개 넣기", { n: wires.size })}
            </button>
            <button onClick={() => setWires(null)}>{t("취소")}</button>
          </div>
        </div>
      )}
      {at === null && !wires && (
        <div className="own-do">
          {code && <button onClick={() => setAt(-1)}>{t("＋ 동작 확인")}</button>}
          {unused.length > 0 && <button onClick={() => setWires(new Set(unused.map((_, i) => i)))}>{t("＋ 배선 확인 ({n})", { n: unused.length })}</button>}
        </div>
      )}
    </div>
  );
}
