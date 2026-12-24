// The sources the loaded ELF was built from by the code tab, as the source
// view's attached files (M33).
import { useMemo } from "react";
import { elfKey, type Attached } from "../upload/attach";
import type { CodeProject } from "./project";
import { PROJECT_ROOT } from "./sdk";

export function useCodeSources(code: CodeProject | undefined, firmware: Uint8Array | null): { loadedIsCode: boolean; codeSources: Attached | null } {
  const key = code?.built?.key;
  const files = code?.built?.files;
  const loadedIsCode = useMemo(() => !!key && !!firmware && elfKey(firmware) === key, [key, firmware]);
  const codeSources = useMemo<Attached | null>(
    () =>
      loadedIsCode && files && key
        ? {
            key,
            id: `code:${key}`,
            files: Object.fromEntries(files.map((f) => [`${PROJECT_ROOT}/${f.path}`, { from: f.path, text: f.text }])),
            missing: [],
            outside: [],
            ties: [],
            stored: true,
            bytes: 0,
          }
        : null,
    [loadedIsCode, files, key],
  );
  return { loadedIsCode, codeSources };
}
