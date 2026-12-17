// Resizable panels: limits, the saved sizes and the CSS variables (`npm test`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clampSize, LIMITS, parseSizes, sizeVars } from "../src/layout/panelSizes.ts";

test("layout: sizes are kept inside each panel's limits", () => {
  assert.equal(clampSize("lib", 10), LIMITS.lib.min);
  assert.equal(clampSize("lib", 9999), LIMITS.lib.max);
  assert.equal(clampSize("insp", 300.4), 300);
  assert.equal(clampSize("bottom", 40), LIMITS.bottom.min);
});

test("layout: saved sizes are read back, bad ones dropped", () => {
  assert.deepEqual(parseSizes(null), {});
  assert.deepEqual(parseSizes("not json"), {});
  assert.deepEqual(parseSizes("[1,2]"), {});
  assert.deepEqual(parseSizes(JSON.stringify({ lib: 250, insp: "x", bottom: 5, other: 3, lesson: null })), {
    lib: 250,
    bottom: LIMITS.bottom.min,
  });
});

test("layout: only changed sizes become CSS variables, capped by the window", () => {
  assert.deepEqual(sizeVars({}), {});
  assert.deepEqual(sizeVars({ lib: 220, bottom: 400 }), {
    "--lib-size": "min(220px, 40vw)",
    "--bottom-size": "min(400px, 75vh)",
  });
});

test("layout: the grid falls back to the default sizes", () => {
  const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/styles.css"), "utf8");
  for (const v of ["--lib-size, 180px", "--insp-size, 260px", "--insp-size, 240px", "--lesson-size, 340px", "--bottom-size, 230px"])
    assert.ok(css.includes(`var(${v})`), v);
});
