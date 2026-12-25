// The code tab on a phone. Tapping a number in the code offers to change it
// (no keyboard needed); typing in the code itself is switched on with
// "편집", which adds a row of the symbols a phone keyboard hides. Tapping a
// line offers to change that line, and "＋ 조각" puts in code for the parts.
import { copyLineDown, deleteLine, moveLineDown, moveLineUp, redo, toggleLineComment, undo } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useState, type PointerEvent, type RefObject } from "react";
import { t } from "../i18n/index.ts";
import { ConfirmButton } from "../phone/ConfirmButton.tsx";
import { setTyping } from "./cm.ts";
import { Snippets } from "./Snippets.tsx";
import type { Help } from "./errorHelp.ts";
import { devicesOf } from "../phone/snippets.ts";
import { pinCheck, renamePin } from "../phone/pinCheck.ts";
import type { CompilerState } from "./compiler.ts";
import type { WiredPins } from "../cube/wiring.ts";
import { insertSnippet, insertUnder, snippetGroups, type Snippet } from "../phone/snippets.ts";
import { codeNumbers, newNumber, numberAt, stepNumber } from "./numbers.ts";

interface Problem {
  key: string;
  file: string | null;
  line: number | null;
  severity: string;
  message: string;
  /** In plain words, with the change that is most likely meant, for the text `of`. */
  help?: Help;
  of?: string;
}

interface Props {
  host: RefObject<HTMLDivElement | null>;
  view: RefObject<EditorView | null>;
  /** Changes with the document in the view. */
  doc: string;
  text: string;
  files: string[];
  active: string;
  onFile: (path: string) => void;
  comp: CompilerState;
  /** The compiler is kept for offline use: building downloads nothing. */
  downloaded: boolean;
  status: string;
  failed: boolean;
  problems: Problem[];
  notice: string | null;
  onGoto: (file: string | null, line: number | null) => void;
  onBuild: () => void;
  onReset?: () => void;
  /** The configuration tool, for a project made with it. */
  onConfig?: () => void;
  onTyping: (on: boolean) => void;
  /** What the board's pins are wired to: the snippets are about that. */
  wired?: WiredPins;
}

const KEYS = ["Tab", ";", "(", ")", "{", "}", "=", "<", ">", "\"", "&", "|", "!", "+", "-", "*", "/", "_", "#", "[", "]", ","];
/** The large download was agreed to on this phone (the browser keeps it, as a rule). */
const AGREED = "simucleo.compiler";
const agreed = () => {
  try {
    return localStorage.getItem(AGREED) === "1";
  } catch {
    return false;
  }
};
const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
/** Tapping a tool must not take the focus (and the keyboard) from the code. */
const keepFocus = (e: PointerEvent) => e.preventDefault();

export function PhoneCode({ host, view, doc, text, files, active, onFile, comp, downloaded, status, failed, problems, notice, onGoto, onBuild, onReset, onConfig, onTyping, wired }: Props) {
  const [typing, setOn] = useState(false);
  const [asking, setAsking] = useState(false);
  /** Where the number being changed starts. */
  const [at, setAt] = useState<number | null>(null);
  /** The line (1-based) tapped. */
  const [line, setLine] = useState<number | null>(null);
  /** The pieces of code are offered. */
  const [picking, setPicking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  // `text` follows an edit a little later: draw the new number at once.
  const [, redraw] = useState(0);
  useEffect(() => {
    setOn(false);
    setAt(null);
    setLine(null);
    // A generated main.c is long: open it where one's own code goes.
    const v = view.current;
    const loop = v?.state.doc.toString().indexOf("/* USER CODE BEGIN WHILE */") ?? -1;
    if (v && loop >= 0) requestAnimationFrame(() => v.dispatch({ selection: { anchor: loop }, effects: EditorView.scrollIntoView(loop, { y: "start" }) }));
  }, [doc]);
  useEffect(() => onTyping(typing), [typing, onTyping]);
  useEffect(() => () => onTyping(false), [onTyping]);

  // The text in the view is newer than `text` for a moment after an edit.
  const now = () => view.current?.state.doc.toString() ?? text;
  const named = useMemo(() => codeNumbers(text), [text]);
  const number = at === null || typing ? null : numberAt(now(), at);

  const choose = (from: number, to: number) => {
    setAt(from);
    setLine(null);
    view.current?.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true });
  };
  const type = (on: boolean) => {
    setOn(on);
    setAt(null);
    setLine(null);
    view.current?.dispatch({ effects: setTyping(on) });
    if (on) view.current?.focus();
    else view.current?.contentDOM.blur();
  };
  const change = (value: string) => {
    if (!number) return;
    view.current?.dispatch({ changes: { from: number.from, to: number.to, insert: value }, selection: { anchor: number.from, head: number.from + value.length } });
    setAt(number.from);
    redraw((n) => n + 1);
  };
  const insert = (key: string) => {
    const v = view.current;
    if (!v) return;
    v.dispatch(v.state.replaceSelection(key === "Tab" ? "  " : key), { scrollIntoView: true, userEvent: "input" });
    v.focus();
  };
  const state = view.current?.state;
  const chosen = line !== null && state && line <= state.doc.lines ? state.doc.line(line) : null;
  const chooseLine = (n: number) => {
    const v = view.current;
    if (!v) return;
    const l = v.state.doc.line(Math.min(Math.max(n, 1), v.state.doc.lines));
    setAt(null);
    setLine(l.number);
    v.dispatch({ selection: { anchor: l.to }, scrollIntoView: true });
  };
  /** A command of the editor on the chosen line; the line stays chosen where it went. */
  const onLine = (command: (v: EditorView) => boolean) => {
    const v = view.current;
    if (!v) return;
    command(v);
    chooseLine(v.state.doc.lineAt(v.state.selection.main.head).number);
    redraw((n) => n + 1);
  };
  const place = typing ? (state?.doc.lineAt(state.selection.main.head).number ?? null) : line;
  const put = (s: Snippet) => {
    const v = view.current;
    if (!v) return;
    const done = insertSnippet(now(), s, place);
    setPicking(false);
    if (!done) return setSaid(t("넣을 곳을 찾지 못했습니다. 함수 안의 줄을 먼저 누르세요."));
    setSaid(null);
    v.dispatch({ changes: done.changes, userEvent: "input" });
    chooseLine(v.state.doc.lineAt(done.cursor).number);
  };
  const build = () => {
    setSaid(null);
    if (comp.phase === "ready" || downloaded || agreed()) {
      if (typing) type(false);
      onBuild();
    } else setAsking(true);
  };
  /** A change found for the student, put in by a tap. */
  const fix = (changes: { from: number; to: number; insert: string }[]) => {
    const v = view.current;
    if (!v || !changes.length) return;
    v.dispatch({ changes, userEvent: "input" });
    chooseLine(v.state.doc.lineAt(changes[0].from).number);
    setSaid(t("고쳤습니다. ▶ 빌드를 누르세요."));
  };
  const pins = useMemo(() => (wired && files.length === 1 ? pinCheck(text, devicesOf(wired)) : []), [text, wired, files.length]);
  const label = number && named.find((n) => n.from === number.from);
  const busy = comp.building || comp.phase === "loading";

  return (
    <div className={typing ? "code-panel phone-code typing" : "code-panel phone-code"} data-testid="code-panel">
      <div className="phone-code-bar">
        <button className="primary" onClick={build} disabled={busy}>{t("▶ 빌드")}</button>
        <button onClick={() => type(!typing)} aria-pressed={typing}>{typing ? t("✓ 편집 끝") : t("⌨ 편집")}</button>
        <button onClick={() => setPicking(true)}>{t("＋ 조각")}</button>
        <button className="icon" onPointerDown={keepFocus} onClick={() => view.current && undo(view.current)} aria-label={t("실행 취소")}>↶</button>
        <button className="icon" onPointerDown={keepFocus} onClick={() => view.current && redo(view.current)} aria-label={t("다시 실행")}>↷</button>
        {onConfig && (
          <button
            onClick={() => {
              if (typing) type(false);
              onConfig();
            }}
          >
            {t("⚙ 설정")}
          </button>
        )}
        {onReset && (
          <ConfirmButton
            label={t("원래대로")}
            question={t("편집한 코드를 지우고 예제의 원래 main.c로 되돌릴까요?")}
            yes={t("원래 코드로")}
            onYes={() => {
              if (typing) type(false);
              onReset();
            }}
          />
        )}
      </div>
      {picking && <Snippets groups={snippetGroups(now(), wired ?? {})} under={insertUnder(now(), place)} onPick={put} onClose={() => setPicking(false)} />}
      {asking && (
        <div className="code-ask" role="alertdialog" aria-label={t("컴파일러 받기")}>
          <p>{t("처음 한 번 컴파일러를 받습니다 (약 20 MB, 와이파이 권장). 코드는 이 폰 안에서 빌드됩니다.")}</p>
          <button
            className="primary"
            onClick={() => {
              try {
                localStorage.setItem(AGREED, "1");
              } catch {
                // Asked again next time.
              }
              setAsking(false);
              // Out of the full-screen editor: the download and the errors are shown below it.
              if (typing) type(false);
              onBuild();
            }}
          >
            {t("받고 빌드")}
          </button>{" "}
          <button onClick={() => setAsking(false)}>{t("나중에")}</button>
        </div>
      )}
      {!typing && (
        <p className={failed ? "phone-code-status error" : "phone-code-status"} data-testid="build-status">{said ?? notice ?? status}</p>
      )}
      {comp.phase === "loading" && !comp.starting && comp.total > 0 && <progress className="code-progress" max={comp.total} value={comp.done} />}
      {!typing && pins.length > 0 && (
        <ul className="phone-problems pins" data-testid="pin-check" aria-label={t("핀 확인")}>
          {pins.map((p) => (
            <li key={p.key}>
              <p>📌 {p.say}</p>
              {p.fix && <button className="fix" onClick={() => fix(renamePin(now(), p.fix!))}>{p.fix.swap ? t("코드의 {a|와/과} {b} 맞바꾸기", { a: p.fix.from, b: p.fix.to }) : t("코드를 {pin|으로/로} 바꾸기", { pin: p.fix.to })}</button>}
            </li>
          ))}
        </ul>
      )}
      {!typing && problems.length > 0 && (
        <ul className="phone-problems" data-testid="problems">
          {problems.map((p) => (
            <li key={p.key} className={`p-${p.severity}`}>
              <button onClick={() => onGoto(p.file, p.line)}>
                <b>{p.file ? `${files.length > 1 ? `${baseName(p.file)}:` : ""}${p.line ? t("{n}번째 줄", { n: p.line }) : ""}` : t("링커")}</b> {p.help?.say ?? p.message}
                {p.help && <small lang="en">{p.message}</small>}
              </button>
              {p.help?.fix && p.file === active && p.of === now() && <button className="fix" onClick={() => fix([p.help!.fix!])}>{p.help.fix.label}</button>}
            </li>
          ))}
        </ul>
      )}
      {files.length > 1 && (
        <div className="chips" role="group" aria-label={t("코드 파일")}>
          {files.map((f) => (
            <button key={f} className={f === active ? "on" : ""} aria-pressed={f === active} onClick={() => onFile(f)}>{baseName(f)}</button>
          ))}
        </div>
      )}
      {!typing && named.length > 0 && (
        <div className="chips" role="group" aria-label={t("바꿔 볼 숫자")}>
          {named.map((n) => (
            <button key={n.from} className={number?.from === n.from ? "on" : ""} aria-pressed={number?.from === n.from} onClick={() => choose(n.from, n.to)}>
              {n.name} <b>{n.text}</b>
            </button>
          ))}
        </div>
      )}
      <div
        className="code-editor"
        ref={host}
        data-testid="code-editor"
        onClick={(e) => {
          const pos = typing ? null : view.current?.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos === null || pos === undefined) return;
          const n = numberAt(now(), pos);
          if (n) choose(n.from, n.to);
          else chooseLine(view.current!.state.doc.lineAt(pos).number);
        }}
      />
      {number ? (
        <NumberBar key={number.from} value={number.text} name={label ? label.name : t("숫자")} note={label?.note} onChange={change} onClose={() => setAt(null)} />
      ) : chosen && !typing ? (
        <div className="line-bar" data-testid="line-bar">
          <div className="line-edit">
            <span className="dim">{chosen.number}</span>
            <textarea
              // A long line is seen whole.
              rows={Math.min(3, Math.ceil(chosen.text.trimStart().length / 28) || 1)}
              value={chosen.text.trimStart()}
              aria-label={t("{n}번째 줄 고치기", { n: chosen.number })}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                const from = chosen.from + (chosen.text.length - chosen.text.trimStart().length);
                view.current?.dispatch({ changes: { from, to: chosen.to, insert: e.target.value.replace(/\n/g, " ") }, userEvent: "input.type" });
                redraw((n) => n + 1);
              }}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                e.currentTarget.blur();
              }}
              enterKeyHint="done"
            />
            <button className="icon" onClick={() => setLine(null)} aria-label={t("줄 고치기 닫기")}>×</button>
          </div>
          <div className="line-do">
            <button onClick={() => setPicking(true)}>{t("＋ 아래에")}</button>
            <button className="icon" onClick={() => onLine(moveLineUp)} aria-label={t("줄 위로")}>▲</button>
            <button className="icon" onClick={() => onLine(moveLineDown)} aria-label={t("줄 아래로")}>▼</button>
            <button className="icon" onClick={() => onLine(copyLineDown)} aria-label={t("줄 복사")}>⧉</button>
            <button className="icon" onClick={() => onLine(toggleLineComment)} aria-label={t("줄 끄기 (주석)")}>//</button>
            <button className="icon" onClick={() => onLine(deleteLine)} aria-label={t("줄 지우기")}>🗑</button>
          </div>
        </div>
      ) : (
        !typing && <p className="touch-hint">{t("숫자를 누르면 값을, 줄을 누르면 그 줄을 고칩니다. ＋ 조각은 부품에 맞는 코드를 넣습니다. 바꾼 뒤 ▶ 빌드를 누르세요.")}</p>
      )}
      {typing && (
        <div className="code-keys" role="group" aria-label={t("기호 넣기")}>
          {KEYS.map((k) => (
            <button key={k} onPointerDown={keepFocus} onClick={() => insert(k)}>{k}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function NumberBar({ value, name, note, onChange, onClose }: { value: string; name: string; note?: string; onChange: (v: string) => void; onClose: () => void }) {
  // What is typed, while it is no number yet ("", "-").
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="number-bar" data-testid="number-bar">
      <span className="number-name">
        <b>{name}</b> {note}
      </span>
      <button className="icon" onClick={() => (setDraft(null), onChange(stepNumber(value, -1)))} aria-label={t("줄이기")}>−</button>
      <input
        type="text"
        inputMode={/^0x/i.test(value) ? "text" : "decimal"}
        value={draft ?? value}
        aria-label={t("새 값")}
        aria-invalid={draft !== null && newNumber(value, draft) === null}
        onChange={(e) => {
          const v = newNumber(value, e.target.value);
          setDraft(v === e.target.value ? null : e.target.value);
          if (v !== null) onChange(v);
        }}
        onBlur={() => setDraft(null)}
        // "Done" on the keyboard: it goes away, and the build button is back.
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        enterKeyHint="done"
      />
      <button className="icon" onClick={() => (setDraft(null), onChange(stepNumber(value, 1)))} aria-label={t("늘리기")}>+</button>
      <button className="icon" onClick={onClose} aria-label={t("숫자 고치기 닫기")}>×</button>
    </div>
  );
}
