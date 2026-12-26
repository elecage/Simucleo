// "채점 중 조작" of the phone's lesson maker: what the grader does to the
// inputs, and when. (The PC's editor has the same list as JSON.)
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { lessonPlan } from "../lessons/behaviour";
import { actError, actsFor, readAct, saidStimulus, workedPart } from "../lessons/stimuli";
import type { GradeSettings, Lesson, Stimulus } from "../lessons/types";
import { TIME } from "../lessons/when";
import { Back } from "./back";
import { nameOf } from "./lessons";

const MOST = 30;

interface Props {
  lesson: Lesson;
  parts: { id: string; kind: string }[];
  /** Which one of its kind a part is, in words. */
  names: (id: string) => string;
  onBusy: (yes: boolean) => void;
  onChange: (grade: GradeSettings | undefined) => void;
}

export function Stimuli({ lesson, parts, names, onBusy, onChange }: Props) {
  const list = lesson.grade?.stimuli ?? [];
  /** The one in the form, by its place; -1: a new one. */
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => {
    onBusy(at !== null);
    return () => onBusy(false);
  }, [at, onBusy]);
  const acts = actsFor(parts.map((p) => p.kind), nameOf);
  const put = (next: Stimulus[]) => {
    const { stimuli: _, ms, ...rest } = lesson.grade ?? {};
    const stimuli = [...next].sort((a, b) => a.at - b.at);
    // (A length set by hand that would end before the last one: worked out again.)
    const enough = ms !== undefined && stimuli.every((s) => s.at < ms);
    const grade: GradeSettings = { ...rest, ...(enough ? { ms } : {}), ...(stimuli.length ? { stimuli } : {}) };
    onChange(Object.keys(grade).length ? grade : undefined);
    setAt(null);
  };
  const seconds = +(lessonPlan(lesson).ms / 1000).toFixed(1);
  const mixed = list.length > 0 && lesson.steps.some((s) => s.checks.some((c) => "when" in c && c.when && c.when.kind !== TIME));
  const early = list.some((s) => "send" in s && s.to === "hc05" && !list.some((c) => "connect" in c && c.at <= s.at));
  return (
    <details className="maker-start maker-acts" data-testid="maker-acts" open={list.length > 0 || undefined}>
      <summary>{list.length ? t("채점 중 조작 ({n})", { n: list.length }) : t("채점 중 조작")}</summary>
      <p className="touch-hint all">{t("채점하는 동안 버튼을 누르거나 센서 값을 바꿉니다. 그 뒤에 무엇이 되어야 하는지는 단계의 ‘＋ 동작 확인’에서 ‘언제’를 ‘채점하는 동안 정한 시간에만’으로 골라 정하세요.")}</p>
      {list.map((s, i) =>
        at === i ? <ActForm key={i} was={s} acts={acts} parts={parts} names={names} onDone={(x) => put(list.map((y, j) => (j === i ? x : y)))} onCancel={() => setAt(null)} /> : (
          <div key={i} className="own-goal" data-act={i}>
            <span>⏱ {saidStimulus(s, nameOf, names)}</span>
            <span className="own-do">
              {readAct(s, acts) && <button disabled={at !== null} onClick={() => setAt(i)}>{t("고치기")}</button>}
              <button disabled={at !== null} onClick={() => put(list.filter((_, j) => j !== i))}>{t("빼기")}</button>
            </span>
          </div>
        ),
      )}
      {at === -1 ? <ActForm acts={acts} parts={parts} names={names} start={list.length ? Math.max(...list.map((s) => s.at)) / 1000 + 1 : 1} onDone={(x) => put([...list, x])} onCancel={() => setAt(null)} /> : (
        <button className="add-goal" disabled={at !== null || list.length >= MOST} onClick={() => setAt(-1)}>{t("＋ 조작 더하기")}</button>
      )}
      {mixed && <p className="touch-hint all">{t("다른 ‘언제’로 하는 확인은 여기 적은 조작이 모두 끝난 뒤, 그 상태에서 이어서 합니다. 눌러서 켜고 끄는 코드라면 켜진 채로 시작할 수 있습니다.")}</p>}
      {early && <p className="touch-hint wrong">{t("블루투스로 보내기 전에 ‘블루투스 연결하기’를 먼저 넣으세요.")}</p>}
      {list.length > 0 && <p className="touch-hint all">{t("채점은 {s}초 동안 합니다. 조작에 넣은 센서는 레슨의 처음 값에서 시작하고, 끝나면 학생이 둔 값으로 돌아갑니다.", { s: seconds })}</p>}
    </details>
  );
}

function ActForm({ was, acts, parts, names, start = 1, onDone, onCancel }: { was?: Stimulus; acts: ReturnType<typeof actsFor>; parts: Props["parts"]; names: (id: string) => string; start?: number; onDone: (s: Stimulus) => void; onCancel: () => void }) {
  const read = was && readAct(was, acts);
  const first = (a: (typeof acts)[number]) => (a.needs === "hold" ? "0.2" : a.quantity ? String(+(a.quantity.start * (a.quantity.scale ?? 1)).toFixed(1)) : "");
  const [id, setId] = useState((read?.act ?? acts[0]).id);
  const act = acts.find((a) => a.id === id)!;
  const [at, setAt] = useState(String(+(was ? was.at / 1000 : start).toFixed(2)));
  const [n, setN] = useState(read ? String(read.n) : first(act));
  const [text, setText] = useState(read?.text ?? "");
  const value = { n: n.trim() === "" ? Number.NaN : Number(n), text };
  const ms = at.trim() === "" ? Number.NaN : Math.round(Number(at) * 1000);
  const wrong = actError(act, ms, value);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => void box.current?.scrollIntoView({ block: "center" }), []);
  // Which one of a kind; the first unless another is chosen.
  const same = /^(press|set):/.test(act.id) ? parts.filter((p) => p.kind === act.id.split(":")[1]) : [];
  const [chosen, setChosen] = useState(read?.part);
  const part = same.length > 1 ? workedPart(same, same[0].kind, chosen)?.id : undefined;
  const made = () => ({ ...act.make(ms, value), ...(part ? { part } : {}) }) as Stimulus;
  return (
    <div ref={box} className="goal-form" data-testid="act-form">
      <Back to={onCancel} />
      <label>
        <span>{t("무엇을")}</span>
        <select
          value={id}
          onChange={(e) => {
            const next = acts.find((a) => a.id === e.target.value)!;
            setId(next.id);
            setN(first(next));
            setText("");
          }}
        >
          {acts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>
      {same.length > 1 && (
        <label>
          <span>{t("어느 것을")}</span>
          <select value={part} onChange={(e) => setChosen(e.target.value)}>
            {same.map((p) => <option key={p.id} value={p.id}>{names(p.id)}</option>)}
          </select>
        </label>
      )}
      {act.needs === "hold" && (
        <label>
          <span>{t("얼마 동안")}</span>
          <span className="goal-value"><input type="number" inputMode="decimal" step="any" value={n} onChange={(e) => setN(e.target.value)} aria-label={t("누르는 시간 (초)")} /> {t("초")}</span>
        </label>
      )}
      {act.quantity && (
        <label>
          <span>{act.quantity.name}</span>
          <span className="goal-value"><input type="number" inputMode="decimal" step="any" value={n} onChange={(e) => setN(e.target.value)} aria-label={`${act.quantity.name} (${act.quantity.unit})`} /> {act.quantity.unit}</span>
        </label>
      )}
      {(act.needs === "text" || act.needs === "key") && (
        <label>
          <span>{act.needs === "key" ? t("키") : t("글자")}</span>
          <input value={text} maxLength={act.needs === "key" ? 1 : 80} onChange={(e) => setText(act.needs === "key" ? e.target.value.toUpperCase() : e.target.value)} autoCapitalize="off" autoCorrect="off" placeholder={act.needs === "key" ? "5" : "led on"} />
        </label>
      )}
      <label>
        <span>{t("언제")}</span>
        <span className="goal-value"><input type="number" inputMode="decimal" step="any" min={0} max={60} value={at} onChange={(e) => setAt(e.target.value)} aria-label={t("채점 시작 뒤 몇 초")} /> {t("초 뒤")}</span>
      </label>
      {act.id.startsWith("set:pir") && <p className="touch-hint all">{t("사람 감지 센서는 켜진 뒤 예열 시간 동안 아무것도 알리지 않습니다. 회로에서 정한 예열 시간보다 뒤로 정하세요.")}</p>}
      <p className={wrong ? "goal-say no" : "goal-made"} role="status">{wrong ?? saidStimulus(made(), nameOf, names)}</p>
      <div className="goal-do">
        <button className="primary" disabled={!!wrong} onClick={() => onDone(made())}>{was ? t("이대로 바꾸기") : t("조작 넣기")}</button>
        <button onClick={onCancel}>{t("취소")}</button>
      </div>
    </div>
  );
}
