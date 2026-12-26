// "결과 모아 보기" for the teacher: who has done what, per task or lesson.
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { CHANGED, entryKey, INTEGRITY_KO, lessonCell, mergeResults, parseResults, tableCsv, tableRows, type LoadedResult } from "../lessons/teacher";
import { PART_BY_KIND } from "../parts";
import { slug } from "../run/ProjectMenu";
import { decodeShare, findFragments } from "../share/link";
import { sent } from "../share/replies";
import { about, type Reply } from "../share/reply";
import { Back } from "./back";
import { ClassBox } from "./ClassBox";
import { ConfirmButton } from "./ConfirmButton";
import { handOver } from "./handOver";
import { addResults, dropResults, handedIn, loadResults, ofStudent, type Handed, type Kept } from "./results";

const when = (h: Handed) => {
  const at = Date.parse(h.result.file.exportedAt);
  return Number.isNaN(at) ? "" : new Date(at).toLocaleString();
};

interface Props {
  /** Open a student's circuit. */
  onOpen: (link: string, student: string) => void;
  /** Send a word back. */
  onReply: (r: Reply) => void;
  onClose: () => void;
}

export function PhoneResults({ onOpen, onReply, onClose }: Props) {
  const [all, setAll] = useState<Kept[] | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [said, setSaid] = useState<string[]>([]);
  const file = useRef<HTMLInputElement>(null);
  const refresh = async () => setAll(await loadResults());
  useEffect(() => void refresh(), []);
  const handed = useMemo(() => handedIn(all ?? []), [all]);
  const merged = useMemo(() => mergeResults(handed.map((h) => h.result)), [handed]);
  /** The last that came first. */
  const lessons = [...merged.lessons].reverse();
  const lesson = lessons.find((l) => l.id === picked) ?? lessons[0];
  const rows = lesson ? tableRows(merged, { lesson: lesson.id }).filter((r) => r.cells[lesson.id]) : [];
  const shaky = rows.filter((r) => Object.values(r.cells[lesson!.id]!.steps).some((s) => s.changed)).length;
  const finished = rows.filter((r) => r.cells[lesson!.id]!.completed).length;

  const add = async (found: { link?: string; result: LoadedResult }[]) => {
    const good = found.filter((f): f is Kept => !!f.result.file);
    const before = (await loadResults()).length;
    await addResults(good);
    const now = await loadResults();
    setAll(now);
    const last = good.at(-1)?.result.file.lessons.at(-1);
    if (last) setPicked(last.id);
    setSaid([
      ...(good.length ? [now.length > before ? t("결과 {n}개를 더했습니다.", { n: now.length - before }) : t("이미 있는 결과입니다.")] : []),
      ...found.filter((f) => !f.result.file).map((f) => `${f.result.source}: ${f.result.error}`),
    ]);
  };
  const paste = async () => {
    const links = findFragments(text);
    if (!links.length) return setSaid([t("붙여 넣은 글에 Simucleo 링크가 없습니다.")]);
    const bad = (i: number, error: string): LoadedResult => ({ source: t("링크 {n}", { n: i + 1 }), kind: "json", integrity: "unverified", error });
    await add(
      await Promise.all(
        links.map((link, i) =>
          decodeShare(link, PART_BY_KIND).then(
            (r) => ({ link, result: r.result ?? bad(i, t("이 링크에는 실습 결과가 없습니다 (회로만 든 공유 링크)")) }),
            (e: Error) => ({ link, result: bad(i, e.message) }),
          ),
        ),
      ),
    );
    setText("");
  };
  const files = async (list: File[]) => {
    const read = await Promise.all(list.map(async (f) => parseResults(f.name, await f.text())));
    await add(read.flat().map((result) => ({ result })));
  };

  return (
    <div className="overlay new-project phone-results" role="dialog" aria-modal="true" aria-label={t("결과 모아 보기")}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("결과 모아 보기")}</b>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="new-body">
          {said.length > 0 && <div role="status">{said.map((s, i) => <p key={i} className="touch-hint">{s}</p>)}</div>}
          {all?.length === 0 && (
            <p className="touch-hint">{t("학생이 ‘선생님께 보내기’로 보낸 링크를 이 폰에서 열면 여기에 모입니다. 링크가 든 글을 아래에 붙여 넣어도 됩니다. 결과는 이 폰에만 있습니다.")}</p>
          )}
          {all !== null && lessons.length === 0 && <ClassBox merged={merged} />}
          {lessons.length > 1 && (
            <div className="chips ideas" role="group" aria-label={t("과제와 실습")}>
              {lessons.map((l) => <button key={l.id} className={l === lesson ? "on" : ""} aria-pressed={l === lesson} onClick={() => setPicked(l.id)}>{l.title}</button>)}
            </div>
          )}
          {lesson && (
            <>
              <p className="results-sum" data-testid="results-sum">
                <b>{lesson.title}</b> {t("{n}명 중 {k}명이 모두 했습니다.", { n: rows.length, k: finished })}{shaky > 0 && ` ${t("통과한 뒤 고친 학생이 {k}명입니다.", { k: shaky })}`}
              </p>
              <ClassBox merged={merged} lesson={lesson} />
              {rows.map((r) => {
                const e = merged.entries[entryKey(r.student, lesson.id)];
                const cell = lessonCell(e);
                const [last, ...before] = ofStudent(handed, lesson.id, r.student);
                const changed = Object.values(cell.steps).some((s) => s.changed);
                return (
                  <details key={r.student} className="result-card" data-student={r.student}>
                    <summary>
                      <span className="goal-mark" data-done={cell.completed}>{cell.completed ? "✔" : ""}</span>
                      <b>{r.student}</b>
                      {changed && <span className="badge unverified">{CHANGED}</span>}
                      {e.integrity !== "verified" && <span className={`badge ${e.integrity}`}>{INTEGRITY_KO[e.integrity]}</span>}
                      <span>{cell.passed}/{cell.total}</span>
                    </summary>
                    {last.twin && <p className="touch-hint">⚠ {t("같은 이름으로 따로 시작한 결과가 또 있습니다. 다른 학생이거나, 처음부터 다시 한 것입니다.")}</p>}
                    <ul>
                      {e.lesson.checks.map((c, i) => (
                        <li key={i} data-pass={c.pass && !c.pending}>
                          {c.pass && !c.pending ? "✔" : "✘"} {String(c.label ?? "")}
                          {c.pass && c.changed === true && <small> · {CHANGED}</small>}
                        </li>
                      ))}
                    </ul>
                    <p className="touch-hint">{[when(last), e.lesson.attempts ? t("확인 {n}번", { n: e.lesson.attempts }) : ""].filter(Boolean).join(" · ")}</p>
                    <Answer to={last} title={lesson.title} onSend={onReply} />
                    {before.length > 0 && (
                      <details className="result-more">
                        <summary>{t("이전에 낸 것 {n}개", { n: before.length })}</summary>
                        {before.map((h, i) => (
                          <p key={i} className="touch-hint">
                            {when(h)} · {h.result.file.lessons[0].checks.filter((c) => c.pass && !c.pending).length}/{h.result.file.lessons[0].checks.length}{" "}
                            {h.link && <button onClick={() => onOpen(h.link!, r.student)}>{t("이 회로 보기")}</button>}
                          </p>
                        ))}
                      </details>
                    )}
                    <div className="result-do">
                      {last.link && <button onClick={() => onOpen(last.link!, r.student)}>{t("회로와 코드 보기")}</button>}
                      <ConfirmButton label={t("지우기")} question={t("{name}의 결과를 이 폰에서 지울까요?", { name: r.student })} yes={t("지우기")} onYes={() => void dropResults([last, ...before]).then(refresh)} />
                    </div>
                  </details>
                );
              })}
              <div className="result-do">
                <button onClick={() => void handOver(`${slug(lesson.title)}.csv`, new Blob([tableCsv(merged, rows, lesson.id)], { type: "text/csv" }))}>{t("표로 저장 (CSV)")}</button>
                <ConfirmButton label={t("모두 지우기")} question={t("‘{title}’의 결과를 모두 지울까요?", { title: lesson.title })} yes={t("모두 지우기")} onYes={() => void dropResults(handed.filter((h) => h.lesson === lesson.id)).then(refresh)} />
              </div>
            </>
          )}
          <details open={all?.length === 0} className="result-more">
            <summary>{t("결과 더하기")}</summary>
            <textarea value={text} rows={3} placeholder={t("학생들이 보낸 링크를 붙여 넣으세요. 여러 개도 됩니다.")} onChange={(e) => setText(e.target.value)} aria-label={t("결과 링크")} />
            <div className="result-do">
              <button disabled={!text.trim()} onClick={() => void paste()}>{t("링크에서 더하기")}</button>
              <button onClick={() => file.current?.click()}>{t("결과 파일 열기")}</button>
            </div>
            <input
              ref={file}
              type="file"
              multiple
              hidden
              data-testid="results-input"
              onChange={(e) => {
                const list = [...(e.target.files ?? [])];
                e.target.value = "";
                if (list.length) void files(list);
              }}
            />
          </details>
        </div>
      </div>
    </div>
  );
}

/** "답장": a word to the student about what was handed in last. */
function Answer({ to, title, onSend }: { to: Handed; title: string; onSend: (r: Reply) => void }) {
  const startedAt = String(to.result.file.lessons[0].startedAt ?? "");
  // (The phone may close the page while the teacher is in another app.)
  const draft = `reply-draft:${to.lesson}:${startedAt}`;
  const [text, setKept] = useState(() => localStorage.getItem(draft) ?? "");
  const setText = (s: string) => {
    setKept(s);
    try {
      if (s) localStorage.setItem(draft, s);
      else localStorage.removeItem(draft);
    } catch {
      // (No room: it is on the page at least.)
    }
  };
  const [old, setOld] = useState<Reply[]>([]);
  const refresh = () => void sent.all().then((all) => setOld(about(all, to.lesson, startedAt)));
  useEffect(refresh, [to.lesson, startedAt]);
  // (Read from a table: it does not say which piece of work it is of.)
  if (!startedAt) return null;
  return (
    <div className="answer">
      {old.map((r) => (
        <p key={r.at} className="touch-hint">
          💬 {new Date(r.at).toLocaleString()} · {r.text} <button onClick={() => onSend(r)}>{t("링크 다시 보기")}</button>
        </p>
      ))}
      <textarea value={text} rows={2} maxLength={1000} placeholder={t("학생에게 답장 쓰기")} onChange={(e) => setText(e.target.value)} aria-label={t("답장")} />
      <button
        disabled={!text.trim()}
        onClick={() => {
          const r: Reply = { to: to.lesson, startedAt, title, student: to.from.result.file.student.trim().slice(0, 60), text: text.trim(), at: new Date().toISOString() };
          void sent.add(r).then(refresh);
          setText("");
          onSend(r);
        }}
      >
        {t("답장 링크 만들기")}
      </button>
    </div>
  );
}
