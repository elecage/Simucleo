// "우리 반" over the gathered results: who has not handed in, and everything
// that was set in one table.
import { useEffect, useMemo, useState } from "react";
import { t } from "../i18n";
import { csvCell, lessonCell, entryKey, type LessonColumn, type Merged } from "../lessons/teacher";
import { slug } from "../run/ProjectMenu";
import { ConfirmButton } from "./ConfirmButton";
import { handOver } from "./handOver";
import { namesIn, sortOut, type Roster } from "./roster";
import { changeRosters, loadRosters } from "./rosterStore";
import { loadSent } from "./sentTasks";
import { newId } from "./work";

const LAST = "phone.roster";

export function ClassBox({ merged, lesson }: { merged: Merged; lesson?: LessonColumn }) {
  const [all, setAll] = useState<Roster[] | null>(null);
  const [id, setId] = useState(() => sessionStorage.getItem(LAST) ?? "");
  /** The list in the form; `id` "": a new one. */
  const [form, setForm] = useState<{ id: string; name: string; text: string } | null>(null);
  const [sent, setSent] = useState<{ id: string; title: string }[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const refresh = async () => setAll(await loadRosters());
  useEffect(() => {
    void refresh();
    void loadSent().then((s) => setSent(s.map(({ task }) => ({ id: task.id, title: task.title }))));
  }, []);
  const r = all?.find((x) => x.id === id) ?? all?.[0];
  const pick = (to: string) => {
    setId(to);
    setCopied(null);
    sessionStorage.setItem(LAST, to);
  };
  const change = async (f: (all: Roster[]) => Roster[]) => {
    await changeRosters(f);
    await refresh();
  };
  const names = useMemo(() => (lesson ? merged.students.filter((s) => merged.entries[entryKey(s, lesson.id)]) : []), [merged, lesson]);
  const now = useMemo(() => r && sortOut(names, r, all ?? []), [names, r, all]);
  const whole = useMemo(() => r && sortOut(merged.students, r), [merged.students, r]);
  if (!all) return null;
  if (form)
    return (
      <section className="class-box" data-testid="class-form">
        <input value={form.name} maxLength={60} placeholder={t("반 이름 (예: 2학년 3반)")} onChange={(e) => setForm({ ...form, name: e.target.value })} aria-label={t("반 이름")} />
        <textarea value={form.text} rows={8} placeholder={t("학생 이름을 한 줄에 한 명씩 쓰거나 붙여 넣으세요. 번호를 함께 써도 됩니다.")} onChange={(e) => setForm({ ...form, text: e.target.value })} aria-label={t("학생 이름")} />
        <p className="touch-hint">{t("{n}명", { n: namesIn(form.text).length })} · {t("명단은 이 폰의 브라우저에만 있습니다.")}</p>
        <div className="result-do">
          <button
            className="primary"
            disabled={!namesIn(form.text).length}
            onClick={() => {
              const made = { id: form.id || newId(), name: form.name.trim() || t("우리 반"), students: namesIn(form.text) };
              void change((old) => (form.id ? old.map((x) => (x.id === form.id ? { ...x, ...made } : x)) : [...old, made])).then(() => pick(made.id));
              setForm(null);
            }}
          >
            {t("명단 저장")}
          </button>
          <button onClick={() => setForm(null)}>{t("취소")}</button>
          {form.id && (
            <ConfirmButton
              label={t("명단 지우기")}
              question={t("‘{name}’ 명단을 지울까요? 모은 결과는 그대로 남습니다.", { name: form.name })}
              yes={t("지우기")}
              onYes={() => {
                void change((old) => old.filter((x) => x.id !== form.id));
                setForm(null);
              }}
            />
          )}
        </div>
      </section>
    );
  if (!r || !now || !whole)
    return (
      <section className="class-box">
        <button onClick={() => setForm({ id: "", name: "", text: "" })}>{t("👥 우리 반 명단 넣기")}</button>
        <p className="touch-hint">{t("이름을 붙여 넣으면 누가 안 냈는지 보여 줍니다.")}</p>
      </section>
    );

  const missing = r.students.filter((s) => !now.of.get(s)!.length);
  /** What was set, the last first: with results, and sent from here but still without. */
  const columns = [...sent.filter((s) => !merged.lessons.some((l) => l.id === s.id)), ...[...merged.lessons].reverse().map(({ id, title }) => ({ id, title }))];
  /** The best a student handed in under any of the names. */
  const cell = (student: string, column: string) => {
    const found = whole.of.get(student)!.flatMap((n) => merged.entries[entryKey(n, column)] ?? []).map(lessonCell);
    return found.sort((a, b) => b.passed / b.total - a.passed / a.total)[0];
  };
  const said = (c: ReturnType<typeof cell> | undefined) => (!c ? "" : c.completed ? "✔" : `${c.passed}/${c.total}`);
  const copy = async () => {
    const text = missing.join(", ");
    try {
      await navigator.clipboard.writeText(text);
      setCopied(t("복사했습니다."));
    } catch {
      setCopied(t("복사하지 못했습니다. 이름을 길게 눌러 복사하세요."));
    }
  };
  const csv = () =>
    [["", ...columns.map((c) => c.title)], ...r.students.map((s) => [s, ...columns.map((c) => said(cell(s, c.id)).replace("/", " / "))])].map((row) => row.map(csvCell).join(",")).join("\r\n");
  return (
    <section className="class-box" data-testid="class">
      <div className="class-head">
        <label>
          👥{" "}
          <select value={r.id} onChange={(e) => (e.target.value ? pick(e.target.value) : setForm({ id: "", name: "", text: "" }))} aria-label={t("반")}>
            {all.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.students.length})</option>)}
            <option value="">{t("＋ 다른 반 넣기")}</option>
          </select>
        </label>
        <button onClick={() => setForm({ id: r.id, name: r.name, text: r.students.join("\n") })}>{t("명단 고치기")}</button>
      </div>
      {lesson && (
        missing.length ? (
          <p data-testid="missing">
            <b>{t("안 낸 학생 {n}명", { n: missing.length })}</b> {missing.join(", ")} <button onClick={() => void copy()}>{t("이름 복사")}</button>
            {copied && <span role="status"> {copied}</span>}
          </p>
        ) : <p data-testid="missing">{t("✔ {name} 학생이 모두 냈습니다.", { name: r.name })}</p>
      )}
      {now.elsewhere.length > 0 && <p className="touch-hint">{t("다른 반 학생 {n}명의 결과는 여기에 넣지 않았습니다.", { n: now.elsewhere.length })}</p>}
      {now.others.length > 0 && (
        <details open>
          <summary>{t("명단에서 못 찾은 이름 {n}개", { n: now.others.length })}</summary>
          {now.others.map((n) => (
            <label key={n} className="class-other">
              <span>{n}</span>
              <select
                value="?"
                aria-label={t("{name|은/는} 누구인가요?", { name: n })}
                onChange={(e) => {
                  const to = e.target.value;
                  void change((old) => old.map((x) => (x.id === r.id ? { ...x, as: { ...x.as, [n]: to } } : x)));
                }}
              >
                <option value="?" disabled>{t("누구인가요?")}</option>
                {r.students.map((s) => <option key={s} value={s}>{s}</option>)}
                <option value="">{t("이 반 학생이 아님")}</option>
              </select>
            </label>
          ))}
        </details>
      )}
      {columns.length > 0 && <details>
        <summary>{t("반 전체를 한 표로")}</summary>
        <div className="class-table">
          <table data-testid="class-table">
            <thead>
              <tr>
                <th>{r.name}</th>
                {columns.map((c) => <th key={c.id}><span>{c.title}</span></th>)}
              </tr>
            </thead>
            <tbody>
              {r.students.map((s) => (
                <tr key={s}>
                  <th>{s}</th>
                  {columns.map((c) => {
                    const x = cell(s, c.id);
                    return <td key={c.id} data-done={x?.completed ?? "none"}>{said(x) || "–"}</td>;
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th>{t("안 냄")}</th>
                {columns.map((c) => <td key={c.id}>{r.students.filter((s) => !cell(s, c.id)).length}</td>)}
              </tr>
            </tfoot>
          </table>
        </div>
        <p className="touch-hint">{t("✔ 모두 통과, 1/3 셋 중 하나 통과, – 안 냄")}</p>
        <button onClick={() => void handOver(`${slug(r.name)}.csv`, new Blob(["\ufeff", csv()], { type: "text/csv" }))}>{t("이 표를 저장 (CSV)")}</button>
      </details>}
    </section>
  );
}
