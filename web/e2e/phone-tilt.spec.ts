// The phone screen: the motion sensor follows the phone in the hand.
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const hold = (page: Page, beta: number, gamma: number) =>
  page.evaluate(([beta, gamma]) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta, gamma })), [beta, gamma]);
const board = (page: Page) => page.getByTestId("enlarged").locator("[data-roll]");

test("the digital level follows the phone, from the way it is held; dragging goes on without the sensor", async ({ page, context }) => {
  await page.goto("/");
  await page.locator("[data-example=app-digital-level]").tap();
  await expect(page.getByTestId("tilt")).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  // Not allowed: said.
  await button(page, "📱 폰을 기울여 움직이기").tap();
  await expect(page.getByTestId("tilt").getByRole("status")).toContainText("허용해야 합니다");
  await context.grantPermissions(["accelerometer", "gyroscope"]);
  // No sensor: said, and the button is back.
  await button(page, "📱 폰을 기울여 움직이기").tap();
  await expect(page.getByTestId("tilt").getByRole("status")).toContainText("기울기를 읽지 못했습니다");
  await expect(button(page, "📱 폰을 기울여 움직이기")).toBeVisible();
  // Tilted.
  await button(page, "📱 폰을 기울여 움직이기").tap();
  await expect(button(page, "■ 폰 기울이기 멈추기")).toBeVisible();
  await hold(page, 30, 20);
  await expect(board(page)).toHaveAttribute("data-pitch", "30");
  await expect(board(page)).toHaveAttribute("data-roll", /^(19|20|21|22|23|24)$/);
  await button(page, "지금 자세를 수평으로").tap();
  await page.waitForTimeout(80);
  await hold(page, 30, 20);
  await expect(board(page)).toHaveAttribute("data-roll", "0");
  await expect(board(page)).toHaveAttribute("data-pitch", "0");

  // On while the display is looked at.
  await page.getByRole("button", { name: /^OLED 128/ }).tap();
  await page.waitForTimeout(80);
  await hold(page, 40, 20);
  await expect(button(page, "■ 폰 기울이기 멈추기")).toBeVisible();
  // Not over the schematic's own buttons.
  await button(page, "회로도").tap();
  const [stop, bar] = [(await button(page, "■ 폰 기울이기 멈추기").boundingBox())!, (await page.locator(".schematic-bar").boundingBox())!];
  expect(stop.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  await button(page, "브레드보드").tap();
  await page.getByRole("button", { name: /^가속도·자이로/ }).tap();
  await expect(board(page)).toHaveAttribute("data-pitch", "10");
  // Stopped: it stays as it was.
  await page.waitForTimeout(80);
  await hold(page, 45, 20);
  await expect(board(page)).toHaveAttribute("data-pitch", "15");
  await button(page, "■ 폰 기울이기 멈추기").tap();
  await hold(page, 0, 0);
  await page.waitForTimeout(100);
  await expect(board(page)).toHaveAttribute("data-pitch", "15");
});
