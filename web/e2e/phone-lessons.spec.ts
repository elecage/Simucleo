// Lessons, wires, code and part values on the phone screen.
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const bench = (page: Page) => page.getByTestId("bench");
const status = (page: Page) => page.getByTestId("bench-status");
const tab = (page: Page, name: string | RegExp) => page.locator(".tab-row").getByRole("button", { name, exact: typeof name === "string" }).tap();
const result = (page: Page) => page.getByTestId("wires-result");
/** Plug the open wire into a pin of the board. */
const pin = (page: Page, name: string) =>
  page.getByTestId("wires").locator("li.open .pin-group button").filter({ hasText: new RegExp(`^${name}(P[A-H]\\d+)?$`) }).tap();
const wire = (page: Page, name: string) => page.getByTestId("wires").locator(".wire-row", { hasText: name });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test("a lesson: its wires are plugged in, a wrong pin is explained, and it is graded and kept", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "실습", exact: true }).tap();
  // What needs the oscilloscope or the debugger is listed, not opened.
  await expect(page.locator("[data-lesson=debugger]")).toBeDisabled();
  await page.locator("[data-lesson=led-on]").tap();
  await expect(bench(page)).toContainText("LED 켜기");
  await expect(status(page)).toContainText("×");
  await fits(page);

  await page.getByTestId("lesson-phone").getByRole("button").tap();
  await expect(result(page)).toHaveText("남은 선 2개");
  await pin(page, "GND");
  await pin(page, "D8");
  await expect(result(page)).toContainText("맞지 않습니다");
  await expect(result(page).locator(".check-hint").first()).toBeVisible();
  await wire(page, "LED 5mm · A").tap();
  await pin(page, "D7");
  await expect(result(page)).toContainText("배선이 맞습니다");
  await fits(page);

  await page.getByRole("button", { name: "실습으로" }).tap();
  const panel = page.getByRole("complementary", { name: "실습" });
  await panel.getByRole("button", { name: "채점", exact: true }).tap();
  // Grading goes on behind another tab.
  await tab(page, "콘솔");
  await tab(page, "실습");
  await expect(page.getByTestId("lesson-complete")).toBeVisible({ timeout: 20_000 });

  await expect(page.getByTestId("grade-result")).toBeInViewport();
  await expect(page.getByTestId("grade-result")).toContainText("실습 완료");

  await page.reload();
  await expect(page.getByTestId("lesson-complete")).toBeVisible();
  await tab(page, "선 꽂기");
  await expect(wire(page, "LED 5mm · A")).toContainText("D7");

  // Over again: the wires are out, the first completion stays.
  await tab(page, "실습");
  await panel.getByRole("button", { name: "처음부터 다시 하기" }).tap();
  await page.getByRole("button", { name: "지우고 처음부터" }).tap();
  await expect(page.getByTestId("lesson-phone")).toContainText("2개 남음");
  await expect(page.getByTestId("lesson-complete")).toHaveCount(0);
  await page.getByRole("button", { name: "예제 목록으로" }).tap();
  await expect(page.locator("[data-lesson=led-on]")).toContainText("✅");
});

test("the results go to the teacher as a link, marked as done on a phone", async ({ page }) => {
  await page.goto("/#lesson=uart-command");
  const panel = page.getByRole("complementary", { name: "실습" });
  await panel.getByRole("button", { name: "채점", exact: true }).tap();
  await expect(page.getByTestId("lesson-complete")).toBeVisible({ timeout: 30_000 });
  await panel.getByLabel("학생 이름").fill("10101 가나다");
  await panel.getByRole("button", { name: "📤 선생님께 보내기" }).tap();
  const dialog = page.getByRole("dialog", { name: "선생님께 보내기" });
  await expect(dialog).toContainText("10101 가나다");
  await expect(dialog.getByTestId("share-link")).toHaveValue(/#/);
  await fits(page);
  // Opened on a phone, the link brings the lesson too.
  const url = await dialog.getByTestId("share-link").inputValue();
  await page.goto("about:blank");
  await page.goto(url);
  const receive = page.getByRole("dialog").last();
  await expect(receive).not.toContainText("이 브라우저에 없는 실습");
  await receive.getByRole("button", { name: "열기" }).first().tap();
  await expect(panel).toBeVisible();
  // It has been done here: what happens to the received circuit is not this student's result.
  await expect(page.getByTestId("guest")).toBeVisible();
  await expect(page.getByTestId("lesson-complete")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "처음부터 다시 하기" })).toHaveCount(0);
  await panel.getByRole("button", { name: "채점", exact: true }).tap();
  await expect(page.getByTestId("lesson-complete")).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "내 실습 열기" }).tap();
  await expect(page.getByTestId("guest")).toHaveCount(0);
  await expect(page).toHaveURL(/#lesson=uart-command$/);
  await expect(page.getByTestId("lesson-complete")).toBeVisible();
  const attempts = await page.evaluate(
    () =>
      new Promise((done) => {
        const open = indexedDB.open("simucleo");
        open.onsuccess = () => {
          const store = open.result.objectStoreNames[0];
          const get = open.result.transaction(store).objectStore(store).get("lessons:progress");
          get.onsuccess = () => done(get.result["uart-command"].attempts);
        };
      }),
  );
  expect(attempts).toBe(1);
});

test("a number in the code is changed without the keyboard, built, graded, and still there after a reload", async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto("/#lesson=blink-2hz");
  await expect(status(page)).toContainText("코드 탭에서 빌드");
  await tab(page, "코드");
  const editor = page.getByTestId("code-editor");
  await expect(editor).toContainText("HAL_Init");
  // A tap in the code, not on a number: nothing to type into.
  await editor.getByText("HAL_Init").tap();
  expect(await page.evaluate(() => document.activeElement?.isContentEditable)).toBe(false);
  await page.getByRole("group", { name: "바꿔 볼 숫자" }).getByRole("button", { name: "HAL_Delay 500" }).tap();
  await editor.locator(".cm-tap-number", { hasText: "500" }).tap();
  const bar = page.getByTestId("number-bar");
  await bar.getByRole("button", { name: "늘리기" }).tap();
  await expect(bar.getByLabel("새 값")).toHaveValue("550");
  await bar.getByLabel("새 값").fill("250");
  await expect(editor).toContainText("HAL_Delay(250)");
  await fits(page);

  await page.getByRole("button", { name: "▶ 빌드" }).tap();
  // The download is agreed to first.
  await expect(page.getByRole("alertdialog")).toContainText("20 MB");
  await page.getByRole("button", { name: "받고 빌드" }).tap();
  await expect(page.getByTestId("build-status")).toContainText("빌드 성공", { timeout: 180_000 });
  await expect(status(page)).toContainText("×");
  await tab(page, "실습");
  await page.getByRole("complementary", { name: "실습" }).getByRole("button", { name: "채점", exact: true }).tap();
  await expect(page.getByTestId("lesson-complete")).toBeVisible({ timeout: 20_000 });

  await page.waitForTimeout(800);
  // The build kept on the phone is there before the simulator is.
  await page.route(/simucleo_wasm.*\.wasm/, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.reload();
  // Runs the student's build at once, without the compiler.
  await expect(status(page)).toContainText("×");
  await tab(page, "코드");
  await expect(editor).toContainText("HAL_Delay(250)");
});

test("the first build started while typing shows its errors; the number field stays above the keyboard", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto("/#lesson=blink-2hz");
  await tab(page, "코드");
  await expect(page.getByTestId("code-editor")).toContainText("HAL_Init");
  await page.getByRole("button", { name: "⌨ 편집" }).tap();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("int extra");
  await page.getByRole("button", { name: "▶ 빌드" }).tap();
  await page.getByRole("button", { name: "받고 빌드" }).tap();
  await expect(page.getByTestId("build-status")).toContainText("빌드하지 못했습니다", { timeout: 180_000 });
  await expect(page.getByTestId("problems").getByRole("button").first()).toBeInViewport();

  await page.getByRole("button", { name: "HAL_Delay 500" }).tap();
  await page.getByLabel("새 값").tap();
  await page.setViewportSize({ width: 375, height: 377 });
  await expect(page.getByLabel("새 값")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 667, height: 212 });
  await expect(page.getByLabel("새 값")).toBeInViewport({ ratio: 1 });
  await page.getByLabel("새 값").press("Enter");
  await expect(page.getByRole("button", { name: "▶ 빌드" })).toBeVisible();
});

test("typing: the keyboard only after 편집, a row of symbols, and errors by line", async ({ page }) => {
  await page.goto("/#ex=app-morse");
  await expect(status(page)).toContainText("×");
  await tab(page, "코드");
  const editor = page.getByTestId("code-editor");
  await expect(editor).toContainText("#include");
  await page.getByRole("button", { name: "⌨ 편집" }).tap();
  await expect(editor.locator(".cm-content")).toBeFocused();
  await expect(page.locator(".bench-circuit")).toBeHidden();
  await page.keyboard.press("Control+End");
  await page.keyboard.type("int extra");
  await page.getByRole("group", { name: "기호 넣기" }).getByRole("button", { name: ";", exact: true }).tap();
  await expect(editor.locator(".cm-content")).toBeFocused();
  await expect(editor).toContainText("int extra;");
  await page.getByRole("button", { name: "✓ 편집 끝" }).tap();
  await expect(page.locator(".bench-circuit")).toBeVisible();
  await expect(editor.locator(".cm-content")).not.toBeFocused();

  // Kept, and thrown away when asked to.
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId("restored")).toBeVisible();
  await tab(page, "코드");
  await expect(editor).toContainText("#include");
  await page.getByTestId("restored").getByRole("button", { name: "처음부터" }).tap();
  await page.getByRole("button", { name: "지우고 처음부터" }).tap();
  await expect(page.getByTestId("restored")).toHaveCount(0);
  await expect(status(page)).toContainText("×");
  await page.reload();
  await expect(status(page)).toContainText("×");
  await expect(page.getByTestId("restored")).toHaveCount(0);
});

test("a tapped resistor offers its value", async ({ page }) => {
  await page.goto("/#ex=lesson-led-on");
  await expect(status(page)).toContainText("×");
  await page.locator('.bench-circuit [data-id="r1"]').tap();
  await expect(page.getByTestId("enlarged")).toHaveAttribute("data-part", "r1");
  await page.getByLabel("ohms").fill("1k");
  await expect(page.getByTestId("ohms-parsed")).toContainText("1 kΩ");
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId("restored")).toBeVisible();
  await page.locator('.bench-circuit [data-id="r1"]').tap();
  await expect(page.getByLabel("ohms")).toHaveValue("1k");
});

test("원래대로 brings deleted code back, also while typing and where the browser shows no dialogs", async ({ page }) => {
  // As in a browser inside another app: the answer is "no", and nothing is shown.
  await page.addInitScript(() => (window.confirm = () => false));
  await page.goto("/#ex=hal-blinky");
  await tab(page, "코드");
  const editor = page.getByTestId("code-editor");
  await expect(editor).toContainText("HAL_Init");
  const reset = page.getByRole("button", { name: "원래대로" });
  const empty = async () => {
    await page.getByRole("button", { name: "⌨ 편집" }).tap();
    await page.keyboard.press("Control+A");
    await page.keyboard.press("Backspace");
    await expect(editor).not.toContainText("HAL_Init");
  };
  await empty();
  await reset.tap();
  await page.getByRole("button", { name: "취소", exact: true }).tap();
  await expect(editor).not.toContainText("HAL_Init");
  await reset.tap();
  await page.getByRole("button", { name: "원래 코드로" }).tap();
  await expect(editor).toContainText("HAL_Init");
  await expect(page.getByTestId("build-status")).toContainText("되돌렸습니다");

  await empty();
  await page.getByRole("button", { name: "✓ 편집 끝" }).tap();
  await page.waitForTimeout(800);
  await page.reload();
  await tab(page, "코드");
  await reset.tap();
  await page.getByRole("button", { name: "원래 코드로" }).tap();
  await expect(editor).toContainText("HAL_Init");
});
