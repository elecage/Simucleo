// The example window: every bundled example by category, with a search box.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { t } from "../i18n";
import { CATEGORY_LABEL, CATEGORY_ORDER, exampleText, forPc, matchesExample, type Example } from "./examples";

const LEVEL = ["", t("쉬움"), t("보통"), t("어려움")];

interface Props {
  examples: Example[];
  onPick: (file: string) => void;
  onClose: () => void;
  /** The phone screen's first page rather than a window over another: nothing to close, and no keyboard until asked for. */
  page?: ReactNode;
}

export function ExampleGallery({ examples, onPick, onClose, page }: Props) {
  const isPage = page !== undefined;
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isPage) return;
    input.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, isPage]);
  const found = useMemo(() => examples.filter((ex) => matchesExample(ex, query)), [examples, query]);
  const categories = CATEGORY_ORDER.filter((c) => examples.some((ex) => ex.category === c));
  const shown = categories.filter((c) => category === null || c === category);
  const count = (c: string | null) => found.filter((ex) => c === null || ex.category === c).length;
  return (
    <div className={isPage ? "gallery-page" : "overlay"} onPointerDown={(e) => !isPage && e.target === e.currentTarget && onClose()}>
      <div className={isPage ? "gallery" : "overlay-box gallery"} {...(isPage ? { role: "main" } : { role: "dialog", "aria-modal": true })} aria-label={t("예제")}>
        <header>
          {page ?? <b>{t("예제")}</b>}
          <input
            ref={input}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("제목, 부품, 하는 일로 찾기")}
            aria-label={t("예제 찾기")}
          />
          {!isPage && <button className="close" onClick={onClose}>{t("닫기")}</button>}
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
                            {isPage ? (forPc(ex) ? ` · ${t("PC 화면 권장")}` : "") : ex.code ? "" : ` · ${t("코드 보기만")}`}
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
