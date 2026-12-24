// The example window: every bundled example by category, with a search box.
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "../i18n";
import { CATEGORY_LABEL, CATEGORY_ORDER, exampleText, matchesExample, type Example } from "./examples";

const LEVEL = ["", t("쉬움"), t("보통"), t("어려움")];

export function ExampleGallery({ examples, onPick, onClose }: { examples: Example[]; onPick: (file: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);
  const found = useMemo(() => examples.filter((ex) => matchesExample(ex, query)), [examples, query]);
  const categories = CATEGORY_ORDER.filter((c) => examples.some((ex) => ex.category === c));
  const shown = categories.filter((c) => category === null || c === category);
  const count = (c: string | null) => found.filter((ex) => c === null || ex.category === c).length;
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="overlay-box gallery" role="dialog" aria-modal="true" aria-label={t("예제")}>
        <header>
          <b>{t("예제")}</b>
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("제목, 부품, 하는 일로 찾기")}
            aria-label={t("예제 찾기")}
          />
          <button className="close" onClick={onClose}>{t("닫기")}</button>
        </header>
        <div className="gallery-body">
          <nav aria-label={t("예제 분류")}>
            <button className={category === null ? "on" : ""} aria-pressed={category === null} onClick={() => setCategory(null)}>
              {t("모두")} <span className="dim">{count(null)}</span>
            </button>
            {categories.map((c) => (
              <button key={c} className={category === c ? "on" : ""} aria-pressed={category === c} onClick={() => setCategory(c)}>
                {CATEGORY_LABEL[c]} <span className="dim">{count(c)}</span>
              </button>
            ))}
          </nav>
          <div className="gallery-list">
            {shown.map((c) => {
              const list = found.filter((ex) => ex.category === c);
              if (!list.length) return null;
              return (
                <section key={c}>
                  <h3>{CATEGORY_LABEL[c]}</h3>
                  <div className="gallery-cards">
                    {list.map((ex) => {
                      const x = exampleText(ex);
                      return (
                        <button key={ex.file} className="gallery-card" data-example={ex.name} onClick={() => onPick(ex.file)}>
                          <b>{x.title}</b>
                          <span>{x.summary}</span>
                          <span className="dim">
                            {LEVEL[ex.level ?? 0]}
                            {ex.code ? "" : ` · ${t("코드 보기만")}`}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
            {!count(category) && <p className="hint">{t("맞는 예제가 없습니다. 다른 낱말로 찾아보세요.")}</p>}
          </div>
        </div>
      </div>
    </div>
  );
}
