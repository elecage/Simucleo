// The phone screen: its microphone and camera as the circuit's sensors, its
// vibration, the console's numbers as graphs, and lessons in its own words.
import { readFileSync } from "node:fs";
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const open = async (page: Page, example: string) => {
  await page.goto(`/#ex=${example}`);
  await expect(page.getByTestId("tip")).toBeVisible({ timeout: 20_000 });
};

/** A microphone and a camera the test plays into; every track is kept in `tracks`. */
const devicesOfTest = (page: Page) =>
  page.addInitScript(() => {
    const w = window as unknown as { tracks: MediaStreamTrack[]; loud: (x: number) => void; light: (x: number) => void; refuse: boolean; shakes: number[] };
    w.tracks = [];
    w.shakes = [];
    let gain: GainNode | undefined;
    let grey = 110;
    w.loud = (x) => void (gain && (gain.gain.value = x));
    w.light = (x) => void (grey = x);
    navigator.vibrate = (ms) => (w.shakes.push(ms as number), true);
    navigator.mediaDevices.getUserMedia = async (want) => {
      if (w.refuse) throw new DOMException("no", "NotAllowedError");
      let stream: MediaStream;
      if (want?.audio) {
        const ctx = new AudioContext();
        const [tone, out] = [ctx.createOscillator(), ctx.createMediaStreamDestination()];
        gain = ctx.createGain();
        gain.gain.value = 0.002;
        tone.connect(gain).connect(out);
        tone.start();
        stream = out.stream;
      } else {
        const c = document.createElement("canvas");
        [c.width, c.height] = [160, 120];
        const g = c.getContext("2d")!;
        const draw = () => ((g.fillStyle = `rgb(${grey},${grey},${grey})`), g.fillRect(0, 0, 160, 120));
        draw();
        setInterval(draw, 50);
        stream = c.captureStream(20);
      }
      w.tracks.push(...stream.getTracks());
      return stream;
    };
  });
const call = (page: Page, name: "loud" | "light", x: number) => page.evaluate(([n, x]) => (window as unknown as Record<string, (x: number) => void>)[n as string](x as number), [name, x] as const);
const live = (page: Page) => page.evaluate(() => (window as unknown as { tracks: MediaStreamTrack[] }).tracks.filter((x) => x.readyState === "live").length);

test("two claps into the phone switch the clap lamp; the microphone is let go of", async ({ page }) => {
  await devicesOfTest(page);
  await open(page, "app-clap-lamp");
  // Not allowed: said, and nothing is on.
  await page.evaluate(() => ((window as unknown as { refuse: boolean }).refuse = true));
  await button(page, "🎤 폰의 마이크로 듣기").tap();
  await expect(page.getByTestId("sense").getByRole("status")).toContainText("허용해야 합니다");
  await page.evaluate(() => ((window as unknown as { refuse: boolean }).refuse = false));
  await button(page, "🎤 폰의 마이크로 듣기").tap();
  await expect(button(page, "■ 마이크 멈추기")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // From another tab too.
  await button(page, "콘솔").tap();
  await expect(button(page, "■ 마이크 멈추기")).toBeVisible();
  await page.waitForTimeout(500);
  for (let i = 0; i < 2; i++) {
    await call(page, "loud", 0.9);
    await page.waitForTimeout(80);
    await call(page, "loud", 0.002);
    await page.waitForTimeout(420);
  }
  await expect(page.locator(".console")).toContainText("clap clap: lamp on");
  await button(page, "■ 마이크 멈추기").tap();
  await expect(button(page, "■ 마이크 멈추기")).toHaveCount(0);
  expect(await live(page)).toBe(0);
});

test("the camera is the light sensor; off when the page is left", async ({ page }) => {
  await devicesOfTest(page);
  await open(page, "app-desk-lamp");
  await page.getByRole("button", { name: /BH1750/ }).tap();
  await button(page, "📷 폰의 카메라로 밝기 재기").tap();
  await expect(button(page, "■ 카메라 멈추기")).toBeVisible();
  const lux = async () => Number((await page.locator(".range b").first().textContent())!.split(" ")[0]);
  await page.locator(".ranges summary").tap().catch(() => {});
  await expect.poll(lux).toBeGreaterThan(100);
  await call(page, "light", 0);
  await expect.poll(lux).toBeLessThan(6);
  await call(page, "light", 255);
  await expect.poll(lux).toBeGreaterThan(1500);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(button(page, "📷 폰의 카메라로 밝기 재기")).toBeVisible();
  expect(await live(page)).toBe(0);
});

test("grading lets go of the camera, whose light would move what is checked", async ({ page }) => {
  await devicesOfTest(page);
  await page.goto("/#lesson=ldr-nightlight");
  await expect(page.locator(".lesson-steps")).toBeVisible({ timeout: 20_000 });
  await button(page, "조작").tap();
  await button(page, "📷 폰의 카메라로 밝기 재기").tap();
  await expect(button(page, "■ 카메라 멈추기")).toBeVisible();
  await page.locator(".tab-row").getByRole("button", { name: "실습", exact: true }).tap();
  await page.getByRole("button", { name: /채점/ }).first().tap();
  await expect(page.getByTestId("grade-progress")).toBeVisible();
  await expect(button(page, "■ 카메라 멈추기")).toHaveCount(0);
  expect(await live(page)).toBe(0);
  // Nor is it switched on meanwhile.
  await expect(page.getByText("채점하는 동안 폰의 센서를 껐습니다.")).toBeVisible();
  await button(page, "조작").tap();
  await expect(button(page, "📷 폰의 카메라로 밝기 재기")).toBeDisabled();
  await expect(button(page, "📷 폰의 카메라로 밝기 재기")).toBeEnabled({ timeout: 30_000 });
});

test("asked for while the grading begins, the camera stays off", async ({ page }) => {
  await devicesOfTest(page);
  await page.goto("/#lesson=ldr-nightlight");
  await expect(page.locator(".lesson-steps")).toBeVisible({ timeout: 20_000 });
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (want) => new Promise((done, no) => setTimeout(() => get(want).then(done, no), 2500));
  });
  await button(page, "조작").tap();
  await button(page, "📷 폰의 카메라로 밝기 재기").tap();
  await page.locator(".tab-row").getByRole("button", { name: "실습", exact: true }).tap();
  await page.getByRole("button", { name: /채점/ }).first().tap();
  await expect(page.getByTestId("grade-progress")).toBeVisible();
  await page.waitForTimeout(3000);
  await expect(button(page, "■ 카메라 멈추기")).toHaveCount(0);
  expect(await live(page)).toBe(0);
});

test("left while the camera was being asked for: it does not stay on", async ({ page }) => {
  await devicesOfTest(page);
  await open(page, "app-desk-lamp");
  await page.evaluate(() => {
    const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = (want) => new Promise((done, no) => setTimeout(() => get(want).then(done, no), 1000));
  });
  await page.getByRole("button", { name: /BH1750/ }).tap();
  await button(page, "📷 폰의 카메라로 밝기 재기").tap();
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(1500);
  await expect(button(page, "📷 폰의 카메라로 밝기 재기")).toBeEnabled();
  expect(await live(page)).toBe(0);
});

test("the phone shakes with the motor once it is switched on", async ({ page }) => {
  await devicesOfTest(page);
  await open(page, "app-robot-square");
  const shakes = () => page.evaluate(() => (window as unknown as { shakes: number[] }).shakes.filter((ms) => ms > 0).length);
  await page.waitForTimeout(500);
  expect(await shakes()).toBe(0);
  await button(page, "진동 켜기").tap();
  await expect(button(page, "진동 끄기")).toBeVisible();
  await expect.poll(shakes, { timeout: 15_000 }).toBeGreaterThan(3);
  await button(page, "진동 끄기").tap();
  const n = await shakes();
  await page.waitForTimeout(600);
  expect(await shakes()).toBe(n);
});

test("the console's numbers as graphs and as a CSV file", async ({ page }) => {
  await open(page, "app-desk-lamp");
  await button(page, "콘솔").tap();
  await button(page, "📈 그래프").tap();
  const plot = page.getByTestId("plot");
  await expect(plot.locator("figure").first()).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const names = await plot.locator("figure").evaluateAll((all) => all.map((f) => (f as HTMLElement).dataset.series));
  // Left out, and drawn again.
  await plot.getByRole("button", { name: names[0]!, exact: true }).tap();
  await expect(plot.locator("figure")).toHaveCount(names.length - 1);
  await plot.getByRole("button", { name: names[0]!, exact: true }).tap();
  await page.waitForTimeout(3000);
  expect((await plot.locator("polyline").first().getAttribute("points"))!.split(" ").length).toBeGreaterThan(1);
  await page.evaluate(() => (navigator.canShare = () => false));
  const file = page.waitForEvent("download");
  await button(page, "CSV로 저장").tap();
  const text = readFileSync(await (await file).path(), "utf8");
  expect(text).toMatch(/^\uFEFF시간 \(s\),/);
  expect(text.trim().split("\r\n").length).toBeGreaterThan(2);
  await button(page, "글자").tap();
  await expect(page.locator(".console")).toBeVisible();
});

test("a lesson speaks of the phone's tabs, and so does a copy of it", async ({ page }) => {
  await page.goto("/#lesson=led-on");
  await expect(page.locator(".lesson-steps")).toContainText("LED 5mm 하나와 저항 하나가 꽂혀 있습니다", { timeout: 20_000 });
  await expect(page.locator(".lesson-steps")).not.toContainText("부품 목록");
});
