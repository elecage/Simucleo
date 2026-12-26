// "부품 상태를 글로 보기": what each part shows, in words. A screen reader
// cannot see the drawing; it is told of changes when asked to.
import { useEffect, useRef, useState } from "react";
import type { PlacedPart } from "../editor/model";
import { t } from "../i18n";
import { PART_BY_KIND } from "../parts";
import type { VisualState } from "../parts/types";
import { Blinks, isOn, stateWords } from "./stateWords";

interface Props {
  parts: PlacedPart[];
  visuals: Record<string, VisualState>;
  /** The simulated time (ms) of `visuals`. */
  now: number;
  label: (p: PlacedPart) => string;
}

export function PartStates(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="part-states" data-testid="part-states" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("부품 상태를 글로 보기")}</summary>
      {open && <States {...props} />}
    </details>
  );
}

function States({ parts, visuals, now, label }: Props) {
  const latest = useRef({ parts, visuals, label });
  latest.current = { parts, visuals, label };
  const [blinks] = useState(() => new Blinks());
  useEffect(() => {
    for (const p of parts) {
      const on = isOn(p.kind, visuals[p.id]);
      if (on !== null) blinks.add(p.id, on, now);
    }
  }, [now]); // eslint-disable-line react-hooks/exhaustive-deps
  const read = () =>
    latest.current.parts.flatMap((p) => {
      const def = PART_BY_KIND[p.kind];
      if (!def) return [];
      const words = (aloud: boolean) => stateWords(p.kind, latest.current.visuals[p.id], { ...def.props, ...p.props }, def.ranges, blinks.period(p.id), aloud);
      const say = words(false);
      return say ? [{ id: p.id, name: latest.current.label(p), say, aloud: words(true) }] : [];
    });
  const [list, setList] = useState(read);
  const [aloud, setAloud] = useState(false);
  const [news, setNews] = useState("");
  const was = useRef(list);
  useEffect(() => {
    // Once a second: no faster can it be read.
    const timer = setInterval(() => {
      const now = read();
      const changed = now.filter((x) => x.aloud && was.current.find((y) => y.id === x.id)?.aloud !== x.aloud);
      if (JSON.stringify(now) !== JSON.stringify(was.current)) setList(now);
      was.current = now;
      if (changed.length) setNews(changed.map((x) => `${x.name}: ${x.aloud}`).join(". "));
    }, 1000);
    return () => clearInterval(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {list.length ? <dl>{list.map((x) => <div key={x.id}><dt>{x.name}</dt><dd>{x.say}</dd></div>)}</dl> : <p className="touch-hint">{t("상태를 보여 줄 부품이 없습니다.")}</p>}
      <label className="task-choice">
        <input type="checkbox" checked={aloud} onChange={(e) => setAloud(e.target.checked)} />
        <span>{t("바뀔 때마다 화면 낭독기로 읽기")}<small>{t("TalkBack이나 VoiceOver를 켰을 때 씁니다. 1초에 한 번까지 읽습니다.")}</small></span>
      </label>
      <p className="unseen" aria-live="polite">{aloud ? news : ""}</p>
    </>
  );
}
