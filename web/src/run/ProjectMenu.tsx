// Project file actions: new, open, save (.simucleo.json), image export.
import { useRef, useState } from "react";
import { download, exportSvg, serialize, svgToPng, toBase64 } from "../editor/project";
import type { Project } from "../editor/model";
import type { Runner } from "../sim/useRunner";
import { switchView } from "../phone/view";
import { t } from "../i18n";

interface Props {
  project: Project;
  name: string;
  runner: Runner;
  onNew(): void;
  onOpenText(text: string): void;
}

// Keep letters of any script (Korean names stay readable), digits, . and -.
export const slug = (s: string) => s.trim().replace(/[^\p{L}\p{N}.-]+/gu, "_") || "simucleo";

/** Download the project as a `.simucleo.json` file. */
export function saveProjectFile(project: Project, name: string, runner: Pick<Runner, "firmware" | "firmwareExample" | "firmwareBytes">, withElf: boolean) {
  let fw;
  if (runner.firmware) {
    fw = { name: runner.firmware, example: runner.firmwareExample ?? undefined } as {
      name: string;
      example?: string;
      data?: string;
    };
    if (withElf && runner.firmwareBytes) fw.data = toBase64(runner.firmwareBytes);
  }
  download(`${slug(name)}.simucleo.json`, new Blob([serialize(project, name, fw)], { type: "application/json" }));
}

/** The circuit on screen, the schematic or the breadboard, as a PNG. */
/** …as an SVG. */
export const drawingOf = (within: ParentNode = document): Blob | null => {
  const el = shown(within);
  return el && new Blob([exportSvg(el)], { type: "image/svg+xml" });
};
export async function pictureOf(within: ParentNode = document): Promise<Blob | null> {
  const el = shown(within);
  return el && svgToPng(exportSvg(el));
}
const shown = (within: ParentNode) => [...within.querySelectorAll<SVGSVGElement>("svg.schematic, svg.canvas")].find((e) => e.getClientRects().length > 0) ?? null;

export function ProjectMenu({ project, name, runner, onNew, onOpenText }: Props) {
  const [withElf, setWithElf] = useState(true);
  const fileRef = useRef<HTMLInputElement>(null);

  const save = () => saveProjectFile(project, name, runner, withElf);

  const saveSvg = () => {
    const svg = drawingOf();
    if (svg) download(`${slug(name)}.svg`, svg);
  };
  const savePng = async () => {
    const png = await pictureOf();
    if (png) download(`${slug(name)}.png`, png);
  };

  // In the bar, or in the "⋯" menu of a small screen.
  const rarer = (cls: string) => (
    <>
      <label className={`check ${cls}`} title={t("저장할 때 불러온 ELF를 파일에 넣습니다")}>
        <input type="checkbox" checked={withElf} onChange={(e) => setWithElf(e.target.checked)} /> {t("ELF 포함")}
      </label>
      <button className={cls} onClick={saveSvg} title={t("보고 있는 배선도나 회로도를 SVG 그림으로 저장")}>SVG</button>
      <button className={cls} onClick={savePng} title={t("보고 있는 배선도나 회로도를 PNG 그림으로 저장 (2배 해상도)")}>PNG</button>
    </>
  );

  return (
    <div className="project-menu">
      <button onClick={onNew} title={t("빈 보드와 브레드보드로 시작")}>{t("새로")}</button>
      <button onClick={() => fileRef.current?.click()} title={t(".simucleo.json 프로젝트 열기")}>{t("열기")}</button>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="project-input"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (f) onOpenText(await f.text());
          e.target.value = "";
        }}
      />
      <button onClick={save} title={t("배선과 부품 속성(선택: ELF 포함)을 파일로 저장")}>{t("저장")}</button>
      {rarer("wide-only")}
      <details className="more-menu">
        <summary aria-label={t("더 보기")} title={t("더 보기")}>⋯</summary>
        <div>
          {rarer("")}
          <button onClick={() => switchView("phone")} title={t("예제를 골라 실행하고 조작하는 스마트폰용 화면으로 바꿉니다")}>{t("📱 폰 화면")}</button>
        </div>
      </details>
    </div>
  );
}
