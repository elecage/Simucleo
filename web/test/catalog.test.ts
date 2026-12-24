// The example catalogue: at least twice the 55 examples there were before
// it, each with a title, a summary and (for an application) things to try.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import test from "node:test";
import { CATALOG, CATEGORIES } from "../scripts/catalog.mjs";

type Words = { title: string; summary: string; tryIt: string[] };
const all = Object.entries(CATALOG as Record<string, { category: string; level: number; ko: Words; en: Words }>);
const circuits = readdirSync(new URL("../examples", import.meta.url)).filter((f) => f.startsWith("app-"));

test("the catalogue has twice the examples, each described in both languages", () => {
  assert.ok(all.length >= 110, `${all.length} examples`);
  const categories = new Set(CATEGORIES.map(([id]: string[]) => id));
  for (const [name, x] of all) {
    assert.ok(categories.has(x.category), `${name}: category ${x.category}`);
    assert.ok(x.level >= 1 && x.level <= 3, `${name}: level ${x.level}`);
    for (const w of [x.ko, x.en]) assert.ok(w.title && w.summary, `${name}: title and summary`);
    assert.equal(x.ko.tryIt.length, x.en.tryIt.length, `${name}: the same things to try`);
    assert.doesNotMatch(x.en.title + x.en.summary + x.en.tryIt.join(), /[가-힣]/, `${name}: Korean in the English`);
  }
  assert.equal(new Set(all.map(([, x]) => x.ko.title)).size, all.length, "titles are unique");
});

test("every application example has its entry, circuit and firmware", () => {
  const apps = all.map(([n]) => n).filter((n) => n.startsWith("app-"));
  assert.ok(apps.length >= 60);
  assert.deepEqual(circuits.map((f) => f.replace(".simucleo.json", "")).sort(), [...apps].sort());
  for (const n of apps) assert.ok(existsSync(new URL(`../../firmware/${n}/main.c`, import.meta.url)), `${n}: main.c`);
});
