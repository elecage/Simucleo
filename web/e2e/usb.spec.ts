// The MCU's own USB, as a device on a PC and as the host of a keyboard, and
// the SD card on SDIO.
import { expect, test, type Page } from "@playwright/test";

const status = (page: Page) => page.getByTestId("run-status");
const consoleOut = (page: Page) => page.getByTestId("console-output");

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(status(page)).toContainText("예제를");
});

async function loadExampleProject(page: Page, name: string) {
  await page.getByLabel("예제 펌웨어").selectOption(`${name}.elf`);
  await expect(status(page)).toContainText(name);
  await page.getByRole("button", { name: "▶ 실행" }).click();
}

const ld2On = (page: Page) => page.locator("[data-led=LD2]").evaluate((e) => Number(getComputedStyle(e).opacity) > 0.5);

test("the PC opens the board's serial port and talks to the firmware", async ({ page }) => {
  await loadExampleProject(page, "hal-usb-cdc");
  await expect(consoleOut(page)).toContainText("port open", { timeout: 10_000 });
  await page.getByRole("button", { name: "USB (PC)" }).click();
  await expect(page.getByTestId("usb-status")).toHaveText("장치 연결됨");
  await expect(page.getByTestId("usb-device")).toContainText("Nucleo-F401RE USB serial (1209:0001) · Simucleo · 시리얼 포트");
  const out = page.getByTestId("usb-output");
  await expect(out).toContainText("Hello from the Nucleo!");
  await expect(page.locator("[data-id=usb] [data-usb-pc]")).toHaveAttribute("data-usb-pc", "ready");

  const input = page.getByLabel("USB 시리얼 입력");
  await input.fill("led on");
  await input.press("Enter");
  await expect(out).toContainText("LD2 is on", { timeout: 5000 });
  await expect.poll(() => ld2On(page), { timeout: 3000 }).toBe(true);
  await page.screenshot({ path: "test-results/usb-pc.png" });

  // Pull the cable out: the PC sees no device.
  await page.locator("[data-id=usb]").click();
  await page.getByLabel("cable").selectOption("off");
  await expect(page.getByTestId("usb-status")).toHaveText("장치 없음", { timeout: 5000 });
  await expect(input).toBeDisabled();
});

test("a USB keyboard types to the firmware", async ({ page }) => {
  await loadExampleProject(page, "hal-usb-host-keyboard");
  await expect(consoleOut(page)).toContainText("keyboard ready", { timeout: 15_000 });
  await page.getByRole("navigation").getByRole("button", { name: "USB 키보드" }).click();
  await expect(page.getByTestId("usb-status")).toHaveText("연결됨");
  const input = page.getByLabel("키보드 입력");
  await input.fill("Hello, STM32!");
  await input.press("Enter");
  await page.screenshot({ path: "test-results/usb-keyboard.png" });
  await page.getByRole("button", { name: "가상 콘솔 (USART2)" }).click();
  await expect(consoleOut(page)).toContainText("Hello, STM32!", { timeout: 10_000 });
});

test("the SD card on SDIO takes a file at a high speed", async ({ page }) => {
  await loadExampleProject(page, "hal-sdio-fatfs");
  await expect(consoleOut(page)).toContainText("compared: 0 wrong words", { timeout: 20_000 });
  await page.locator("[data-id=sd]").click();
  await expect(page.getByRole("button", { name: /이미지/ }).first()).toBeVisible();
  await page.screenshot({ path: "test-results/sdio.png" });
});
