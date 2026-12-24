// Every application example (firmware/app-*) used the way a person would:
// its circuit and firmware run on the WebAssembly core, buttons are
// pressed, sensors changed and text typed, and the console must answer.
//
//   npm run wasm; make the firmware; npm run test:apps [-- name …]
//
// The apps are shared out over a few processes, about half a minute in all.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { APPS } from "./catalog-apps.mjs";
import { loadAppModel } from "./appmodel.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const web = join(here, "..");

/** Within `ms` (6 s unless given) of simulated time the console says `re`, after what matched before. */
const see = (re, ms = 6000) => (r) => r.see(re, ms);
/** Nothing matches `re` for `ms`. */
const quiet = (re, ms) => (r) => r.quiet(re, ms);
const wait = (ms) => (r) => r.run(ms);
const set = (part, props) => (r) => r.set(part, props);
/** Hold a button, key ("kp:5") or "B1". */
const press = (part, ms = 120) => (r) => r.press(part, ms);
const hold = (part) => (r) => r.sim.press(part, true);
const release = (part) => (r) => r.sim.press(part, false);
const turn = (part, detents) => (r) => r.turn(part, detents);
const type = (text) => (r) => r.sim.consoleSend(`${text}\r\n`);
const phone = (text) => (r) => r.phone(text);
/** What a part shows (`PartVisual`) satisfies `ok` within `ms`. */
const shows = (part, what, ok, ms = 3000) => (r) => r.shows(part, what, ok, ms);
/** The number in the next match of `re` satisfies `ok`. */
const value = (re, what, ok, ms = 6000) => (r) => r.value(re, what, ok, ms);
const keys = (part, text) => (r) => [...text].forEach((k) => r.press(`${part}:${k}`, 80));

const lit = (v) => (v.brightness?.[0] ?? 0) > 0.05;
const dark = (v) => (v.brightness?.[0] ?? 0) < 0.01;
const angle = (deg) => (v) => Math.abs(v.angle - deg) < 6;

const TESTS = {
  // Smart home
  "app-keypad-lock": [see(/door locked/), keys("kp", "9999#"), see(/wrong code/), wait(800), keys("kp", "1234#"), see(/door open/), see(/door locked/), keys("kp", "*1234*5678#"), see(/code changed/), keys("kp", "5678#"), see(/door open/)],
  "app-rfid-lock": [see(/0 card/), set("rfid", { card: 1 }), see(/refused/), set("rfid", { card: 0 }), wait(1000), press("B1"), see(/place the new card/), set("rfid", { card: 1 }), see(/registered/), set("rfid", { card: 0 }), wait(1000), set("rfid", { card: 1 }), see(/open/), see(/locked/)],
  "app-door-alarm": [see(/off/), press("touch"), see(/leaving/), see(/armed/, 9000), set("door", { open: 1 }), see(/entry/), see(/ALARM/, 12000), press("touch"), see(/off/)],
  "app-motion-light": [wait(3500), set("pir", { person: 0.3, motion: 1 }), wait(300), set("pir", { person: 0.7, motion: 1 }), see(/^on/m), shows("lamp", "lit", lit), set("pir", { motion: 0 }), see(/^off/m, 15000), set("ldr", { lux: 5000 }), wait(300), set("pir", { person: 0.2 }), wait(300), set("pir", { person: 0.6, motion: 1 }), quiet(/^on/m, 1000)],
  "app-auto-curtain": [set("bh", { lux: 3000 }), see(/curtain closed/), set("bh", { lux: 800 }), quiet(/open/, 3000), set("bh", { lux: 200 }), see(/curtain open/), press("sw1"), see(/mode/)],
  "app-smart-plug": [press("sw1"), see(/^on/m), value(/([\d.]+) mA,/, "fan's current", (v) => v > 80 && v < 130), type("limit 50"), see(/limit 50/), see(/overload/), type("limit 500"), type("on"), see(/^on/m)],
  "app-gas-alarm": [see(/clean air/), set("gas", { ppm: 700 }), see(/ventilating/), set("gas", { ppm: 5000 }), see(/GAS ALARM/), set("gas", { ppm: 0 }), see(/normal/)],
  "app-fire-alarm": [see(/ready/), set("flame", { flame: 80 }), wait(500), set("flame", { flame: 0 }), quiet(/FIRE/, 4000), set("flame", { flame: 80 }), see(/FIRE/), set("flame", { flame: 0 }), press("B1"), see(/alarm off/)],
  "app-leak-guard": [set("leak", { level: 60 }), see(/LEAK: valve closed/), press("sw1"), see(/still wet/), set("leak", { level: 0 }), wait(300), press("sw1"), see(/valve open/)],
  "app-remote-fan": [press("ir:3"), see(/speed 3/), shows("m", "turning", (v) => Math.abs(v.rpm) > 50), press("ir:OK"), see(/timer 1\d s/), press("ir:0"), see(/speed 0/)],
  "app-clap-lamp": [press("mic", 60), wait(250), press("mic", 60), see(/lamp on/), shows("lamp", "lit", lit), wait(1500), press("mic", 60), see(/ignored/), wait(500), press("mic", 60), wait(250), press("mic", 60), see(/lamp off/)],
  "app-bluetooth-home": [see(/Waiting/), phone("lamp 70"), see(/phone: lamp 70/), shows("lamp", "lit", lit), phone("fan on"), see(/phone: fan on/), shows("fan", "turning", (v) => v.on > 0.9), phone("blind 50"), shows("blind", "at 90°", angle(90)), phone("status"), see(/phone: status/)],
  "app-mood-lamp": [turn("enc", 3), see(/colour \d/), press("enc"), see(/turning changes the bright/), turn("enc", -2), see(/bright\w* \d/)],
  "app-sunrise-alarm": [press("B1"), see(/alarm in 20 s/), see(/wake up/, 25000), press("sw1"), see(/good morning/), type("alarm 07:30"), see(/alarm 07:30/)],
  "app-doorbell": [press("touch"), see(/visitor 1/), press("sw1"), see(/disturb: on/), press("touch"), see(/visitor 2.*quiet/), press("B1"), see(/2\. 20/)],
  "app-weather-station": [see(/25\.0 C, 50%, 300 lx/), press("sw1"), see(/page 2/), set("aht", { temp: 32, humidity: 85 }), see(/too hot/)],
  "app-garage-door": [press("sw1"), see(/door open$/m), press("sw1"), see(/door closing/), set("eye", { distance: 5 }), see(/obstacle/), see(/door open/), set("eye", { distance: 30 }), wait(500), press("sw1"), see(/door closed/)],
  "app-pet-feeder": [press("sw1"), see(/pouring/), set("scale", { grams: 100 }), wait(700), set("scale", { grams: 210 }), see(/done: 2\d\d g/), press("sw1"), see(/still food/), set("scale", { grams: 0 }), wait(500), press("sw1"), see(/no food/, 15000)],
  "app-humidifier": [see(/humidifier on/), set("dht", { humidity: 70 }), see(/humidifier off/), set("pot", { position: 1 }), value(/target (\d+)%/, "target", (v) => v > 60)],

  // Everyday devices
  "app-pomodoro": [press("sw1"), see(/go/), press("sw1"), see(/paused/), press("sw2"), see(/rest/), press("sw1"), see(/go/), see(/focus \(rounds: 0\)/, 8000)],
  "app-kitchen-timer": [turn("enc", 1), wait(300), turn("enc", 1), wait(300), press("enc"), see(/start 0:/), see(/ready!/, 25000)],
  "app-kitchen-scale": [set("scale", { grams: 150 }), wait(700), press("sw1"), see(/tare/), type("target 250"), see(/target 250/), set("scale", { grams: 402 }), see(/reached: 25[0-3]/)],
  "app-dday-clock": [see(/New Year D-365/), type("event 2026-01-31 Picnic"), wait(200), press("sw1"), see(/Picnic D-30/, 3000)],
  "app-desk-lamp": [value(/desk (\d+) lx/, "light on the desk", (v) => Math.abs(v - 500) < 60, 5000), set("bh", { lux: 900 }), wait(2500), value(/lamp (\d+) %/, "lamp in a bright room", (v) => v === 0)],
  "app-posture-coach": [see(/60 cm/), set("us", { distance: 30 }), see(/too close/), shows("bad", "lit", lit), set("us", { distance: 60 }), see(/good/), shows("good", "lit", lit)],
  "app-pill-box": [press("B1"), see(/dose in 5 s/), see(/time for dose/, 9000), set("door", { open: 1 }), see(/taken \(1\)/), type("dose 12:30"), see(/dose at 12:30/)],
  "app-parking-lot": [set("out", { distance: 5 }), wait(300), set("out", { distance: 30 }), set("in", { distance: 5 }), wait(300), set("in", { distance: 30 }), see(/car in: 4 free/), set("in", { distance: 5 }), wait(300), set("in", { distance: 30 }), set("out", { distance: 5 }), wait(300), set("out", { distance: 30 }), see(/car out: 5 free/)],
  "app-queue-number": [press("sw1"), see(/ticket 1, 0 ahead/), press("sw1"), see(/ticket 2, 1 ahead/), press("sw2"), see(/number 1, please/), wait(500), press("sw2"), see(/number 2/), wait(500), press("sw2"), see(/nobody is waiting/)],
  "app-people-counter": [set("outer", { distance: 5 }), wait(200), set("inner", { distance: 5 }), wait(200), set("outer", { distance: 30 }), wait(200), set("inner", { distance: 30 }), see(/in: 1 inside/), set("inner", { distance: 5 }), wait(200), set("outer", { distance: 5 }), wait(200), set("inner", { distance: 30 }), wait(200), set("outer", { distance: 30 }), see(/out: 0 inside/)],
  "app-noise-meter": [value(/now (\d+)%/, "quiet room", (v) => v < 40), set("mic", { level: 95 }), see(/too loud/, 10000)],
  "app-reaction-game": [shows("go", "lit", lit, 8000), press("swB"), see(/B wins: \d+\.\d ms/), wait(3400), press("swA"), see(/A was too early/, 4000)],
  "app-memory-game": [(r) => r.playMemory(), see(/round 3/), press("sw1"), press("sw2"), press("sw3"), see(/wrong! You remembered|round 4/)],
  "app-shake-dice": [press("B1"), see(/\d \+ \d = \d+/), wait(500), set("imu", { ax: 2.5 }), wait(80), set("imu", { ax: -2.5 }), wait(80), set("imu", { ax: 0 }), see(/\d \+ \d = \d+/)],
  "app-digital-level": [set("imu", { roll: 12, pitch: -5 }), wait(1500), value(/x (-?[\d.]+)/, "roll", (v) => Math.abs(Math.abs(v) - 12) < 0.6), press("B1"), see(/zero set/), see(/x -?0\.\d, y -?0\.\d/)],
  "app-fridge-guard": [see(/door closed/), set("door", { open: 1 }), see(/CLOSE THE DOOR/, 9000), set("door", { open: 0 }), see(/closed after/), set("tmp", { temp: 12 }), see(/TOO WARM/, 9000)],
  "app-plant-watering": [see(/dry .*watering/), see(/done: 5\d %/, 40000)],
  "app-soil-monitor": [set("soil", { moisture: 5 }), see(/Water me/), press("sw1"), see(/^(?!Herbs).+ at/m)],
  "app-smart-farm": [see(/lux/), set("bh", { lux: 50 }), wait(3000), value(/^\d+,\d+,(\d+),/m, "grow light", (v) => v > 50), set("aht", { temp: 32 }), shows("fan", "turning", (v) => v.on > 0.9, 5000)],
  "app-water-tank": [see(/filling/), see(/waiting/, 30000), press("sw1"), see(/draining/), see(/filling/, 30000)],
  "app-incubator": [wait(15000), value(/([\d.]+) C, heater/, "temperature after a while", (v) => v > 30, 1500), type("set 30"), see(/set 30\.0/), type("kp 0.5"), see(/kp 0\.500/)],
  "app-temp-logger": [see(/#1 25\.00 C 50/, 15000), press("sw1"), see(/time,celsius/), see(/\d\d:\d\d:\d\d,25\.00,50/), (r) => r.reset(), see(/Logger: [1-9]/)],

  // Robots
  "app-robot-bluetooth": [wait(300), phone("f"), see(/f: 60 60/), phone("go 60 30"), see(/go 60 30: 60 30/), phone("s"), see(/s: 0 0/)],
  "app-line-follower": [see(/left|right/, 20000), quiet(/sensors \.\.\.\.\./, 20000)],
  "app-line-pid": [wait(20000), value(/driven (\d+) cm/, "distance after 20 s", (v) => v > 300, 1000), quiet(/error -?2\.5/, 5000), type("speed 0.4"), see(/speed 0\.40/)],
  "app-robot-avoid": [see(/turn/, 20000), see(/drive/, 5000), see(/turn/, 30000), (r) => r.neverStuck("car")],
  "app-wall-follower": [wait(8000), value(/wall at ([\d.]+)/, "distance to the wall", (v) => Math.abs(v - 12) < 3, 6000), (r) => r.neverStuck("car")],
  "app-robot-square": [see(/side 4/, 40000), see(/square done/, 20000), press("B1"), see(/side 1/)],
  "app-robot-parking": [value(/parked at ([\d.]+)/, "distance", (v) => Math.abs(v - 15) < 1.5, 15000)],
  "app-motor-speed": [wait(3000), value(/rpm (\d+)/, "speed", (v) => Math.abs(v - 90) < 6, 1000), set("mot", { load: 50 }), wait(3000), value(/rpm (\d+)/, "speed under load", (v) => Math.abs(v - 90) < 6, 1000), press("B1"), see(/PID off/), wait(2000), value(/rpm (\d+)/, "speed without PID", (v) => v < 80, 1000)],
  "app-motor-position": [press("sw1"), see(/to 90/), value(/arrived: ([\d.]+)/, "angle", (v) => Math.abs(v - 90) < 2.5), type("go 720"), value(/arrived: ([\d.]+)/, "angle", (v) => Math.abs(v - 720) < 2.5, 9000), press("sw2"), see(/to 0/)],
  "app-robot-arm": [type("base 30"), wait(1500), shows("base", "at 30°", angle(30)), press("B1"), see(/pick/), see(/place/, 9000), see(/done/, 9000), type("xy 120 60"), see(/there/), type("xy 900 0"), see(/out of reach/)],
  "app-arm-teach": [set("pot1", { position: 0.2 }), set("pot2", { position: 0.8 }), wait(1500), press("sw1"), see(/pose 1: 3[56] 14[34]/), set("pot1", { position: 0.7 }), wait(1500), press("sw1"), see(/pose 2/), press("sw2"), see(/playing/), see(/step 2/), see(/step 1/)],
  "app-radar": [see(/^90,4[456]$/m, 9000), set("us", { distance: 100 }), see(/^\d+,(99|100|101)$/m)],
  "app-pan-tilt": [set("joy", { x: 1 }), wait(1500), set("joy", { x: 0.5 }), value(/pan (\d+)/, "pan", (v) => v > 120 || v < 60), set("joy", { sw: 1 }), wait(200), set("joy", { sw: 0 }), see(/centre/), set("joy", { sw: 1 }), wait(1300), set("joy", { sw: 0 }), see(/patrol/)],
  "app-gimbal": [set("imu", { roll: 20 }), wait(2500), value(/roll (-?[\d.]+)/, "roll", (v) => Math.abs(Math.abs(v) - 20) < 1), (r) => r.differs("roll", 90, 12), press("B1"), see(/level is here/)],
  "app-conveyor": [set("eye", { distance: 5 }), see(/500 g: light|50\d g: light|49\d g: light/), set("eye", { distance: 30 }), wait(1500), set("scale", { grams: 1500 }), set("eye", { distance: 5 }), see(/heavy/), shows("heavy", "lit", lit), press("sw1"), see(/STOP/)],
  "app-elevator": [press("sw3"), see(/call: floor 3/), see(/doors open at floor 3/, 30000), press("sw1"), see(/doors open at floor 1/, 40000)],
  "app-quadruped": [press("B1"), see(/forward/), wait(1500), press("ir:LEFT"), see(/left/), press("B1"), see(/stand/)],

  // Tools
  "app-i2c-scanner": [see(/0x23 +BH1750/), see(/0x57/), see(/5 device/), press("B1"), see(/5 device/)],
  "app-servo-tester": [see(/90 deg, 1500 us/), set("pot", { position: 1 }), see(/180 deg/), press("sw1"), see(/\w+/)],
  "app-morse": [...[60, 60, 60, 400, 400, 400, 60, 60, 60].flatMap((ms, i) => [press("sw1", ms), wait(i % 3 === 2 ? 700 : 100)]), see(/S[^]*O[^]*S/, 3000), type("HI"), see(/sending HI/)],
  "app-metronome": [set("pot", { position: 1 }), see(/208 bpm/), ...Array.from({ length: 4 }, () => [press("sw1", 80), wait(360)]).flat(), see(/(11[5-9]|12[0-5]) bpm/), press("sw2"), see(/beats a bar/)],
  "app-command-shell": [type("servo D9 120"), see(/D9 = 120 degrees/), shows("sv", "at 120°", angle(120)), type("adc A0"), see(/A0 = 20\d\d \(1\.6\d V\)/), type("tone D8 440"), see(/440 Hz/), type("nonsense"), see(/try help/)],
};

class Run {
  constructor(name, model, Simulator) {
    this.model = model;
    this.project = JSON.parse(readFileSync(join(web, "examples", `${name}.simucleo.json`), "utf8"));
    const elf = join(web, "../firmware", name, "build", `${name}.elf`);
    if (!existsSync(elf)) throw new Error(`build it first: make -C firmware/${name}`);
    this.sim = new Simulator();
    this.sim.loadElf(readFileSync(elf));
    this.wire();
    this.log = "";
    this.at = 0; // what has been matched so far
  }
  wire() {
    this.sim.setWiring(JSON.stringify(this.model.toCircuit(this.project)), JSON.stringify(this.model.busCatalog()), JSON.stringify(this.model.boardSignals()));
  }
  run(ms) {
    for (let t = 0; t < ms; t += 10) {
      const why = this.sim.runForMs(10);
      if (why) throw new Error(`stopped: ${why}`);
    }
    this.log += this.sim.takeConsole();
  }
  part(id) {
    const p = this.project.parts.find((q) => q.id === id);
    if (!p) throw new Error(`no part ${id}`);
    return p;
  }
  set(id, props) {
    Object.assign(this.part(id).props, props);
    this.wire();
  }
  press(id, ms) {
    this.sim.press(id, true);
    this.run(ms);
    this.sim.press(id, false);
    this.run(60);
  }
  turn(id, detents) {
    for (let i = 0; i < Math.abs(detents); i++) {
      this.sim.rotate(id, Math.sign(detents));
      this.run(120);
    }
  }
  phone(text) {
    if (!this.connected) this.sim.bluetoothConnect(this.project.parts.find((p) => p.kind === "hc05").id, true);
    this.connected = true;
    this.sim.bluetoothSend(this.project.parts.find((p) => p.kind === "hc05").id, `${text}\n`);
  }
  reset() {
    this.sim.reset();
  }
  match(re) {
    const m = re.exec(this.log.slice(this.at));
    if (m) this.at += m.index + m[0].length;
    return m;
  }
  see(re, ms) {
    for (let t = 0; ; t += 50) {
      const m = this.match(re);
      if (m) return m;
      if (t >= ms) throw new Error(`${re} did not come within ${ms / 1000} s`);
      this.run(50);
    }
  }
  quiet(re, ms) {
    this.at = this.log.length;
    this.run(ms);
    if (re.test(this.log.slice(this.at))) throw new Error(`${re} came`);
  }
  value(re, what, ok, ms) {
    let last;
    this.at = this.log.length;
    for (let t = 0; t <= ms; t += 50) {
      for (let m; (m = this.match(re)); ) if (ok((last = Number(m[1])))) return;
      this.run(50);
    }
    throw new Error(`${what}: ${last}`);
  }
  visual(id) {
    return JSON.parse(this.sim.frame()).parts.find((v) => v.id === id) ?? {};
  }
  shows(id, what, ok, ms) {
    for (let t = 0; ; t += 50) {
      this.visual(id); // brightness is a mean since the last frame
      this.run(50);
      const v = this.visual(id);
      if (ok(v)) return;
      if (t >= ms) throw new Error(`${id} is not ${what}: ${JSON.stringify(v)}`);
    }
  }
  differs(id, deg, by) {
    const v = this.visual(id);
    if (Math.abs(v.angle - deg) < by) throw new Error(`${id} did not turn: ${v.angle}°`);
  }
  neverStuck(id) {
    const a = JSON.stringify(this.visual(id));
    this.run(3000);
    if (JSON.stringify(this.visual(id)) === a) throw new Error(`${id} does not move`);
  }
  /** Watch the lights of the memory game and repeat them, two rounds. */
  playMemory() {
    const leds = ["red", "green", "blue", "yellow"];
    for (let round = 1; round <= 2; round++) {
      this.see(new RegExp(`round ${round}`), 4000);
      const order = [];
      let on = -1;
      for (let t = 0, idle = 0; t < 8000 && idle < 900; t += 30) {
        this.run(30);
        const now = leds.findIndex((l) => lit(this.visual(l)));
        if (now >= 0 && now !== on) order.push(now);
        idle = now >= 0 || !order.length ? 0 : idle + 30;
        on = now;
      }
      for (const k of order) this.press(`sw${k + 1}`, 150);
    }
  }
}

for (const list of Object.values(TESTS)) if (!list.every((s) => typeof s === "function")) throw new Error("a step is not a function");

/** An example must not show a student a warning about its own circuit or registers. */
function noWarnings(r) {
  const f = JSON.parse(r.sim.frame());
  const all = [...f.circuitWarnings, ...f.warnings];
  if (all.length) throw new Error(`warning: ${all.join(" / ")}`);
}

async function worker(names) {
  const pkg = join(web, "src/wasm/pkg");
  const { initSync, Simulator } = await import(join(pkg, "simucleo_wasm.js"));
  initSync({ module: readFileSync(join(pkg, "simucleo_wasm_bg.wasm")) });
  const model = await loadAppModel();
  let failed = 0;
  for (const name of names) {
    let r;
    let step = 0;
    try {
      if (!TESTS[name]) throw new Error("no test: add one to scripts/test-apps.mjs");
      r = new Run(name, model, Simulator);
      r.run(300); // the page is up before anyone touches it
      noWarnings(r);
      for (const s of TESTS[name]) {
        step++;
        s(r);
        noWarnings(r);
      }
      console.log(`ok ${name}`);
    } catch (e) {
      failed++;
      r?.sim && (r.log += r.sim.takeConsole());
      console.log(`FAILED ${name}, step ${step}: ${e.message}\n${(r?.log ?? "").slice(-500).replace(/^/gm, "    | ")}`);
    }
    r?.sim.free();
  }
  process.exitCode = failed ? 1 : 0;
}

const args = process.argv.slice(2);
if (args[0] === "--worker") await worker(args.slice(1));
else {
  const names = args.length ? args : Object.keys(APPS);
  const n = Math.min(availableParallelism(), 4, names.length);
  const codes = await Promise.all(
    Array.from({ length: n }, (_, i) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", ...names.filter((_, k) => k % n === i)], { stdio: "inherit" });
      return new Promise((done) => child.on("exit", done));
    }),
  );
  process.exitCode = codes.some((c) => c !== 0) ? 1 : 0;
  console.log(process.exitCode ? "some apps failed" : `${names.length} apps behave`);
}
