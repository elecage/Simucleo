import { expect, test, type Page } from "@playwright/test";

// The BME280 on SPI, the TM1637 module with keys and the 74HC165, each with
// its bundled example.

const status = (page: Page) => page.getByTestId("run-status");
const consoleOut = (page: Page) => page.getByTestId("console-output");

async function run(page: Page, name: string) {
  test.setTimeout(40000);
  await page.goto("/");
  await expect(status(page)).toContainText("예제를");
  await page.getByLabel("예제 펌웨어").selectOption(`${name}.elf`);
  await expect(status(page)).toContainText(name);
  await page.getByRole("button", { name: "▶ 실행" }).click();
}

/** Hold the mouse on an element until `then` holds, and let go. */
async function hold(page: Page, selector: string, then: () => Promise<unknown>) {
  const b = (await page.locator(selector).first().boundingBox())!;
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await then();
  await page.mouse.up();
}

test("BME280 over SPI: humidity, and a pressure the filter lets through slowly", async ({ page }) => {
  await run(page, "hal-bme280");
  await expect(consoleOut(page)).toContainText("chip id 0x60 (BME280)", { timeout: 8000 });
  await expect(consoleOut(page)).toContainText(/T 24\.50 C {2}H 4[45]\.\d % {2}P 1013\.2\d hPa/, { timeout: 8000 });
  await page.locator("[data-id=bme] .bmp-pcb").click({ force: true });
  await page.getByLabel("humidity").fill("80");
  await expect(consoleOut(page)).toContainText(/H (79\.9|80\.0) %/, { timeout: 8000 });
  await page.locator(".canvas-wrap").screenshot({ path: "test-results/bme280.png" });
  await expect(page.getByTestId("circuit-warning")).toHaveCount(0);
});

test("TM1637 with keys: clicked keys type a number into its display", async ({ page }) => {
  await run(page, "hal-tm1637-keys");
  await expect(consoleOut(page)).toContainText("TM1637 with keys", { timeout: 8000 });
  for (const [key, shown] of [["4", "4"], ["10", "40"], ["2", "402"]])
    await hold(page, `[data-id=disp] [data-key="${key}"]`, () =>
      expect(consoleOut(page)).toContainText(`key ${key}  ${shown}`, { timeout: 8000 }));
  await expect(page.locator("[data-id=disp] [data-digits]")).toHaveAttribute("data-digits", /^00,00,00,66,3f,5b$/i);
  await page.locator(".canvas-wrap").screenshot({ path: "test-results/tm1637-keys.png" });
  await expect(page.getByTestId("circuit-warning")).toHaveCount(0);
});

test("74HC165 on SPI: the buttons and the wired board number", async ({ page }) => {
  await run(page, "hal-shift-input");
  await expect(consoleOut(page)).toContainText("board number 5", { timeout: 8000 });
  await hold(page, "[data-id=sw2] [data-action]", async () => {
    await expect(consoleOut(page)).toContainText("button 2 pressed", { timeout: 8000 });
    await expect(consoleOut(page)).toContainText("D7-D0 01011011  0x5B");
    await expect(page.locator("[data-id=sr] [data-inputs]")).toHaveAttribute("data-inputs", /^5b$/i);
  });
  await expect(consoleOut(page)).toContainText("button 2 released", { timeout: 8000 });
  await page.locator(".canvas-wrap").screenshot({ path: "test-results/hc165.png" });
  await expect(page.getByTestId("circuit-warning")).toHaveCount(0);
});
