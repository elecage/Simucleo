// What the teacher answered to this work, on top of it.
import { useEffect, useState } from "react";
import { lang, t } from "../i18n";
import { got } from "./replies";
import { about, type Reply } from "./reply";

const when = (r: Reply) => new Date(r.at).toLocaleString(lang() === "ko" ? "ko-KR" : "en-US", { dateStyle: "medium", timeStyle: "short" });

export function ReplyNote({ to, startedAt }: { to: string; startedAt: string }) {
  const [list, setList] = useState<Reply[]>([]);
  useEffect(() => {
    let live = true;
    void got.all().then((all) => live && setList(about(all, to, startedAt)));
    return () => {
      live = false;
    };
  }, [to, startedAt]);
  const [last, ...before] = list;
  if (!last) return null;
  return (
    <section className="reply-note" data-testid="reply">
      <b>💬 {t("선생님의 답장")}</b> <span className="dim">{when(last)}</span>
      <p>{last.text}</p>
      {before.length > 0 && (
        <details>
          <summary>{t("이전 답장 {n}개", { n: before.length })}</summary>
          {before.map((r) => <p key={r.at}><span className="dim">{when(r)}</span> {r.text}</p>)}
        </details>
      )}
    </section>
  );
}
