import { expect, test, type Page } from "@playwright/test";

// Resizable panels: drag the edges of the parts list, the inspector, the
// bottom tabs and the lesson panel; the sizes survive a reload, a
// double-click goes back to the default, and the canvas follows.

const box = async (page: Page, sel: string) => (await page.locator(sel).boundingBox())!;

async function dragBy(page: Page, testId: string, dx: number, dy: number) {
  const b = (await page.getByTestId(testId).boundingBox())!;
  const [x, y] = [b.x + b.width / 2, b.y + b.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 4 });
  await page.mouse.move(x + dx, y + dy, { steps: 4 });
  await page.mouse.up();
}

test("panels resize by dragging, persist and reset", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".app")).toHaveAttribute("data-restored", "yes");

  // The default layout is unchanged.
  expect(Math.round((await box(page, ".app > .library")).width)).toBe(180);
  expect(Math.round((await box(page, ".app > .inspector")).width)).toBe(260);
  expect(Math.round((await box(page, ".app > .bottom")).height)).toBe(230);
  const canvas0 = await box(page, ".app > main");

  await dragBy(page, "splitter-lib", 80, 0);
  await dragBy(page, "splitter-insp", -60, 0);
  await dragBy(page, "splitter-bottom", 0, -120);
  expect(Math.round((await box(page, ".app > .library")).width)).toBe(260);
  expect(Math.round((await box(page, ".app > .inspector")).width)).toBe(320);
  expect(Math.round((await box(page, ".app > .bottom")).height)).toBe(350);
  const canvas1 = await box(page, ".app > main");
  expect(Math.round(canvas1.width)).toBe(Math.round(canvas0.width) - 140);
  expect(Math.round(canvas1.height)).toBe(Math.round(canvas0.height) - 120);
  // The canvas draws to its new size (the viewBox follows, nothing stretched).
  const vb = await page.locator("main svg.canvas").evaluate((e) => {
    const v = (e as SVGSVGElement).viewBox.baseVal;
    return v.width / v.height;
  });
  expect(vb).toBeCloseTo(canvas1.width / canvas1.height, 1);

  // The canvas keeps room: the bottom tabs cannot take the whole window.
  await dragBy(page, "splitter-bottom", 0, -2000);
  expect((await box(page, ".app > main")).height).toBeGreaterThanOrEqual(150);

  // Kept after a reload.
  await page.reload();
  await expect(page.locator(".app")).toHaveAttribute("data-restored", "yes");
  expect(Math.round((await box(page, ".app > .library")).width)).toBe(260);
  expect(Math.round((await box(page, ".app > .inspector")).width)).toBe(320);

  // Double-click: the default size again. Keyboard: arrows step.
  await page.getByTestId("splitter-lib").dblclick();
  expect(Math.round((await box(page, ".app > .library")).width)).toBe(180);
  await page.getByTestId("splitter-insp").focus();
  await page.keyboard.press("ArrowLeft");
  expect(Math.round((await box(page, ".app > .inspector")).width)).toBe(330);
  await page.keyboard.press("Enter");
  expect(Math.round((await box(page, ".app > .inspector")).width)).toBe(260);

  // The lesson panel has its own handle.
  await page.getByRole("button", { name: "📝 실습" }).click();
  const lesson = page.getByRole("complementary", { name: "실습" });
  await expect(lesson).toBeVisible();
  expect(Math.round((await lesson.boundingBox())!.width)).toBe(340);
  await dragBy(page, "splitter-lesson", -100, 0);
  expect(Math.round((await lesson.boundingBox())!.width)).toBe(440);
});
