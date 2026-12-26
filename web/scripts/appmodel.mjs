// The app's own part catalogue and circuit model, loaded into Node for the
// layout check (test/m38.test.ts) and the example routing helper
// (scripts/route.mjs). The part definitions are .tsx (they draw
// themselves), so they are bundled with esbuild first instead of
// duplicating their pins and sizes here.
import { buildSync } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const web = join(dirname(fileURLToPath(import.meta.url)), "..");

const entry = `
export { PART_BY_KIND, busCatalog, boardSignals } from "./src/parts/index.ts";
export { toCircuit } from "./src/editor/model.ts";
export { projectNets } from "./src/editor/nets.ts";
export { checksFromWiring } from "./src/lessons/fromWiring.ts";
export { evaluateWiring } from "./src/lessons/wiring.ts";
export { askLabels, BOARD_PINS, context, onBoard, failingChecks, lessonAsks } from "./src/phone/lessons.ts";
export { addWired, RECIPES } from "./src/phone/autowire.ts";
export { canStart, devicesOf, insertSnippet, insertUnder, snippetGroups, starterCode } from "./src/phone/snippets.ts";
export { challengesFor } from "./src/phone/challenges.ts";
export { challengesOf, lcdInCode, ownGoal, partsInUse, sayGoal } from "./src/phone/ownGoals.ts";
export { handedIn, ofStudent } from "./src/phone/results.ts";
export { pinCheck, renamePin } from "./src/phone/pinCheck.ts";
export { wiredPinsOf } from "./src/cube/wiredPins.ts";
export { defaultProject } from "./src/editor/model.ts";
export { beforePower, loadOf, needsOf, stepsOf, partNames, pinWord, placeName, wireColorName } from "./src/phone/real/build.ts";
export { onTable } from "./src/phone/real/table.ts";
export { REAL } from "./src/phone/real/parts.ts";
export { symptomsOf } from "./src/phone/real/trouble.ts";
export { pinChoices, withPicks, without } from "./src/phone/wires.ts";
`;

/** `{ PART_BY_KIND, busCatalog, boardSignals, toCircuit, projectNets, … }` of the app. */
export async function loadAppModel() {
  const out = buildSync({
    stdin: { contents: entry, resolveDir: web, loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    jsx: "automatic",
    loader: { ".css": "empty" },
    logLevel: "silent",
  });
  // React is bundled too: a data: URL cannot resolve bare imports.
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString("base64")}`);
}

/** Nets of a project (src/editor/nets.ts) as lists of pin keys (`part:pin`). */
export function projectNets(model, project) {
  return model.projectNets(project).map((net) => net.map((p) => `${p.part}:${p.pin}`));
}

/**
 * The connectivity that matters: nets of every pin that is not a
 * breadboard hole, each sorted, nets of one pin left out (an unconnected
 * pin), sorted. Two layouts with equal `essentialNets` are the same circuit.
 */
export function essentialNets(model, project) {
  const kind = new Map(project.parts.map((p) => [p.id, p.kind]));
  return projectNets(model, project)
    .map((net) => net.filter((k) => !String(kind.get(k.slice(0, k.indexOf(":"))) ?? "").startsWith("breadboard")).sort())
    .filter((net) => net.length >= 2)
    .map((net) => net.join(" "))
    .sort();
}
