// Phase 9 of the phone screen: its microphone, camera and vibration, and the
// console's numbers over time.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { reword } from "../src/lessons/words.ts";
import type { Lesson } from "../src/lessons/types.ts";
import { canBeFelt, feel, shakeFor } from "../src/phone/feel.ts";
import { Brightness, Loudness, loudest, lumaOf, luxOf } from "../src/phone/sense.ts";
import { bounds, PrintedLog, readLine, thin } from "../src/phone/series.ts";

test("the quiet of the room is 40 dB, a clap is well over the sensor's 75", () => {
  for (const quiet of [0.001, 0.01]) {
    const l = new Loudness();
    assert.equal(l.hear(quiet), 40);
    for (let i = 0; i < 40; i++) assert.ok([null, 40].includes(l.hear(quiet * (1 + 0.1 * (i % 2)))), "a room is never quite still");
    const clap = l.hear(quiet * 150)!;
    assert.ok(clap >= 80 && clap <= 90, String(clap));
    // It dies away over some values, down to the quiet again.
    const after = Array.from({ length: 10 }, () => l.hear(quiet) ?? 0);
    assert.ok(after[0] >= 75 && after[0] < clap);
    assert.equal(after.filter(Boolean).at(-1), 40);
  }
});

test("a silent microphone, one switched on in the noise", () => {
  const l = new Loudness();
  assert.equal(l.hear(0), 40);
  assert.equal(l.hear(0), null);
  const noisy = new Loudness();
  noisy.hear(0.2);
  for (let i = 0; i < 30; i++) noisy.hear(0.002);
  assert.ok(noisy.hear(0.2)! > 75);
});

test("a clap shorter than the samples is found", () => {
  const s = new Float32Array(2048);
  for (let i = 1000; i < 1256; i++) s[i] = i % 2 ? 0.5 : -0.5;
  assert.ok(loudest(s) > 0.3);
  assert.equal(loudest([]), 0);
});

test("covered, a room, a lamp", () => {
  assert.ok(luxOf(0) <= 2 && luxOf(3) < 6);
  assert.ok(luxOf(110) > 150 && luxOf(110) < 400);
  assert.ok(Math.abs(luxOf(255) - 2000) < 10);
  assert.ok(Math.abs(lumaOf([255, 255, 255, 255, 0, 0, 0, 255]) - 127.5) < 0.1);
  const b = new Brightness();
  const room = b.see(110)!;
  assert.equal(b.see(111), null);
  let last = room;
  for (let i = 0; i < 8; i++) last = b.see(2) ?? last;
  assert.ok(last < 6, String(last));
});

test("what is felt: a relay moving over, a motor by its speed, nothing at rest", () => {
  const parts = [{ id: "r", kind: "relay" }, { id: "m", kind: "dc-motor" }, { id: "s", kind: "servo" }, { id: "l", kind: "led-5mm" }];
  assert.equal(canBeFelt(parts), true);
  assert.equal(canBeFelt([{ kind: "led-5mm" }]), false);
  const rest = { r: { closed: false }, m: { rpm: 0 }, s: { angle: 90 } };
  assert.equal(shakeFor(feel(parts, rest, null)), 0);
  assert.equal(shakeFor(feel(parts, { ...rest, r: { closed: true } }, rest)), 40);
  assert.equal(feel(parts, { ...rest, r: { closed: true } }, null).knock, false, "not for what it was from the start");
  const [slow, fast] = [30, 300].map((rpm) => shakeFor(feel(parts, { ...rest, m: { rpm: -rpm } }, rest)));
  assert.ok(slow > 0 && slow < fast && fast <= 100);
  assert.ok(shakeFor(feel(parts, { ...rest, s: { angle: 120 } }, rest)) > 0);
});

const read = (line: string) => Object.fromEntries(readLine(line).map(({ name, value }) => [name, value]));

test("the numbers of a line, with their names", () => {
  assert.deepEqual(read("room 320 lx, lamp 40 %, desk 415 lx"), { "room (lx)": 320, "lamp (%)": 40, "desk (lx)": 415 });
  assert.deepEqual(read("pot 2048 servo 1500 us | x"), { pot: 2048, "servo (us)": 1500 });
  assert.deepEqual(read("x -1.5, y 0.3"), { x: -1.5, y: 0.3 });
  assert.deepEqual(read("temp=23.5 hum=40"), { temp: 23.5, hum: 40 });
  assert.deepEqual(read("light 3100 -> LED 100%"), { light: 3100, "LED (%)": 100 });
  assert.deepEqual(read("D7 (PA8) = 1"), { "D7 (PA8)": 1 });
  assert.deepEqual(read("dist 50.0 cm  zone GREEN"), { "dist (cm)": 50 });
  assert.deepEqual(read("23.4 C, flame 12%"), { "°C": 23.4, "flame (%)": 12 });
  assert.deepEqual(read("1,2.5,-3"), { 값: 1, "값 2": 2.5, "값 3": -3 });
  assert.deepEqual(read("found 0x3C at 12:30:15 2026-12-25, 3V3"), {});
  assert.deepEqual(read("Clap twice"), {});
});

test("as they are printed in Korean, and what is no name", () => {
  assert.deepEqual(read("온도 25.3도 습도 40%"), { "온도 (도)": 25.3, "습도 (%)": 40 });
  assert.deepEqual(read("거리 12.5cm, 3번 눌림"), { "거리 (cm)": 12.5, 번: 3 });
  assert.deepEqual(read("온도는 25.3도입니다"), { 온도는: 25.3 });
  assert.deepEqual(read("온도는 25도이고 습도는 40%입니다"), { 온도는: 25, "습도는 (%)": 40 });
  assert.deepEqual(read("#2 28-000018DB98E2 80.00 C"), { "#2 …98E2 (°C)": 80 });
  for (const n of [1, 2, 30]) assert.deepEqual(read(`#${n} 25.00 C 50 %`), { "°C": 25, "%": 50 }, "a line's own number is no name");
  assert.deepEqual(read("card 04A1B2C3D4 seen"), {});
  assert.deepEqual(read("steps 12345678"), { steps: 12345678 });
  for (const pair of ["U+ V-", "V+ W-", "W+ U-"]) assert.equal(read(`halls ABC 101  ${pair}  rpm 300`).rpm, 300);
  assert.deepEqual(Object.keys(read("halls ABC 101  W+ V-  rpm 300")), ["halls ABC", "rpm"]);
  for (const way of ["CW ", "CCW"]) assert.deepEqual(read(`rev 1 ${way}: position 800 microsteps = 45.0 deg`), { rev: 1, position: 800, "microsteps (deg)": 45 });
  assert.deepEqual(read("lamp (target 40 %)"), { "lamp target (%)": 40 });
  assert.deepEqual(read("speed 30 km/h, a 9.8 m/s2, i 1e-3, x .5"), { "speed (km/h)": 30, "a (m/s2)": 9.8, i: 0.001, x: 0.5 });
});

test("a reset between two frames without a line is another run", () => {
  const log = new PrintedLog();
  log.add(5, "clock 84\n");
  log.add(900, "");
  log.add(2, "");
  assert.equal(log.rows.length, 0);
  log.add(5, "clock 84\n");
  assert.equal(log.rows.length, 1);
});

test("what the examples print has the same names whatever the numbers are", () => {
  const firmware = new URL("../../firmware/", import.meta.url);
  const moved: string[] = [];
  let lines = 0;
  for (const dir of readdirSync(firmware)) {
    const file = new URL(`${dir}/main.c`, firmware);
    if (!existsSync(file)) continue;
    for (const call of readFileSync(file, "utf8").matchAll(/printf\(\s*((?:"(?:[^"\\]|\\.)*"\s*)+)/g)) {
      const format = [...call[1].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join("").replace(/\\[rn]/g, "");
      // (A version is part of the name: "app v3".)
      if (!/%[-+ 0-9.]*l*[dufi]/.test(format) || /v%l?u/.test(format)) continue;
      lines++;
      const names = [3, 47, 512, 4095].map((n) => {
        let i = 0;
        const line = format.replace(/%([-+ 0#]*)(\d*)(?:\.(\d+))?[lh]*([a-zA-Z%])/g, (_, flags: string, width: string, places: string | undefined, kind: string) => {
          i++;
          if (kind === "%") return "%";
          if (kind === "s" || kind === "c") return "a";
          if (/[xX]/.test(kind)) return (n * 7 + i).toString(16).toUpperCase().padStart(+width, "0");
          const v = kind === "f" ? (n + i + 0.5).toFixed(+(places ?? 6)) : String(n + i);
          return v.padStart(+width, flags.includes("0") ? "0" : " ");
        });
        return readLine(line).map((r) => r.name).join(" | ");
      });
      if (new Set(names).size > 1) moved.push(`${dir}: ${format} → ${[...new Set(names)].join(" // ")}`);
    }
  }
  assert.ok(lines > 150);
  assert.deepEqual(moved, []);
});

test("a table with a head; a word that comes once makes way", () => {
  const log = new PrintedLog();
  log.add(1, "soil,lux,grow\n40,300,0\n");
  log.add(2, "41,310,50\n");
  assert.deepEqual(log.names, ["soil", "lux", "grow"]);
  for (let i = 0; i < 60; i++) log.add(10 + i, `once${String.fromCharCode(97 + (i % 26))}${i > 25 ? "x" : ""}${i > 51 ? "y" : ""} 5\n`);
  log.add(100, "late 1\n");
  log.add(101, "late 2\n");
  assert.ok(log.names.includes("late") && log.names.includes("soil") && log.names.length <= 24);
  assert.deepEqual(log.useful().slice(0, 4), ["soil", "lux", "grow", "late"]);
});

test("a long log says from when on it is", () => {
  const log = new PrintedLog();
  for (let i = 0; i <= 20_000; i++) log.add(i * 10, "x 1\n");
  assert.equal(log.cut, 20_000);
  log.clear();
  assert.equal(log.cut, null);
});

test("a log: lines that come in pieces, rows, a reset, CSV", () => {
  const log = new PrintedLog();
  log.add(100, "temp 2");
  log.add(150, "1.5 C\r\nhum 40 %\r\n");
  log.add(1150, "temp 22.0 C\r\nhum 41 %\r\ndone\r\n");
  assert.deepEqual(log.names, ["temp (°C)", "hum (%)"]);
  assert.deepEqual(log.points("temp (°C)"), [[150, 21.5], [1150, 22]]);
  assert.deepEqual(log.points("temp (°C)", 1000), [[1150, 22]]);
  assert.deepEqual(log.liveliest(), ["temp (°C)", "hum (%)"]);
  const csv = log.csv((v) => String(v ?? ""));
  assert.equal(csv, "\uFEFF시간 (s),temp (°C),hum (%)\r\n0.15,21.5,40\r\n1.15,22,41\r\n");
  log.add(20, "temp 5 C\n");
  assert.deepEqual(log.points("temp (°C)"), [[20, 5]]);
});

test("a long log keeps its peaks when it is drawn", () => {
  const all = Array.from({ length: 5000 }, (_, i) => [i, i === 2500 ? 99 : i % 3] as [number, number]);
  const few = thin(all, 100);
  assert.ok(few.length <= 200);
  assert.ok(few.some(([, v]) => v === 99));
  assert.ok(few.every(([at], i) => !i || at >= few[i - 1][0]));
  assert.deepEqual(few.at(-1)![0] > 4900, true);
});

test("axis bounds are round and have a height", () => {
  assert.deepEqual(bounds([21.3, 24.9]), [21, 25]);
  assert.deepEqual(bounds([0, 97]), [0, 100]);
  const [a, b] = bounds([5, 5]);
  assert.ok(a < 5 && b > 5);
  assert.deepEqual(bounds([]), [0, 1]);
});

test("on the phone no lesson speaks of the PC's screen", () => {
  const dir = new URL("../lessons/", import.meta.url);
  const words = JSON.parse(readFileSync(new URL("phone/words.json", dir), "utf8")) as Record<string, [string, string]>;
  const used = new Set<string>();
  const left: string[] = [];
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const { steps, goal, objectives, prereq, mistakes, challenges } = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as Lesson;
    for (const line of [goal, objectives, prereq, mistakes, challenges, steps.map((s) => [s.text, s.hint, s.theory])].flat(3)) {
      if (!line) continue;
      if (words[line]) used.add(line);
      const said = words[line]?.[0] ?? line;
      if (/캔버스|부품 목록|속성 창|마우스|클릭|휠|툴바|업로드|오실로스코프|스코프[로의에 ]|넷리스트|가상 콘솔|아래 콘솔|아래 \*\*(?!채점)|Delete/.test(said)) left.push(`${f}: ${said}`);
    }
  }
  assert.deepEqual(left, []);
  assert.deepEqual(Object.keys(words).filter((k) => !used.has(k)), [], "lines no lesson has (any more)");
  for (const [ko, en] of Object.values(words)) assert.ok(/[가-힣]/.test(ko) && !/[가-힣]/.test(en), en);
});

test("a lesson copied on one screen is in the words of the other there", () => {
  const words = JSON.parse(readFileSync(new URL("../lessons/phone/words.json", import.meta.url), "utf8")) as Record<string, [string, string]>;
  const phone = new Map(Object.entries(words).map(([pc, [ko]]) => [pc, ko]));
  const pc = new Map([...phone].map(([a, b]) => [b, a]));
  assert.equal(pc.size, phone.size, "each line has one of its own");
  const l = JSON.parse(readFileSync(new URL("../lessons/a1-led-on.json", import.meta.url), "utf8")) as Lesson;
  const there = reword(l, phone);
  assert.notDeepEqual(there, l);
  assert.deepEqual(reword(there, pc), l);
  // Edited since: one text; the author's own line stays.
  const edited = { ...there, steps: [{ ...there.steps[0], text: ["내가 쓴 줄", ...there.steps[0].text].join("\n") }] };
  assert.equal(reword(edited, pc).steps[0].text, ["내가 쓴 줄", ...l.steps[0].text].join("\n"));
});
