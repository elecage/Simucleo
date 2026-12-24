// The example window, the guide of an example, undo, the part search and
// the darkened room.
import { expect, test, type Page } from "@playwright/test";

const gallery = (page: Page) => page.getByRole("dialog", { name: "예제", exact: true });
const status = (page: Page) => page.locator(".status");
const parts = (page: Page) => page.locator(".canvas [data-id]");

async function pick(page: Page, name: string) {
  await page.getByRole("button", { name: "📂 예제" }).click();
  await gallery(page).locator(`[data-example=${name}]`).click();
  await expect(gallery(page)).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await expect(status(page)).toContainText("예제를");
});

test("the example window searches, filters and opens a circuit with its guide", async ({ page }) => {
  await page.getByRole("button", { name: "📂 예제" }).click();
  const cards = gallery(page).locator(".gallery-card");
  expect(await cards.count()).toBeGreaterThanOrEqual(110);
  const search = gallery(page).getByRole("searchbox");
  await expect(search).toBeFocused();
  await search.fill("로봇");
  await expect(gallery(page).locator("[data-example=app-line-pid]")).toBeVisible();
  await expect(gallery(page).locator("[data-example=hal-blinky]")).toHaveCount(0);
  await search.fill("없는낱말");
  await expect(gallery(page)).toContainText("맞는 예제가 없습니다");
  await page.keyboard.press("Escape");
  await expect(gallery(page)).toHaveCount(0);

  await pick(page, "app-motion-light");
  await expect(status(page)).toContainText("app-motion-light");
  await expect(page.getByTestId("example-guide")).toContainText("해 보기");
  await expect(page.locator(".example-guide li")).toHaveCount(2);
  expect(await parts(page).count()).toBeGreaterThan(2);

  // Nothing was changed, so another example opens without a question.
  page.on("dialog", () => {
    throw new Error("asked before replacing an untouched example");
  });
  await pick(page, "app-robot-square");
  await expect(status(page)).toContainText("app-robot-square");
  // An example of the board alone takes the last example's circuit away.
  await pick(page, "hal-blinky");
  await expect(status(page)).toContainText("hal-blinky");
  await expect(parts(page)).toHaveCount(2); // the board and the breadboard
});

test("an edited circuit is replaced only after a question", async ({ page }) => {
  await pick(page, "app-motion-light");
  await expect(status(page)).toContainText("app-motion-light");
  await page.locator(".library").getByRole("button", { name: "LED 5mm", exact: true }).click();
  const n = await parts(page).count();
  let asked = 0;
  page.on("dialog", (d) => (asked++, d.dismiss()));
  await pick(page, "app-robot-square");
  await expect.poll(() => asked).toBe(1);
  await expect(parts(page)).toHaveCount(n);
  await expect(status(page)).toContainText("app-motion-light");
});

test("undo and redo take back edits of the circuit", async ({ page }) => {
  const undo = page.getByRole("button", { name: "되돌리기", exact: true });
  await expect(undo).toBeDisabled();
  const n = await parts(page).count();
  await page.locator(".library").getByRole("button", { name: "LED 5mm", exact: true }).click();
  await page.locator(".library").getByRole("button", { name: "저항", exact: true }).click();
  await expect(parts(page)).toHaveCount(n + 2);
  await undo.click();
  await expect(parts(page)).toHaveCount(n + 1);
  await page.locator(".canvas").focus().catch(() => {});
  await page.keyboard.press("Control+z");
  await expect(parts(page)).toHaveCount(n);
  await expect(undo).toBeDisabled();
  await page.keyboard.press("Control+Shift+z");
  await expect(parts(page)).toHaveCount(n + 1);
});

test("Backspace in the code editor does not delete the selected part", async ({ page }) => {
  await pick(page, "app-motion-light");
  await expect(status(page)).toContainText("app-motion-light");
  await page.locator(".canvas [data-id]").last().click({ position: { x: 5, y: 5 }, force: true });
  const n = await parts(page).count();
  await page.getByRole("button", { name: "코드", exact: true }).click();
  const editor = page.locator(".cm-content");
  await editor.click();
  await page.keyboard.type("//");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Backspace");
  await expect(parts(page)).toHaveCount(n);
});

test("the part list can be searched", async ({ page }) => {
  const lib = page.locator(".library");
  await lib.getByRole("searchbox", { name: "부품 찾기" }).fill("서보");
  await expect(lib.getByRole("button", { name: "저항", exact: true })).toHaveCount(0);
  await expect(lib.getByRole("button", { name: /서보/ }).first()).toBeVisible();
});

test("the room goes dark and only the lights shine", async ({ page }) => {
  await pick(page, "app-motion-light");
  await page.getByRole("button", { name: /불 끄기/ }).click();
  await expect(page.locator(".canvas .dark-room")).toHaveCount(1);
  await expect(page.locator(".canvas .lights.dark")).toHaveCount(1);
  await page.getByRole("button", { name: /불 켜기/ }).click();
  await expect(page.locator(".canvas .dark-room")).toHaveCount(0);
});

test("looking at an example's code is not an edit; an edited example is replaced after asking", async ({ page }) => {
  const asked: string[] = [];
  page.on("dialog", (d) => (asked.push(d.message()), d.accept()));
  await pick(page, "app-motion-light");
  await page.getByRole("button", { name: "코드", exact: true }).click();
  await expect(page.locator(".cm-content")).toContainText("kit.h");
  await pick(page, "hal-uart-printf");
  await expect(status(page)).toContainText("hal-uart-printf");
  await expect(parts(page)).toHaveCount(2);
  await expect(page.locator(".cm-content")).not.toContainText("kit.h");
  expect(asked).toEqual([]);

  await pick(page, "app-motion-light");
  await expect(page.locator(".cm-content")).toContainText("kit.h");
  await page.locator(".cm-content").click();
  await page.keyboard.type("//");
  await page.waitForTimeout(600);
  await pick(page, "hal-uart-printf");
  await expect(parts(page)).toHaveCount(2);
  expect(asked).toHaveLength(1);
});

test("the last example's program never runs on, or warns about, the next circuit", async ({ page }) => {
  for (const name of ["app-incubator", "app-line-follower", "app-sunrise-alarm"]) {
    await pick(page, name);
    await expect(status(page)).toContainText(name);
    await page.getByRole("button", { name: "▶ 실행" }).click();
    await expect(status(page)).toContainText("실제");
    await page.waitForTimeout(500);
    await expect(page.locator(".warnings > *")).toHaveCount(0);
  }
});

test("a small screen keeps the bar low, with the rarer buttons in a menu", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await pick(page, "app-keypad-lock");
  await expect(status(page)).toContainText("app-keypad-lock");
  expect((await page.locator(".toolbar").boundingBox())!.height).toBeLessThan(115);
  await expect(page.getByRole("button", { name: "PNG" })).toHaveCount(0);
  await page.locator(".more-menu summary").click();
  await expect(page.getByRole("button", { name: "PNG" })).toBeVisible();
});
