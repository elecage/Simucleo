// The I2S amplifier with its speaker, and the I2S microphone.
import { expect, test, type Page } from "@playwright/test";

const status = (page: Page) => page.getByTestId("run-status");
const consoleOut = (page: Page) => page.getByTestId("console-output");

/** Sound queued by the page: seconds, and the highest sample. */
type Heard = { seconds: number; peak: number };

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const heard = ((window as unknown as { heard: Heard }).heard = { seconds: 0, peak: 0 });
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (this: AudioBufferSourceNode, ...a: []) {
      heard.seconds += this.buffer!.duration;
      for (const v of this.buffer!.getChannelData(0)) heard.peak = Math.max(heard.peak, v);
      return start.apply(this, a);
    };
  });
  await page.goto("/");
  await expect(status(page)).toContainText("예제를");
});

async function loadExampleProject(page: Page, name: string) {
  await page.getByLabel("예제 펌웨어").selectOption(`${name}.elf`);
  await expect(status(page)).toContainText(name);
  await page.getByRole("button", { name: "▶ 실행" }).click();
}

test("a melody goes over I2S to the speaker, and is heard with the sound on", async ({ page }) => {
  await loadExampleProject(page, "hal-i2s-speaker");
  const speaker = page.locator("[data-id=amp] [data-sounding]");
  await expect(speaker).toHaveAttribute("data-sounding", "1", { timeout: 10_000 });
  await expect(consoleOut(page)).toContainText("note 3: 784 Hz (late: 0)", { timeout: 20_000 });
  await expect.poll(async () => Number(await speaker.getAttribute("data-freq")), { timeout: 10_000 }).toBeGreaterThan(500);
  const heard = () => page.evaluate(() => (window as unknown as { heard: Heard }).heard);
  expect((await heard()).seconds).toBe(0);
  await page.locator(".sound-toggle input").check();
  await expect.poll(async () => (await heard()).seconds, { timeout: 15_000 }).toBeGreaterThan(0.5);
  expect((await heard()).peak).toBeGreaterThan(0.05);
  await page.screenshot({ path: "test-results/i2s-speaker.png" });
});

test("the microphone tells how loud the sound is", async ({ page }) => {
  await loadExampleProject(page, "hal-i2s-mic");
  await expect(consoleOut(page)).toContainText("60 dB   440 Hz ######", { timeout: 15_000 });
  await page.locator("[data-id=mic]").click();
  await page.getByRole("slider", { name: "level" }).fill("90");
  await page.getByRole("slider", { name: "freq" }).press("End");
  await expect(consoleOut(page)).toContainText(/90 dB\s+5\d{3} Hz/, { timeout: 10_000 });
  await page.screenshot({ path: "test-results/i2s-mic.png" });
});
