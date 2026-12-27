// "도전": what to try next with one's own project, and whether it is done.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isStale } from "../code/project";
import { t } from "../i18n";
import type { Project } from "../editor/model";
import { warningText } from "../sim/warnings";
import type { Runner } from "../sim/useRunner";
import { elfKey } from "../upload/attach";
import { Recording } from "../lessons/behaviour";
import { challengesFor, type Challenge, type Sample } from "./challenges";
import { challengesOf, sayGoal } from "./ownGoals";
import type { TaskGoal } from "../share/task";
import type { Device } from "./snippets";

interface Props {
  runner: Runner;
  project: Project;
  devices: Device[];
  /** The goals reached, by id. */
  done: string[];
  onDone: (id: string) => void;
  /** Put a value of a part; not a change of the circuit to keep. */
  onProps: (part: string, props: Record<string, string | number>) => void;
  onCode: () => void;
  onWiring: () => void;
  /** Those of a task: only these, said by the task where the parts for one are not wired yet. */
  only?: TaskGoal[];
  /** The teacher's own for a task to be: before the others. */
  own?: TaskGoal[];
  /** The one open at first. */
  first?: string;
  /** Reached, but with another circuit or code than now. */
  changed?: string[];
  head?: ReactNode;
  foot?: ReactNode;
  /** A goal is tried and not reached. */
  onMissed?: (id: string) => void;
  /** A goal is tried. */
  onTry?: () => void;
  /** A try is going on, or no more. */
  onTrying?: (on: boolean) => void;
}

export function Challenges({ runner, project, devices, done, onDone, onProps, onCode, onWiring, only, own, first, changed, head, foot, onMissed, onTry, onTrying }: Props) {
  const list = useMemo(() => {
    if (only) return challengesOf(only, devices, project.parts);
    return [...challengesOf(own ?? [], devices, project.parts), ...challengesFor(devices)];
  }, [devices, only, own, project.parts]);
  // The parts of a task are wired: on to its goals.
  const some = list.length > 0;
  useEffect(() => setOpen((o) => o ?? list.find((c) => !done.includes(c.id))?.id ?? null), [some]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = only?.filter((g) => !list.some((c) => c.id === g.id)) ?? [];
  const [open, setOpen] = useState<string | null>(() => first ?? list.find((c) => !done.includes(c.id))?.id ?? null);
  const [trying, setTrying] = useState<{ id: string; at: number } | null>(null);
  const [said, setSaid] = useState<{ id: string; why: string | null } | null>(null);
  const cancel = useRef<(() => void) | null>(null);
  useEffect(() => () => cancel.current?.(), []);
  const { code } = project;
  const built = !!code?.built && !!runner.firmwareBytes && elfKey(runner.firmwareBytes) === code.built.key;
  // What was found is about the program as it was.
  useEffect(() => setSaid(null), [code?.files]);

  const busy = !!trying;
  useEffect(() => {
    if (!busy) return;
    onTrying?.(true);
    return () => onTrying?.(false);
  }, [busy]); // eslint-disable-line react-hooks/exhaustive-deps
  const attempt = (c: Challenge) => {
    cancel.current?.();
    onTry?.();
    setSaid(null);
    setTrying({ id: c.id, at: 0 });
    const samples: Sample[] = [];
    let text = "";
    const rec = new Recording();
    let start: number | null = null;
    const todo = [...c.acts].sort((a, b) => a.at - b.at);
    const down = new Set<string>();
    // The parts go back to where they were.
    const before = new Map(todo.flatMap((a) => ("set" in a ? [[a.set, { ...project.parts.find((p) => p.id === a.set)!.props }] as const] : [])));
    const epoch = (Date.now() % 1_000_000_000) + 1;
    // (As in a lesson's grading: a frame must not swallow a press, and nobody goes on from a breakpoint.)
    runner.setSpeedCap(1);
    runner.holdBreaks(true);
    const stop = () => {
      cancel.current = null;
      off();
      runner.setSpeedCap(Infinity);
      runner.holdBreaks(false);
      for (const id of down) runner.press(id, false);
      for (const [id, props] of before) onProps(id, props);
      setTrying(null);
    };
    const off = runner.onFrame((e) => {
      if (e.epoch !== epoch || !cancel.current) return;
      start ??= e.frame.timeMs;
      const at = e.frame.timeMs - start;
      samples.push({ t: at, parts: e.frame.parts });
      text += e.console;
      rec.add(e.frame, e.console);
      while (todo.length && todo[0].at <= at) {
        const a = todo.shift()!;
        if ("set" in a) onProps(a.set, a.props);
        else {
          runner.press(a.press, a.down);
          if (a.down) down.add(a.press);
          else down.delete(a.press);
        }
      }
      setTrying({ id: c.id, at });
      if (at < c.ms && !e.frame.stopped) return;
      stop();
      const why = e.frame.stopped ? `${t("펌웨어가 멈췄습니다.")} ${warningText(e.frame.stopped)}` : c.judge(samples, text, rec);
      setSaid({ id: c.id, why });
      if (why === null) onDone(c.id);
      else onMissed?.(c.id);
    });
    cancel.current = stop;
    // What is true from the start is so before the program runs.
    while (todo.length && todo[0].at <= 0 && "set" in todo[0]) {
      const a = todo.shift() as { set: string; props: Record<string, number> };
      onProps(a.set, a.props);
    }
    runner.resetEpoch(epoch);
    runner.run();
  };

  if (!list.length && !only)
    return (
      <div className="goals" data-testid="goals">
        <p>{t("이 부품으로 할 도전이 아직 없습니다. 버튼이나 센서, LED를 더하면 여기에 나옵니다.")}</p>
        <button onClick={onWiring}>{t("배선에서 부품 더하기")}</button>
      </div>
    );
  const reached = list.filter((c) => done.includes(c.id)).length;
  const next = list.find((c) => !done.includes(c.id));
  return (
    <div className="goals" data-testid="goals">
      {head}
      {!only && <p>
        {t("코드를 고쳐 목표를 달성하고, 시뮬레이터로 확인하세요.")} <b>{reached}/{list.length}</b>
      </p>}
      {list.map((c, i) => {
        const [on, ok] = [open === c.id, done.includes(c.id)];
        const now = trying?.id === c.id ? trying : null;
        return (
          <section key={c.id} className={on ? "goal on" : "goal"} data-goal={c.id} data-done={ok}>
            <button className="goal-head" aria-expanded={on} onClick={() => setOpen(on ? null : c.id)}>
              <span className="goal-mark">{ok ? "✔" : i + 1}</span> {c.title}{ok && changed?.includes(c.id) && <em>{t("고친 뒤 다시 확인하세요")}</em>}
            </button>
            {on && (
              <div className="goal-body">
                {c.goal && <p>{c.goal}</p>}
                {c.hint && <details>
                  <summary>{t("힌트")}</summary>
                  <p>{c.hint}</p>
                </details>}
                {!code || !built || isStale(code) ? (
                  <p className="goal-say">
                    {code ? t("코드 탭에서 빌드한 뒤에 확인할 수 있습니다.") : t("먼저 코드 탭에서 시작 코드를 만드세요.")} <button onClick={onCode}>{t("코드 고치러 가기")}</button>
                  </p>
                ) : (
                  <div className="goal-do">
                    {now ? (
                      <>
                        <progress max={c.ms} value={now.at} aria-label={t("확인하는 중")} />
                        <button onClick={() => cancel.current?.()}>{t("그만")}</button>
                      </>
                    ) : (
                      <>
                        <button className="primary" disabled={!!trying} onClick={() => attempt(c)}>{t("확인하기 ({s}초)", { s: Math.ceil(c.ms / 1000) })}</button>
                        <button onClick={onCode}>{t("코드 고치러 가기")}</button>
                      </>
                    )}
                  </div>
                )}
                {now && <p className="hint">{t("시뮬레이터가 부품을 대신 움직이며 봅니다.")}</p>}
                {said?.id === c.id && (
                  <p className={said.why === null ? "goal-say ok" : "goal-say no"} role="status">
                    {said.why ?? t("해냈습니다!")}{" "}
                    {said.why === null && next && next.id !== c.id && <button onClick={() => setOpen(next.id)}>{t("다음 목표: {title}", { title: next.title })}</button>}
                  </p>
                )}
              </div>
            )}
          </section>
        );
      })}
      {waiting.map((g) => (
        <section key={g.id} className="goal on" data-goal={g.id} data-done={done.includes(g.id)}>
          <div className="goal-body waiting">
            <b>{done.includes(g.id) && "✔ "}{g.check ? sayGoal(g.check) : g.title}</b>
            {changed?.includes(g.id) && <p className="goal-say no">{t("고친 뒤 다시 확인하세요")}</p>}
            {g.goal && <p>{g.goal}</p>}
            <p className="goal-say">{t("이 목표에 쓰는 부품을 먼저 이으세요. 다 이으면 확인할 수 있습니다.")} <button onClick={onWiring}>{t("배선하러 가기")}</button></p>
          </div>
        </section>
      ))}
      {foot}
    </div>
  );
}
