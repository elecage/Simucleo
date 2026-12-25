// The phone screen when a student is on their own: goals to reach, help with
// errors and pins, earlier states, and the same circuit in two tabs.
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const status = (page: Page) => page.getByTestId("bench-status");
const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const code = (page: Page) => page.getByTestId("code-editor");
const built = (page: Page) => page.getByTestId("build-status");
const line = (page: Page, text: string) => code(page).locator(".cm-line", { hasText: text });

async function start(page: Page, idea: string) {
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, idea).tap();
  await button(page, "만들기").tap();
  await expect(page.locator(".bench-title")).toHaveText(idea);
}
async function build(page: Page, says = "빌드 성공") {
  await button(page, "▶ 빌드").tap();
  const get = button(page, "받고 빌드");
  if (await get.isVisible()) await get.tap();
  await expect(built(page)).toContainText(says, { timeout: 60_000 });
}
/** The line with `from` in it, as typed anew. */
async function change(page: Page, from: string, to: string) {
  await line(page, from).first().tap({ position: { x: 120, y: 8 } });
  const field = page.getByLabel(/번째 줄 고치기/);
  await field.fill(to);
  await field.press("Enter");
}

test("a goal: tried, not reached, the code changed, reached, and kept", async ({ page }) => {
  test.setTimeout(150_000);
  await start(page, "버튼 전등");
  await tab(page, "도전");
  const goals = page.getByTestId("goals");
  await fits(page);
  // Nothing to check before a build.
  await expect(goals).toContainText("빌드한 뒤에 확인");
  await button(page, "코드 고치러 가기").tap();
  await build(page);
  await tab(page, "도전");
  const invert = goals.locator("[data-goal=invert]");
  if ((await invert.getByRole("button").first().getAttribute("aria-expanded")) !== "true") await invert.getByRole("button").first().tap();
  await invert.getByRole("button", { name: /확인하기/ }).tap();
  await expect(invert.locator(".goal-say.no")).toContainText("꺼져 있었습니다", { timeout: 30_000 });
  await expect(invert).toHaveAttribute("data-done", "false");
  await button(page, "코드 고치러 가기").tap();
  await change(page, "bool on =", "  bool on = !button_down(&button);");
  await build(page);
  await tab(page, "도전");
  await invert.getByRole("button", { name: /확인하기/ }).tap();
  await expect(invert.locator(".goal-say.ok")).toBeVisible({ timeout: 30_000 });
  await expect(invert).toHaveAttribute("data-done", "true");
  await fits(page);
  await page.waitForTimeout(700);
  await page.reload();
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await tab(page, "도전");
  await expect(goals.locator("[data-goal=invert]")).toHaveAttribute("data-done", "true");
});

test("a build error is said in plain words, and put right by a tap", async ({ page }) => {
  test.setTimeout(120_000);
  await start(page, "버튼 전등");
  await tab(page, "코드");
  await change(page, "pin_write(D7, on);", "    pin_writ(D7, on);");
  await build(page, "오류");
  const problems = page.getByTestId("problems");
  await expect(problems).toContainText("pin_write");
  await fits(page);
  await problems.locator("button.fix").first().tap();
  await expect(code(page)).toContainText("pin_write(D7, on);");
  await expect(built(page)).toContainText("고쳤습니다");
  await build(page);
});

test("a wire moved to another pin: the code is told of it, and follows by a tap", async ({ page }) => {
  await start(page, "버튼 전등");
  await tab(page, "코드");
  await expect(code(page)).toContainText("pin_out(D7)");
  await expect(page.getByTestId("pin-check")).toHaveCount(0);
  await change(page, "pin_out(D7);", "  pin_out(D9);");
  await change(page, "pin_write(D7, on);", "    pin_write(D9, on);");
  const check = page.getByTestId("pin-check");
  await expect(check).toContainText("D7에 이어져 있는데 코드는 D9");
  await tab(page, "배선");
  await expect(page.getByTestId("pins-apart")).toContainText("D7");
  await button(page, "코드에서 고치기").tap();
  await check.getByRole("button", { name: "코드를 D7로 바꾸기" }).tap();
  await expect(check).toHaveCount(0);
  await expect(code(page)).toContainText("pin_write(D7, on);");
  await fits(page);
});

test("back to the circuit and code of an earlier build, and forward again", async ({ page }) => {
  test.setTimeout(150_000);
  await start(page, "버튼 전등");
  await tab(page, "코드");
  await build(page);
  await page.waitForTimeout(700);
  await change(page, "pin_write(D7, on);", "    pin_write(D7, !on);");
  await build(page);
  await page.waitForTimeout(700);
  const history = async () => {
    await button(page, "회로 메뉴").tap();
    await button(page, "🕘 이전 상태로 돌아가기").tap();
  };
  await history();
  const box = page.getByRole("dialog", { name: "이전 상태로 돌아가기" });
  await expect(box.locator("li")).toHaveCount(2);
  await expect(box.locator("li").first()).toContainText("지금과 같음");
  await expect(box.locator("li").nth(1)).toContainText("코드 1줄 다름");
  await fits(page);
  await box.locator("li button").nth(1).tap();
  await button(page, "돌아가기").tap();
  await expect(box).toHaveCount(0);
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await tab(page, "코드");
  await expect(code(page)).toContainText("pin_write(D7, on);");
  await history();
  await expect(box.locator("li").filter({ hasText: "코드 1줄 다름" })).not.toHaveCount(0);
  await box.locator("li").filter({ hasText: "코드 1줄 다름" }).first().getByRole("button").tap();
  await button(page, "돌아가기").tap();
  await tab(page, "코드");
  await expect(code(page)).toContainText("pin_write(D7, !on);");
});

test("the same circuit in two tabs: neither writes over the other unasked", async ({ page, context }) => {
  await start(page, "버튼 전등");
  await page.waitForTimeout(700);
  const other = await context.newPage();
  await other.goto(page.url());
  await expect(other.locator(".bench-title")).toHaveText("버튼 전등");
  await tab(other, "코드");
  await change(other, "pin_write(D7, on);", "    pin_write(D7, 1);");
  await other.waitForTimeout(700);
  await page.bringToFront();
  await tab(page, "코드");
  await change(page, "pin_write(D7, on);", "    pin_write(D7, 0);");
  const behind = page.getByTestId("behind");
  await expect(behind).toBeVisible();
  await fits(page);
  await behind.getByRole("button", { name: "그 내용 열기" }).tap();
  await tab(page, "코드");
  await expect(code(page)).toContainText("pin_write(D7, 1);");
  // And the other way round: this one wins, what it replaces is among the earlier states.
  await change(page, "pin_write(D7, 1);", "    pin_write(D7, 0);");
  await page.waitForTimeout(700);
  await change(other, "pin_write(D7, 1);", "    pin_write(D7, on);");
  await other.getByTestId("behind").getByRole("button", { name: "이 화면 것으로" }).tap();
  await expect(other.getByTestId("behind")).toHaveCount(0);
  await other.waitForTimeout(700);
  await other.reload();
  await tab(other, "코드");
  await expect(code(other)).toContainText("pin_write(D7, on);");
});

test("an example of several files is changed and built; a bit of a register is found by its name", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/#ex=hal-rfid-rc522");
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await tab(page, "코드");
  await expect(code(page)).toContainText("RC522 (MFRC522) RFID reader on SPI1");
  const files = page.getByRole("group", { name: "코드 파일" });
  await files.getByRole("button", { name: "mfrc522.c", exact: true }).tap();
  await expect(code(page)).not.toContainText("RC522 (MFRC522) RFID reader on SPI1");
  await fits(page);
  await build(page);
  await expect(status(page)).toContainText("×");
  await tab(page, "보드 속");
  await page.locator(".inside > .chips").getByRole("button", { name: "SFR", exact: true }).tap();
  await page.getByPlaceholder(/USART2/).fill("GPIOA ODR5");
  await expect(page.getByTestId("sfr-view").getByText("[5] ODR5")).toBeVisible();
  await expect(page.getByTestId("sfr-view").getByText(/ODR(6|15)/)).toHaveCount(0);
});
