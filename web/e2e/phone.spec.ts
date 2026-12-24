// The phone screen, with real touches (sent through the DevTools protocol).
import { devices, expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

type Pt = { x: number; y: number; id?: number };
const touch = (cdp: CDPSession, type: "touchStart" | "touchMove" | "touchEnd", touchPoints: Pt[]) =>
  cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
const centre = async (l: Locator) => {
  const b = (await l.boundingBox())!;
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const bench = (page: Page) => page.getByTestId("bench");
const status = (page: Page) => page.getByTestId("bench-status");
const enlarged = (page: Page) => page.getByTestId("enlarged");
const circuit = (page: Page) => page.locator(".bench-circuit svg.canvas");
const scale = async (page: Page) => {
  const [, , w] = (await circuit(page).getAttribute("viewBox"))!.split(" ").map(Number);
  return (await circuit(page).boundingBox())!.width / w;
};
async function open(page: Page, name: string) {
  await page.goto(`/#ex=${name}`);
  await expect(status(page)).toContainText("×");
}
/** Every part of the circuit is inside its view. */
async function allVisible(page: Page) {
  const box = (await circuit(page).boundingBox())!;
  for (const part of await page.locator(".bench-circuit [data-id]").all()) {
    const b = (await part.boundingBox())!;
    expect(b.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 1);
    expect(b.y).toBeGreaterThanOrEqual(box.y - 1);
    expect(b.y + b.height).toBeLessThanOrEqual(box.y + box.height + 1);
  }
}

test("a phone gets the list; an example opens running, and the back button returns to the list", async ({ page }) => {
  await page.goto("/");
  const cards = page.locator(".gallery-card");
  await expect(cards.first()).toBeVisible();
  expect(await cards.count()).toBeGreaterThanOrEqual(110);
  // No keyboard over the list until the search is tapped.
  await expect(page.getByRole("searchbox")).not.toBeFocused();
  await page.getByRole("searchbox").fill("도어락");
  await page.locator("[data-example=app-keypad-lock]").tap();
  await expect(bench(page)).toContainText("비밀번호 도어락");
  await expect(status(page)).toContainText("×");
  await expect(page.getByRole("button", { name: "⏸ 일시정지" })).toBeVisible();
  await allVisible(page);
  // Nothing is wider than the screen.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

  await page.reload();
  await expect(bench(page)).toContainText("비밀번호 도어락");
  await page.goBack();
  await expect(bench(page)).toHaveCount(0);
  await page.goForward();
  await expect(bench(page)).toBeVisible();
  await page.getByRole("button", { name: "예제 목록으로" }).tap();
  await expect(bench(page)).toHaveCount(0);
  await expect(cards.first()).toBeVisible();
});

test("the enlarged keypad opens the door lock; its keys fit a finger", async ({ page }) => {
  await open(page, "app-keypad-lock");
  await expect(enlarged(page)).toHaveAttribute("data-part", /.+/);
  const cdp = await page.context().newCDPSession(page);
  for (const key of ["1", "2", "3", "4", "#"]) {
    const k = enlarged(page).locator(`[data-key="${key}"]`);
    expect((await k.boundingBox())!.width).toBeGreaterThan(29);
    const p = await centre(k);
    await touch(cdp, "touchStart", [p]);
    await page.waitForTimeout(150);
    await touch(cdp, "touchEnd", []);
    await page.waitForTimeout(150);
  }
  await page.getByRole("button", { name: "콘솔", exact: true }).tap();
  await expect(page.getByTestId("console-output")).toContainText(/open/i);
});

test("a big button is held as long as the finger, also with another finger down", async ({ page }) => {
  await open(page, "hal-button-exti");
  const b1 = page.getByRole("button", { name: /^B1/ });
  const cdp = await page.context().newCDPSession(page);
  const p = { ...(await centre(b1)), id: 0 };
  const c = { ...(await centre(circuit(page))), id: 1 };
  await touch(cdp, "touchStart", [p]);
  await expect(b1).toHaveClass(/down/);
  // A second finger moves the circuit meanwhile.
  await touch(cdp, "touchStart", [p, c]);
  await touch(cdp, "touchMove", [p, { ...c, x: c.x + 40 }]);
  await expect(b1).toHaveClass(/down/);
  await touch(cdp, "touchEnd", []);
  await expect(b1).not.toHaveClass(/down/);
});

test("a knob turns under the finger; two fingers zoom; a turned phone fits the circuit again", async ({ page }) => {
  await open(page, "app-command-shell");
  const cdp = await page.context().newCDPSession(page);
  await expect(enlarged(page).locator("svg")).toContainText("50%");
  await expect(page.getByTestId("touch-hint")).toContainText("돌리세요");
  await expect(page.getByTestId("touch-hint")).not.toContainText("휠");
  const knob = await centre(enlarged(page).locator("[data-drag]").first());
  await touch(cdp, "touchStart", [{ x: knob.x, y: knob.y - 25 }]);
  for (const a of [20, 40, 60, 80]) {
    const r = (a * Math.PI) / 180;
    await touch(cdp, "touchMove", [{ x: knob.x + 25 * Math.sin(r), y: knob.y - 25 * Math.cos(r) }]);
  }
  await touch(cdp, "touchEnd", []);
  await expect(enlarged(page).locator("svg")).not.toContainText("50%");

  const fitted = await scale(page);
  const m = await centre(circuit(page));
  await touch(cdp, "touchStart", [{ x: m.x - 30, y: m.y, id: 0 }]);
  await touch(cdp, "touchStart", [{ x: m.x - 30, y: m.y, id: 0 }, { x: m.x + 30, y: m.y, id: 1 }]);
  await touch(cdp, "touchMove", [{ x: m.x - 60, y: m.y, id: 0 }, { x: m.x + 60, y: m.y, id: 1 }]);
  await touch(cdp, "touchMove", [{ x: m.x - 90, y: m.y, id: 0 }, { x: m.x + 90, y: m.y, id: 1 }]);
  await touch(cdp, "touchEnd", []);
  await expect.poll(() => scale(page)).toBeGreaterThan(fitted * 2.7);
  expect(await scale(page)).toBeLessThan(fitted * 3.3);
  await page.getByRole("button", { name: "회로 전체 보기" }).tap();
  await expect.poll(() => scale(page)).toBeCloseTo(fitted, 2);

  await page.setViewportSize({ width: 839, height: 412 });
  await expect.poll(() => circuit(page).boundingBox().then((b) => b!.width)).toBeGreaterThan(400);
  await page.waitForTimeout(200);
  await allVisible(page);
  // The panel folds away and comes back.
  await page.getByRole("button", { name: "아래 창 접기" }).tap();
  await expect(enlarged(page)).toHaveCount(0);
  await page.getByRole("button", { name: "조작", exact: true }).tap();
  await expect(enlarged(page)).toBeVisible();
});

test("tapping a part enlarges it; dragging over it only moves the view; nothing gets edited", async ({ page }) => {
  await open(page, "app-command-shell");
  const servo = page.locator(".bench-circuit [data-id]", { has: page.locator(".servo-horn, [class*=servo]") }).first();
  const target = (await servo.count()) ? servo : page.locator(".bench-circuit [data-id]").last();
  const id = (await target.getAttribute("data-id"))!;
  const before = await target.getAttribute("transform");
  const p = await centre(target);
  const cdp = await page.context().newCDPSession(page);
  const shown = await enlarged(page).getAttribute("data-part");
  await touch(cdp, "touchStart", [p]);
  await touch(cdp, "touchMove", [{ x: p.x - 60, y: p.y + 30 }]);
  await touch(cdp, "touchEnd", []);
  expect(await target.getAttribute("transform")).toBe(before);
  await expect(enlarged(page)).toHaveAttribute("data-part", shown!);
  await page.waitForTimeout(100);
  const q = await centre(target);
  expect(q.x).toBeLessThan(p.x - 40);
  await page.touchscreen.tap(q.x, q.y);
  await expect(enlarged(page)).toHaveAttribute("data-part", id);
});

test("the HC-05's chat is a tab; a share link opens after asking; the PC screen is a tap away", async ({ page }) => {
  await open(page, "app-bluetooth-home");
  await page.getByRole("button", { name: "블루투스", exact: true }).tap();
  await expect(page.getByTestId("bt-phone")).toBeVisible();

  await page.goto("/#s1=broken!");
  await expect(page.getByTestId("receive-error")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "닫기" }).tap();

  await page.goto("/");
  await page.getByRole("button", { name: "PC 화면" }).tap();
  await expect(page.locator(".toolbar")).toBeAttached();
  await page.goto("/"); // remembered
  await expect(page.locator(".toolbar")).toBeAttached();
  await page.goto("/?view=phone");
  await expect(page.locator(".gallery-card").first()).toBeVisible();
});
