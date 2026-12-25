// "＋ 조각" of the phone's code tab: pieces of code for the parts of the
// circuit, put in by a tap.
import { t } from "../i18n/index.ts";
import { Back } from "../phone/back.ts";
import type { Snippet, SnippetGroup } from "../phone/snippets.ts";

interface Props {
  groups: SnippetGroup[];
  /** The line it goes under (1-based); null: the end of the main loop. */
  under: number | null;
  onPick: (s: Snippet) => void;
  onClose: () => void;
}

export function Snippets({ groups, under, onPick, onClose }: Props) {
  return (
    <div className="overlay snippets" role="dialog" aria-label={t("코드 조각")} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <Back to={onClose} />
      <div className="overlay-box">
        <header>
          <b>{t("코드 조각")}</b>
          <span className="dim">{under === null ? t("반복문(while) 끝에 넣습니다") : t("{n}번째 줄 아래에 넣습니다", { n: under })}</span>
          <button className="icon" onClick={onClose} aria-label={t("닫기")}>×</button>
        </header>
        <div className="snippet-list">
          {groups.map((g) => (
            <section key={g.name} role="group" aria-label={g.name}>
              <h4>{g.name}</h4>
              {g.snippets.map((s) => (
                <button key={s.id} data-snippet={s.id} onClick={() => onPick(s)}>
                  <b>{s.label}</b>
                  <code>{s.code.replace(/\{(timer|count|cm)\}/g, "$1").replace(/\n?[ ]*\|/, "").split("\n").map((l) => l.trim()).join(" ")}</code>
                </button>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
