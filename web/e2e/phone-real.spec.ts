// The phone screen: "실물 보드로 만들기" (parts, wires one at a time, the file
// for the board, what to look at when it fails), and the words' size sideways.
import { readFileSync } from "node:fs";
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const box = (page: Page) => page.getByRole("dialog", { name: "실물 보드로 만들기" });
const open = async (page: Page, example: string) => {
  await page.goto(`/#ex=${example}`);
  await expect(page.getByTestId("bench-status")).toContainText("×", { timeout: 20_000 });
};
const real = async (page: Page) => {
  await button(page, "회로 메뉴").tap();
  await button(page, "🔧 실물 보드로 만들기").tap();
  await expect(box(page)).toBeVisible();
};

test("the circuit is built on the table: parts, then wire after wire, going on where it was left", async ({ page }) => {
  await open(page, "hal-relay");
  await real(page);
  await expect(box(page).getByText("LED 5mm 노랑 × 1")).toBeVisible();
  await box(page).getByLabel(/^택트 스위치 × 1/).check();
  await fits(page);
  await button(page, "꽂으러 가기").tap();
  const step = page.getByTestId("real-step");
  await expect(step).toContainText("택트 스위치 꽂기");
  await expect(step).toContainText("1a → 브레드보드 e6");
  await expect(box(page).getByText("USB와 전원을 빼 두세요")).toBeVisible();
  await button(page, "✓ 꽂았어요").tap();
  await expect(step).toContainText("LED 5mm 노랑 꽂기");
  await button(page, "✓ 꽂았어요").tap();
  await button(page, "✓ 꽂았어요").tap();
  await button(page, "✓ 놓았어요").tap();
  await expect(step).toContainText("검정 선");
  await expect(step).toContainText("브레드보드 j14");
  // The drawing goes to the wire's end, and holds only what is there by now.
  const drawing = page.getByTestId("real-drawing");
  await expect(drawing.locator(".wire")).toHaveCount(1);
  const view = await drawing.locator("svg.canvas").getAttribute("viewBox");
  await button(page, "다른 쪽 끝").tap();
  await expect.poll(() => drawing.locator("svg.canvas").getAttribute("viewBox")).not.toBe(view);
  await button(page, "✓ 꽂았어요").tap();
  // Left and come back to, with the page loaded anew.
  await page.reload();
  await expect(page.getByTestId("bench-status")).toContainText("×", { timeout: 20_000 });
  await real(page);
  await expect(box(page).getByText("15개 가운데 5개")).toBeVisible();
  await expect(step).toContainText("6 / 15");
  while (await step.isVisible()) await button(page, "✓ 꽂았어요").tap();
  await expect(page.getByTestId("real-looks").locator("[data-ok=false]")).toHaveCount(0);
  await expect(page.getByTestId("real-looks")).toContainText("전원과 GND가 바로 이어진 곳이 없습니다");
  await fits(page);
  await button(page, "프로그램 넣으러 가기").tap();
  await expect(button(page, "⬇ 보드에 넣을 파일(.bin) 만들기")).toBeVisible();
});

test("the program goes out as a .bin that begins with the vector table", async ({ page }) => {
  await page.addInitScript(() => void (navigator.canShare = () => false));
  await open(page, "hal-pwm-led");
  await real(page);
  await button(page, "넣기").tap();
  const [file] = await Promise.all([page.waitForEvent("download"), button(page, "⬇ 보드에 넣을 파일(.bin) 만들기").tap()]);
  const bin = readFileSync(await file.path());
  expect(bin.readUInt32LE(0) >>> 24).toBe(0x20);
  expect(bin.readUInt32LE(4) >>> 24).toBe(0x08);
  await expect(box(page).getByRole("status")).toContainText(/\.bin \(\d+\.\d KB\)을 만들었습니다/);
  await fits(page);
});

test("when it fails, one thing at a time is compared with the simulator", async ({ page }) => {
  await open(page, "hal-pwm-led");
  await real(page);
  await button(page, "안 될 때").tap();
  await button(page, "LED가 안 켜져요").tap();
  const guide = page.getByTestId("real-trouble");
  await expect(guide).toContainText("시뮬레이터에서는 되나요?");
  while (!(await page.getByTestId("real-compare").isVisible())) await button(page, "괜찮아요, 다음").tap();
  await expect(page.getByTestId("real-compare").locator("dd").first()).toHaveText(/.+/);
  await button(page, "여기가 문제였어요").tap();
  await expect(guide).toContainText("찾았군요!");
  await button(page, "아직 안 돼요").tap();
  await button(page, "다른 증상").tap();
  await button(page, "PC에 보드가 안 보여요").tap();
  await expect(guide).toContainText("LD3");
  await button(page, "닫기").tap();
  // It ran before, and runs again.
  await expect(button(page, "⏸ 일시정지")).toBeVisible();
});

test("the grader presses the second switch where the lesson says so", async ({ page }) => {
  test.setTimeout(60_000);
  const { parts, wires } = JSON.parse(readFileSync(new URL("../examples/app-queue-number.simucleo.json", import.meta.url), "utf8"));
  const lesson = {
    id: "two-switches", title: "번호표", level: "입문", order: 1, goal: "두 스위치", start: { project: { parts, wires } }, firmware: { example: "app-queue-number.elf" },
    steps: [{ title: "부르기", text: "번호를 뽑고 부릅니다.", checks: [{ type: "console", pattern: "ticket 1" }, { type: "console", pattern: "number 1, please" }] }],
    grade: { ms: 4000, stimuli: [{ at: 1000, press: "tact-switch", ms: 150, part: "sw1" }, { at: 2000, press: "tact-switch", ms: 150, part: "sw2" }] },
  };
  await page.goto("/");
  await button(page, "내 것").tap();
  await page.getByTestId("file-input").setInputFiles({ name: "two.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(lesson)) });
  await page.locator('[data-lesson="two-switches"]').tap();
  await button(page, "채점").tap();
  await expect(page.locator(".lesson-check[data-status=pass]")).toHaveCount(2, { timeout: 30_000 });
});

test("held sideways with larger words, their size is changed without going through the whole list", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("phone.text", "1.4"));
  await page.setViewportSize({ width: 740, height: 340 });
  await page.goto("/");
  await expect(button(page, "글자 보통")).toBeInViewport();
  await fits(page);
});
