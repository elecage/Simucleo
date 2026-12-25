// The code tab (M33): edit the project's C files, build them in the browser
// and run the result. Loaded only when the tab is opened (its own chunk with
// CodeMirror); the compiler (about 20 MB) only on the first build.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Runner } from "../sim/useRunner";
import { exampleText, groupExamples, type Example } from "../run/examples";
import { extensions, setBuildDiagnostics } from "./cm.ts";
import { localSymbols, makeTable, withLocal, type SymbolTable } from "./complete.ts";
import { compiler, useCompiler, type BuildOutput } from "./compiler.ts";
import { countText, type Diagnostic } from "./diagnostics.ts";
import { lint, RULE_TITLE, type LintIssue } from "./lint.ts";
import { CODE_ELF, exampleFiles, isStale, MAIN_C, newFilePath, type CodeProject } from "./project.ts";
import { unpackIndex, type Sym, type SymbolIndex } from "./symbols.ts";
import { readTar } from "./tar.ts";
import { maybeGunzip } from "./toolchain.ts";
import { useEditorOffline } from "./offline.ts";
import { elfKey } from "../upload/attach.ts";
import { helpAll, type Help } from "./errorHelp.ts";
import type { SourceFile } from "./build.ts";
import ConfigPanel from "../cube/ConfigPanel.tsx";
import { emptyConfig, nucleoDefaults, type CubeConfig } from "../cube/config.ts";
import { exportZip, importCubeProject, projectConfig, projectTree, safeProjectName, type ImportedFile } from "../cube/tree.ts";
import { packFilesOf, packIndex } from "../cube/packload.ts";
import { packById } from "../cube/packs.ts";
import type { WiredPins } from "../cube/wiring.ts";
import { readZip } from "../upload/zip.ts";
import { decodeSource } from "../upload/folder.ts";
import { download } from "../editor/project.ts";
import { t } from "../i18n/index.ts";
import { canStart, devicesOf, starterCode } from "../phone/snippets.ts";
import { PhoneCode } from "./PhoneCode.tsx";
import "./code.css";

// ---------------------------------------------------------- shared data

let indexOnce: Promise<{ syms: Sym[]; table: SymbolTable; files: string[] }> | null = null;
function symbolIndex() {
  indexOnce ??= fetch("./editor/hal-symbols.json")
    .then((r) => (r.ok ? (r.json() as Promise<SymbolIndex>) : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((ix) => {
      const syms = unpackIndex(ix);
      return { syms, table: makeTable(syms), files: ix.files };
    })
    .catch(() => {
      indexOnce = null;
      return { syms: [], table: makeTable([]), files: [] };
    });
  return indexOnce;
}

let headersOnce: Promise<Map<string, string>> | null = null;
/** The SDK's headers (for the read-only view), from the SDK bundle. */
function sdkHeaders() {
  headersOnce ??= (async () => {
    const m = await (await fetch("./toolchain/manifest.json")).json();
    const r = await fetch(`./${m.sdk.url}`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const out = new Map<string, string>();
    const dec = new TextDecoder("latin1");
    for (const e of readTar(await maybeGunzip(new Uint8Array(await r.arrayBuffer())))) {
      if (e.name.startsWith("sdk/include/") && e.name.endsWith(".h")) out.set(e.name.slice("sdk/include/".length), dec.decode(e.data));
    }
    return out;
  })();
  headersOnce.catch(() => (headersOnce = null));
  return headersOnce;
}

const baseName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const mb = (n: number) => (n / 1048576).toFixed(1);

const SEVERITY_LABEL = { error: t("오류"), warning: t("경고"), note: t("참고"), info: t("제안") } as const;

/** A translated sentence split where an element goes (`{at}` in it). */
const around = (s: string) => s.split("{at}") as [string, string?];

export interface CodePanelProps {
  runner: Runner;
  code: CodeProject | undefined;
  onCode: (c: CodeProject | undefined, untouched?: boolean) => void;
  examples: Example[];
  /** Changes when the project's code was replaced from outside (opened, link, lesson). */
  codeSeq: number;
  /** Build once now (a received link with code but no firmware), then call `onAutoBuilt`. */
  autoBuild?: boolean;
  onAutoBuilt?: () => void;
  /** The code tab is on screen (it stays mounted while hidden). */
  visible?: boolean;
  /** The last session is back (its code may still be on its way before). */
  restored?: boolean;
  /** M36: MCU pin → parts wired to it on the canvas, for the configuration tool's wiring check. */
  wired?: WiredPins;
  /** The phone screen: one column, without the headers and the exports; told when typing goes on and off. */
  phone?: { onTyping: (on: boolean) => void };
}

export default function CodePanel({ runner, code, onCode, examples, codeSeq, autoBuild = false, onAutoBuilt, visible = true, restored = true, wired, phone }: CodePanelProps) {
  const isPhone = !!phone;
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<string, EditorState>());
  const filesRef = useRef<SourceFile[]>(code?.files ?? []);
  const codeRef = useRef(code);
  codeRef.current = code;
  const [active, setActive] = useState<string>(code?.active ?? MAIN_C);
  const [header, setHeader] = useState<string | null>(null);
  const [headerList, setHeaderList] = useState<string[]>([]);
  const [table, setTable] = useState<SymbolTable | null>(null);
  const tableRef = useRef<SymbolTable | null>(null);
  const [macroBase, setMacroBase] = useState<Map<string, string>>(new Map());
  const [result, setResult] = useState<(BuildOutput & { at: number; files: SourceFile[] }) | null>(null);
  const [issues, setIssues] = useState<LintIssue[]>([]);
  const [why, setWhy] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const [menuAt, setMenuAt] = useState<{ right: number; top?: number | "auto"; bottom?: number | "auto" }>({ right: 0 });
  const [notice, setNotice] = useState<string | null>(null);
  // Bumped when this tab replaces the code itself (an example's main.c).
  const [localSeq, setLocalSeq] = useState(0);
  // M36: the configuration tool (open with a starting config for a new project).
  const [config, setConfig] = useState<{ start?: CubeConfig; notes?: string[] } | null>(null);
  const [packList, setPackList] = useState<{ path: string; bytes: number }[]>([]);
  const importInput = useRef<HTMLInputElement>(null);
  const importDir = useRef<HTMLInputElement>(null);
  const comp = useCompiler();
  const { offline, cacheOffline } = useEditorOffline();
  const editable = examples.filter((e) => e.code);

  useEffect(() => {
    void symbolIndex().then((ix) => {
      setTable(ix.table);
      setHeaderList(ix.files);
      setMacroBase(new Map(ix.syms.filter((s) => s.kind === "macro" && s.detail).map((s) => [s.name, s.detail!])));
    });
  }, []);

  // The table with the student's own symbols, refreshed as they type (debounced).
  const refreshTable = useCallback(() => {
    if (!table) return;
    tableRef.current = withLocal(table, localSymbols(filesRef.current));
  }, [table]);
  useEffect(refreshTable, [refreshTable]);

  const macroLookup = useCallback((n: string) => macroBase.get(n), [macroBase]);

  const relint = useCallback(() => setIssues(lint(filesRef.current, macroLookup)), [macroLookup]);

  // ------------------------------------------------ editor states per file
  const emit = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onText = useCallback(
    (path: string, text: string) => {
      filesRef.current = filesRef.current.map((f) => (f.path === path ? { ...f, text } : f));
      if (emit.current) clearTimeout(emit.current);
      const tell = () => {
        const c = codeRef.current;
        if (c) onCode({ ...c, files: filesRef.current, active: path });
      };
      // (The phone's back button may be next: nothing waits to be kept.)
      if (isPhone) tell();
      emit.current = setTimeout(() => {
        if (!isPhone) tell();
        refreshTable();
        relint();
      }, 300);
    },
    [onCode, refreshTable, relint],
  );

  const stateFor = useCallback(
    (path: string, text: string) =>
      EditorState.create({
        doc: text,
        extensions: extensions({
          path,
          table: () => tableRef.current,
          files: () => filesRef.current,
          macros: macroLookup,
          onChange: (text) => onText(path, text),
          onWhy: (i) => setWhy(`${i.file}:${i.line}:${i.rule}`),
          phone: isPhone,
        }),
      }),
    [macroLookup, onText, isPhone],
  );

  // (Re)build every file's state when the code is replaced from outside.
  useEffect(() => {
    if (emit.current) clearTimeout(emit.current);
    filesRef.current = code?.files ?? [];
    states.current = new Map(filesRef.current.map((f) => [f.path, stateFor(f.path, f.text)]));
    const first = code?.active && filesRef.current.some((f) => f.path === code.active) ? code.active : (filesRef.current[0]?.path ?? MAIN_C);
    setActive(first);
    setHeader(null);
    setResult(null);
    refreshTable();
    relint();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeSeq, localSeq, !!code, stateFor]);

  // The view shows the active file (or a header, read-only).
  const [headerText, setHeaderText] = useState<string | null>(null);
  useEffect(() => {
    // The view lives in `host`, which is not there while the tab has no
    // code (its start screen): a view kept from before would get the new
    // state but stay off screen, and the editor showed no text.
    if (view.current && view.current.dom.parentNode !== host.current) {
      view.current.destroy();
      view.current = null;
    }
    if (!host.current) return;
    let state: EditorState | undefined;
    if (header !== null) {
      state = EditorState.create({ doc: headerText ?? `/* ${t("불러오는 중…")} */`, extensions: extensions({ path: header, readOnly: true, table: () => null, files: () => [], macros: () => undefined }) });
    } else state = states.current.get(active);
    if (!state) {
      view.current?.destroy();
      view.current = null;
      return;
    }
    if (!view.current) view.current = new EditorView({ state, parent: host.current });
    else {
      view.current.setState(state);
      // (The scroller keeps its offset across documents: a header opened
      // from far down main.c showed its middle. Each document opens where
      // its cursor is — a new one at the top.)
      view.current.dispatch({ effects: EditorView.scrollIntoView(state.selection.main.head, { y: "start", yMargin: 0 }) });
    }
  }, [active, header, headerText, codeSeq, localSeq, !!code]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => view.current?.destroy(), []);

  const switchTo = (path: string) => {
    if (view.current && header === null && states.current.has(active)) states.current.set(active, view.current.state);
    setHeader(null);
    setActive(path);
  };
  const openHeader = async (file: string, from: "sdk" | "pack" | "ioc" = "sdk") => {
    if (view.current && header === null && states.current.has(active)) states.current.set(active, view.current.state);
    setHeader(file);
    setHeaderText(null);
    if (from === "ioc") return setHeaderText(codeRef.current?.ioc ?? "");
    if (from === "pack") {
      try {
        const f = (await packFilesOf(packById(codeRef.current?.drivers).id)).find((x) => x.path === file);
        setHeaderText(f ? new TextDecoder("latin1").decode(f.data) : `/* ${t("{file}: 드라이버 묶음에 없습니다", { file })} */`);
      } catch (e) {
        setHeaderText(`/* ${t("드라이버 묶음을 받지 못했습니다: {error}", { error: (e as Error).message })} */`);
      }
      return;
    }
    try {
      const h = await sdkHeaders();
      setHeaderText(h.get(file) ?? `/* ${t("{file}: SDK에 없습니다", { file })} */`);
    } catch {
      setHeaderText(`/* ${t("헤더를 받지 못했습니다 (오프라인이면 먼저 '편집기 오프라인으로 받기')")} */`);
    }
  };

  // ------------------------------------------------ build
  // (Read when a build finishes, not when it began: the student may have
  // opened another file or a header meanwhile, and the view then holds
  // that one — its state must not be saved under the file built from.)
  const activeRef = useRef(active);
  activeRef.current = active;
  const headerRef = useRef(header);
  headerRef.current = header;
  const pushDiagnostics = useCallback((diags: Diagnostic[]) => {
    const now = activeRef.current;
    const shown = headerRef.current === null && view.current && states.current.has(now) ? now : null;
    for (const [path, st] of states.current) {
      const mine = diags.filter((d) => d.file === path);
      if (path === shown) {
        // The open file: in place (keeps its scroll and selection).
        view.current!.dispatch({ effects: setBuildDiagnostics.of(mine) });
        states.current.set(path, view.current!.state);
      } else states.current.set(path, st.update({ effects: setBuildDiagnostics.of(mine) }).state);
    }
    // The first error of the open file comes into view.
    const first = diags.find((d) => d.severity === "error" && d.file === shown && d.line);
    if (first && view.current) {
      const doc = view.current.state.doc;
      const l = doc.line(Math.min(Math.max(first.line!, 1), doc.lines));
      view.current.dispatch({ selection: { anchor: l.to }, scrollIntoView: true });
    }
  }, []);

  const build = useCallback(async () => {
    const c = codeRef.current;
    if (!c || comp.building) return;
    if (emit.current) {
      clearTimeout(emit.current);
      emit.current = null;
      refreshTable();
      relint();
    }
    const files = filesRef.current;
    onCode({ ...c, files });
    setNotice(null);
    const r = await compiler.build(files, c.template);
    setResult({ ...r, at: Date.now(), files });
    pushDiagnostics(r.diagnostics);
    if (r.ok && r.elf) {
      const key = elfKey(r.elf);
      // The project keeps the files as they are now (edited during the
      // build, maybe); `built` is what this ELF was made from.
      onCode({ ...codeRef.current!, built: { key, files } });
      runner.load(CODE_ELF, r.elf.slice().buffer as ArrayBuffer);
      runner.run();
    }
  }, [comp.building, onCode, pushDiagnostics, runner, refreshTable, relint]);

  // A build asked for from outside (a received link with code).
  useEffect(() => {
    if (!autoBuild || !table) return;
    onAutoBuilt?.();
    if (codeRef.current) void build();
  }, [autoBuild, table, build, onAutoBuilt]);

  // Ctrl/Cmd+B builds.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b" && host.current?.contains(document.activeElement)) {
        e.preventDefault();
        void build();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [build]);

  // ------------------------------------------------ files
  /**
   * Start the code from an example's main.c; false if it could not be read.
   * `still`: checked once it is read (not used if false).
   */
  const startFrom = async (file: string, still?: () => boolean): Promise<boolean> => {
    const ex = editable.find((e) => e.file === file);
    if (!ex?.code) return false;
    const files = await exampleFiles(ex.code);
    if (!files) {
      setNotice(t("{file}을(를) 받지 못했습니다.", { file: ex.code.main }));
      return false;
    }
    if (still && !still()) return true;
    onCode({ template: ex.code!.template, base: ex.file, files, active: MAIN_C }, true);
    setLocalSeq((k) => k + 1);
    return true;
  };
  const devices = useMemo(() => (phone && !code && wired ? devicesOf(wired) : []), [!phone, !code, wired]); // eslint-disable-line react-hooks/exhaustive-deps
  /** A program for the parts that are wired. */
  const startForParts = () => {
    onCode({ template: "hal", files: [{ path: MAIN_C, text: starterCode(devices, t("내 프로젝트")) }], active: MAIN_C });
    setLocalSeq((k) => k + 1);
  };
  const addFile = async () => {
    const name = window.prompt(t("새 파일 이름 (.c 또는 .h, 예: led.c, led.h, main.h)"), "");
    if (!name || !codeRef.current) return;
    const path = newFilePath(name);
    if (!path) return setNotice(t("'{name}'은(는) 쓸 수 없는 파일 이름입니다 (영문·숫자·_·-, .c/.h).", { name }));
    if (filesRef.current.some((f) => f.path === path)) return switchTo(path);
    let text = path.endsWith(".h") ? `#ifndef ${baseName(path).replace(/\W/g, "_").toUpperCase()}\n#define ${baseName(path).replace(/\W/g, "_").toUpperCase()}\n\n\n#endif\n` : `#include "main.h"\n\n`;
    // main.h: start from the template's (it then replaces it for every file).
    if (path === "Core/Inc/main.h") {
      const r = await fetch("./examples/src/hal-common/Inc/main.h");
      if (r.ok) text = await r.text();
    }
    const files = [...filesRef.current, { path, text }];
    filesRef.current = files;
    states.current.set(path, stateFor(path, text));
    onCode({ ...codeRef.current, files, active: path });
    switchTo(path);
  };
  const removeFile = (path: string) => {
    if (path === MAIN_C || !codeRef.current || !window.confirm(t("{path}을(를) 지울까요?", { path }))) return;
    const files = filesRef.current.filter((f) => f.path !== path);
    filesRef.current = files;
    states.current.delete(path);
    onCode({ ...codeRef.current, files, active: MAIN_C });
    if (active === path) switchTo(MAIN_C);
  };
  const resetToExample = async () => {
    const c = codeRef.current;
    const ex = c?.base && editable.find((e) => e.file === c.base);
    // (The phone screen has asked already.)
    if (!ex || (!phone && !window.confirm(t("편집한 코드를 지우고 예제의 원래 main.c로 되돌릴까요?")))) return;
    if ((await startFrom(ex.file)) && phone) setNotice(t("원래 코드로 되돌렸습니다. ▶ 빌드를 누르면 실행됩니다."));
  };
  // No code yet and the firmware running is an example that can be
  // edited: open its main.c when the tab is shown, rather than an empty
  // tab that asks for an example (loading an example's project, its
  // circuit with it, replaces the project's code — and may arrive after
  // its firmware, dropping a main.c opened meanwhile: it opens again).
  // Not after "코드 지우기" for that firmware, nor again after a failure.
  const dismissed = useRef<string | null>(null);
  const opening = useRef(false);
  // (What it was opened for: dropped if the project or firmware changed
  // while main.c was on its way — it would be the other example's.)
  const nowRef = useRef({ codeSeq, fw: runner.firmwareExample, code });
  nowRef.current = { codeSeq, fw: runner.firmwareExample, code };
  useEffect(() => {
    const fw = runner.firmwareExample;
    if (code || !visible || !restored || !fw || opening.current || dismissed.current === fw || !editable.some((e) => e.file === fw)) return;
    opening.current = true;
    const seq = codeSeq;
    void startFrom(fw, () => nowRef.current.codeSeq === seq && nowRef.current.fw === fw && !nowRef.current.code)
      .then((ok) => {
        if (!ok) dismissed.current = fw;
      })
      .finally(() => (opening.current = false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, visible, restored, runner.firmwareExample, editable, codeSeq]);
  // ------------------------------------------------ M36: configuration tool
  const isCube = code?.template === "cube";
  useEffect(() => {
    if (!isCube) return;
    void packIndex().then(
      (l) => setPackList(l.find((x) => x.id === packById(code?.drivers).id)?.files ?? []),
      () => setPackList([]),
    );
  }, [isCube, code?.drivers]);
  const tree = useMemo(() => (code && isCube ? projectTree(code, packList) : []), [code, isCube, packList]);
  const applyConfig = (p: CodeProject) => {
    onCode(p);
    setLocalSeq((k) => k + 1);
    if (phone) setNotice(t("코드를 만들었습니다. ▶ 빌드를 누르면 실행됩니다."));
  };
  const exportProjectZip = async () => {
    const c = codeRef.current;
    if (!c) return;
    setNotice(null);
    try {
      const pack = await packFilesOf(packById(c.drivers).id);
      const zip = await exportZip({ ...c, files: filesRef.current }, pack);
      download(`${safeProjectName(projectConfig(c).config.projectName)}.zip`, new Blob([zip as Uint8Array<ArrayBuffer>], { type: "application/zip" }));
    } catch (e) {
      setNotice(t("zip을 만들지 못했습니다: {error}", { error: (e as Error).message }));
    }
  };
  const importProject = async (list: FileList | null) => {
    if (!list?.length) return;
    setNotice(null);
    try {
      const files: ImportedFile[] = [];
      const want = (p: string) => /\.(ioc|c|h)$/i.test(p) && !/(^|\/)Drivers\//.test(p);
      for (const f of Array.from(list)) {
        const path = (f.webkitRelativePath || f.name).replace(/\\/g, "/");
        if (/\.zip$/i.test(path)) {
          for (const e of await readZip(new Uint8Array(await f.arrayBuffer()), (x) => want(x.path))) files.push({ path: e.path, data: e.data });
        } else if (want(path)) files.push({ path, data: new Uint8Array(await f.arrayBuffer()) });
      }
      const r = importCubeProject(files, decodeSource);
      if (codeRef.current && !window.confirm(t("'{name}'을(를) 불러와 지금 코드를 바꿀까요? (회로는 그대로)", { name: r.root || t("프로젝트") }))) return;
      applyConfig(r.project);
      setConfig({ notes: [t("CubeIDE 프로젝트 '{name}'을(를) 가져왔습니다 (파일 {n}개).", { name: r.root || "?", n: r.project.files.length }), ...r.warnings] });
    } catch (e) {
      setNotice(t("가져오지 못했습니다: {error}", { error: (e as Error).message }));
    } finally {
      if (importInput.current) importInput.current.value = "";
      if (importDir.current) importDir.current.value = "";
    }
  };
  const importInputs = (
    <>
      <input ref={importInput} type="file" accept=".zip,.ioc,.c,.h" multiple hidden data-testid="cubeide-import" onChange={(e) => void importProject(e.target.files)} />
      <input ref={importDir} type="file" hidden data-testid="cubeide-import-dir" {...{ webkitdirectory: "" }} onChange={(e) => void importProject(e.target.files)} />
    </>
  );
  const configPanel = config && <ConfigPanel code={code} start={config.start} notes={config.notes} wired={wired} onApply={applyConfig} onClose={() => setConfig(null)} phone={isPhone} />;

  const removeCode = () => {
    if (!window.confirm(t("이 프로젝트의 코드를 모두 지울까요? (회로와 펌웨어는 그대로)"))) return;
    dismissed.current = runner.firmwareExample ?? null;
    onCode(undefined);
  };

  // ------------------------------------------------ problems
  const problems = useMemo(() => {
    const out: { key: string; file: string | null; line: number | null; severity: keyof typeof SEVERITY_LABEL; source: string; message: string; why?: string; help?: Help; of?: string }[] = [];
    const textOf = (file: string | null) => result?.files.find((f) => f.path === file)?.text;
    const helps = helpAll(result?.diagnostics ?? [], (f) => textOf(f) ?? "");
    for (const [i, d] of (result?.diagnostics ?? []).entries()) {
      // (Offered on the phone: `of` is the text the change is for.)
      out.push({ help: helps[i], of: textOf(d.file), key: `b${i}`, file: d.file, line: d.line, severity: d.severity, source: d.tool === "ld" ? t("링커") : t("컴파일러"), message: d.message + (d.flag ? ` [${d.flag}]` : "") });
    }
    for (const i of issues) out.push({ key: `${i.file}:${i.line}:${i.rule}`, file: i.file, line: i.line, severity: i.severity, source: t("규칙: {rule}", { rule: RULE_TITLE[i.rule] }), message: i.message, why: i.why });
    return out;
  }, [result, issues]);
  const goto = (file: string | null, line: number | null) => {
    if (!file) return;
    if (filesRef.current.some((f) => f.path === file)) {
      if (file !== active || header !== null) switchTo(file);
      setTimeout(() => {
        const v = view.current;
        if (!v || !line) return;
        const l = v.state.doc.line(Math.min(Math.max(line, 1), v.state.doc.lines));
        v.dispatch({ selection: { anchor: l.from }, scrollIntoView: true });
        v.focus();
      }, 0);
    }
  };

  // ------------------------------------------------ status line
  const stale = code ? isStale(code) : false;
  const loadedIsCode = !!code?.built && !!runner.firmwareBytes && elfKey(runner.firmwareBytes) === code.built.key;
  let status: string;
  if (comp.phase === "loading" && !comp.starting) status = comp.total ? t("컴파일러 받는 중 {pct}% ({done} / {total} MB)", { pct: Math.floor((comp.done / comp.total) * 100), done: mb(comp.done), total: mb(comp.total) }) : t("컴파일러 받는 중…");
  else if (comp.phase === "loading") status = t("컴파일러 시작 중…");
  else if (comp.phase === "failed") status = t("컴파일러를 시작하지 못했습니다: {error}", { error: String(comp.error) });
  else if (comp.building) status = t("빌드 중…");
  else if (result && !result.ok) status = t("{count} — 빌드하지 못했습니다", { count: countText(result.diagnostics) });
  else if (result?.ok) status = t("빌드 성공 ({s}초)", { s: (result.ms.total / 1000).toFixed(1) }) + (loadedIsCode ? t(" · 실행 중인 펌웨어") : "") + (stale ? t(" · 그 뒤 고침") : "");
  else if (loadedIsCode) status = stale ? t("고친 뒤 아직 빌드하지 않았습니다") : t("이 코드로 빌드한 펌웨어가 실행 중입니다");
  else status = code?.built && !loadedIsCode ? t("지금 펌웨어는 이 코드로 빌드한 것이 아닙니다") : t("‘빌드’를 누르면 브라우저 안에서 컴파일합니다");

  if (phone && !code && !runner.firmwareExample) {
    // Where code can come from: an example, the configuration tool, a CubeIDE project.
    return (
      <>
        {configPanel}
        {importInputs}
        <div className="phone-start" data-testid="code-panel">
          <p>{t("이 회로에는 아직 코드가 없습니다. 하나를 골라 시작하세요.")}</p>
          <button className="primary" disabled={!canStart(devices)} onClick={startForParts}>{t("✨ 부품에 맞는 시작 코드")}</button>
          {!canStart(devices) && <p className="hint">{t("먼저 배선 탭에서 부품을 놓고 보드 핀에 이으세요.")}</p>}
          <button onClick={() => setConfig({ start: nucleoDefaults() })} data-testid="new-cube">{t("⚙ 새 프로젝트(설정 도구)")}</button>
          <label>
            {t("예제에서 시작")}{" "}
            <select aria-label={t("코드를 시작할 예제")} value="" onChange={(e) => e.target.value && void startFrom(e.target.value)}>
              <option value="">{t("고르세요…")}</option>
              {groupExamples(editable).map(([label, list]) => (
                <optgroup key={label} label={label}>
                  {list.map((e) => <option key={e.file} value={e.file}>{exampleText(e).title}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <button onClick={() => importInput.current?.click()}>{t("📁 CubeIDE 프로젝트 가져오기 (zip)")}</button>
          {notice && <p className="error">{notice}</p>}
        </div>
      </>
    );
  }
  if (phone && !code) {
    const why = runner.firmwareExample && !editable.some((e) => e.file === runner.firmwareExample);
    return (
      <p className="hint" data-testid="code-panel">
        {notice ?? (why ? t("이 예제는 FreeRTOS나 따로 만든 링커 설정이 필요해 여기서 빌드할 수 없습니다. 소스는 디버그 탭에서 볼 수 있습니다.") : t("불러오는 중…"))}
      </p>
    );
  }
  if (phone && code) {
    return (
      <>
      {configPanel}
      {importInputs}
      <PhoneCode
        host={host}
        view={view}
        // Another document in the view: typing is off again.
        doc={`${codeSeq}.${localSeq}.${active}`}
        text={code.files.find((f) => f.path === active)?.text ?? ""}
        files={code.files.map((f) => f.path)}
        active={active}
        onFile={switchTo}
        comp={comp}
        downloaded={offline.state === "ready"}
        status={status}
        failed={!!result && !result.ok}
        problems={problems.filter((p) => p.severity === "error" || (p.key.startsWith("b") && p.severity === "warning"))}
        notice={notice}
        onGoto={goto}
        onBuild={() => void build()}
        onReset={code.base ? () => void resetToExample() : undefined}
        onConfig={isCube ? () => setConfig({}) : undefined}
        onTyping={phone.onTyping}
        wired={wired}
      />
      </>
    );
  }

  if (!code) {
    const intro = around(t("예제의 {at}를 고쳐 브라우저 안에서 빌드하고 바로 실행합니다. 회로는 그대로 둡니다. 처음 빌드할 때 컴파일러(약 20 MB)를 한 번 받습니다."));
    return (
      <div className="code-panel code-empty" data-testid="code-panel">
        {/* First in both layouts: the configuration tool stays mounted when its project replaces the empty tab. */}
        {configPanel}
        {importInputs}
        <p>
          {intro[0]}
          <code>main.c</code>
          {intro[1]}
        </p>
        {runner.firmwareExample && examples.some((e) => e.file === runner.firmwareExample && !e.code) && (
          <p className="hint" data-testid="not-editable">
            {t("지금 불러온 예제({name})는 FreeRTOS나 따로 만든 링커 설정이 필요해 여기서 빌드할 수 없습니다. 소스는 디버그 탭에서 볼 수 있습니다.", { name: exampleText(examples.find((e) => e.file === runner.firmwareExample)!).title })}
          </p>
        )}
        <label>
          {t("예제에서 시작")}{" "}
          <select aria-label={t("코드를 시작할 예제")} defaultValue="" onChange={(e) => e.target.value && void startFrom(e.target.value)}>
            <option value="">{t("고르세요…")}</option>
            {runner.firmwareExample && editable.some((e) => e.file === runner.firmwareExample) && (
              <option value={runner.firmwareExample}>{t("지금 펌웨어: {name}", { name: runner.firmwareExample })}</option>
            )}
            {groupExamples(editable).map(([label, list]) => (
              <optgroup key={label} label={label}>
                {list.map((e) => (
                  <option key={e.file} value={e.file}>
                    {exampleText(e).title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <p className="code-cube-start">
          {t("또는 CubeMX처럼 핀·클럭·주변장치를 설정해 새 프로젝트를 만듭니다:")}{" "}
          <button onClick={() => setConfig({ start: nucleoDefaults() })} data-testid="new-cube">
            {t("⚙ 새 프로젝트(설정 도구)")}
          </button>{" "}
          <button onClick={() => setConfig({ start: emptyConfig() })} title={t("LD2·B1·USART2도 없이 SWD만 설정한 MCU")} data-testid="new-cube-empty">
            {t("빈 MCU로")}
          </button>{" "}
          <button onClick={() => importInput.current?.click()} title={t("STM32CubeIDE 프로젝트 zip (.ioc와 Core/)")}>
            {t("📁 CubeIDE 프로젝트 가져오기 (zip)")}
          </button>{" "}
          <button onClick={() => importDir.current?.click()}>{t("폴더…")}</button>
        </p>
        {notice && <p className="error">{notice}</p>}
      </div>
    );
  }

  return (
    <div className={big ? "code-panel big" : "code-panel"} data-testid="code-panel">
      {configPanel}
      {importInputs}
      <div className="code-bar">
        <nav className="code-files" aria-label={t("코드 파일")}>
          {code.files.map((f) => (
            <span key={f.path} className={header === null && f.path === active ? "code-file on" : "code-file"}>
              <button onClick={() => switchTo(f.path)} title={f.path} data-file={f.path}>
                {baseName(f.path)}
              </button>
              {f.path !== MAIN_C && (
                <button className="code-file-x" onClick={() => removeFile(f.path)} aria-label={t("{path} 지우기", { path: f.path })}>
                  ×
                </button>
              )}
            </span>
          ))}
          {header !== null && <span className="code-file on header-file" title={header}>🔒 {baseName(header)}</span>}
          <button onClick={() => void addFile()} title={t("새 .c/.h 파일 (main.h는 템플릿의 것을 복사해 바꿈)")}>
            {t("+ 파일")}
          </button>
          {isCube && (
            <select
              aria-label={t("프로젝트 트리")}
              value=""
              onChange={(e) => {
                const n = tree.find((x) => x.path === e.target.value);
                if (!n) return;
                if (n.kind === "pack") void openHeader(n.path, "pack");
                else if (n.kind === "ioc") void openHeader(n.path, "ioc");
                else if (n.kind === "user" || n.kind === "generated") switchTo(n.path);
              }}
            >
              <option value="">{t("🗂 트리…")}</option>
              {[...new Set(tree.map((n) => dirOf(n.path)))].map((dir) => (
                <optgroup key={dir} label={dir || t("(프로젝트)")}>
                  {tree
                    .filter((n) => dirOf(n.path) === dir)
                    .map((n) => (
                      <option key={n.path} value={n.path} disabled={n.kind === "ide"}>
                        {n.readOnly ? "🔒 " : ""}
                        {baseName(n.path)}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          )}
          <select aria-label={t("HAL 헤더 보기")} value="" onChange={(e) => e.target.value && void openHeader(e.target.value)}>
            <option value="">{t("헤더 보기…")}</option>
            {headerList.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>
        </nav>
        <span className={result && !result.ok ? "code-status error" : "code-status"} data-testid="build-status">
          {status}
        </span>
        <button onClick={() => setConfig({})} title={t("핀·클럭·주변장치를 설정하고 코드를 생성합니다 (CubeMX처럼)")} data-testid="open-config">
          {t("⚙ 설정(.ioc)")}
        </button>
        <button className="primary" onClick={() => void build()} disabled={comp.building || comp.phase === "loading"} title={t("브라우저 안에서 컴파일·링크하고 실행합니다 (Ctrl+B)")}>
          {t("▶ 빌드")}
        </button>
        <button onClick={() => setBig(!big)} aria-pressed={big} title={big ? t("작게") : t("크게 (회로 위에 띄움)")}>
          {big ? t("⤡ 작게") : t("⤢ 크게")}
        </button>
        <details
          className="code-menu"
          onToggle={(e) => {
            // Fixed to the window: the tab body scrolls and would clip it.
            const d = e.currentTarget;
            const r = d.querySelector("summary")!.getBoundingClientRect();
            setMenuAt({ right: window.innerWidth - r.right, ...(big ? { top: r.bottom + 2, bottom: "auto" } : { bottom: window.innerHeight - r.top + 2, top: "auto" }) });
          }}
        >
          <summary aria-label={t("코드 메뉴")}>⋯</summary>
          <div className="upload-pop" style={{ position: "fixed", left: "auto", ...menuAt }}>
            {offline.state !== "off" && (
              <button onClick={() => void cacheOffline()} disabled={offline.state === "caching" || offline.state === "ready"} data-testid="editor-offline">
                {offline.state === "ready"
                  ? t("✓ 편집기 오프라인 준비됨")
                  : offline.state === "caching"
                    ? t("편집기 받는 중 {pct}%", { pct: offline.total ? Math.floor(((offline.done ?? 0) / offline.total) * 100) : 0 })
                    : t("⬇ 편집기 오프라인으로 받기 (약 20 MB)")}
              </button>
            )}
            {offline.state === "off" && <span className="hint">{t("오프라인 저장은 설치된 앱(서비스 워커)에서만 됩니다")}</span>}
            {offline.state === "error" && <span className="error">{t("오프라인으로 받지 못했습니다: {error}", { error: offline.error ?? "" })}</span>}
            <button onClick={() => compiler.load()} disabled={comp.phase !== "idle" && comp.phase !== "failed"}>
              {t("컴파일러 미리 받기")}
            </button>
            {isCube && (
              <>
                <button onClick={() => void exportProjectZip()} data-testid="export-zip">
                  {t("⬇ zip으로 내보내기 (STM32CubeIDE)")}
                </button>
                <button onClick={() => code.ioc && download(`${safeProjectName(projectConfig(code).config.projectName)}.ioc`, new Blob([code.ioc], { type: "text/plain" }))}>{t("⬇ .ioc 내보내기")}</button>
              </>
            )}
            <button onClick={() => importInput.current?.click()}>{t("📁 CubeIDE 프로젝트 가져오기 (zip)")}</button>
            <button onClick={() => importDir.current?.click()}>{t("📁 CubeIDE 프로젝트 폴더 가져오기")}</button>
            {code.base && <button onClick={() => void resetToExample()}>{t("예제 원래 코드로 되돌리기")}</button>}
            <button onClick={removeCode}>{t("코드 지우기")}</button>
            {comp.llvm && <span className="hint">{comp.llvm}{comp.loadMs ? t(" · 시작 {s}초", { s: (comp.loadMs / 1000).toFixed(1) }) : ""}</span>}
          </div>
        </details>
      </div>
      {comp.phase === "loading" && !comp.starting && comp.total > 0 && (
        <progress className="code-progress" max={comp.total} value={comp.done} data-testid="compiler-progress" />
      )}
      <div className="code-main">
        <div className="code-editor" ref={host} data-testid="code-editor" />
        <div className="code-problems" data-testid="problems">
          <div className="code-problems-title">
            {t("문제")} <span className="dim">{problems.length ? countText(problems.filter((p) => p.severity !== "info").map((p) => ({ severity: p.severity })) as Diagnostic[]) : t("없음")}</span>
          </div>
          {notice && <p className="error">{notice}</p>}
          <ul>
            {problems.map((p) => (
              <li key={p.key} className={`problem p-${p.severity}`} data-severity={p.severity} data-line={p.line ?? ""} data-file={p.file ?? ""}>
                <button className="problem-where" onClick={() => goto(p.file, p.line)}>
                  <b>{SEVERITY_LABEL[p.severity]}</b> {p.file ? `${baseName(p.file)}${p.line ? `:${p.line}` : ""}` : ""}
                </button>{" "}
                <span className="problem-source">{p.source}</span> <span className="problem-msg">{p.message}</span>
                {p.why && (
                  <>
                    {" "}
                    <button className="why" onClick={() => setWhy(why === p.key ? null : p.key)} aria-expanded={why === p.key}>
                      {t("왜?")}
                    </button>
                    {why === p.key && <p className="why-text">{p.why}</p>}
                  </>
                )}
              </li>
            ))}
          </ul>
          {result?.ok && result.diagnostics.length === 0 && <p className="dim">{t("빌드: 경고 없음")}</p>}
        </div>
      </div>
    </div>
  );
}
