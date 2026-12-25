// The phone screen in class: a teacher sets a task, a student does it and
// sends it back, the teacher gathers the results. And files for elsewhere.
import { devices, expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const status = (page: Page) => page.getByTestId("bench-status");
const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

async function start(page: Page, idea: string) {
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, idea).tap();
  await button(page, "만들기").tap();
  await expect(page.locator(".bench-title")).toHaveText(idea);
}
async function build(page: Page) {
  await button(page, "▶ 빌드").tap();
  const get = button(page, "받고 빌드");
  if (await get.isVisible()) await get.tap();
  await expect(page.getByTestId("build-status")).toContainText("빌드 성공", { timeout: 60_000 });
}
const menu = async (page: Page, item: string) => {
  await button(page, "회로 메뉴").tap();
  await button(page, item).tap();
};
const link = async (page: Page) => {
  const box = page.getByTestId("share-link");
  await expect(box).toHaveValue(/#s1=/);
  return "/" + (await box.inputValue()).replace(/^https?:\/\/[^/]+\//, "");
};

test("a task: set, done, sent back, gathered", async ({ page, browser }) => {
  test.setTimeout(180_000);
  // ---- the teacher
  await start(page, "버튼 전등");
  await menu(page, "📝 과제로 내기 (선생님)");
  const maker = page.getByRole("dialog", { name: "과제로 내기" });
  await expect(button(page, "링크·QR 만들기")).toBeDisabled();
  await maker.getByLabel("과제 이름").fill("거꾸로 전등");
  await maker.getByLabel("학생에게 할 말").fill("금요일까지\n보내세요");
  await maker.locator("[data-goal=invert] input").check();
  await fits(page);
  await button(page, "링크·QR 만들기").tap();
  await expect(page.getByTestId("share-qr")).toBeVisible();
  const url = await link(page);
  expect(url).not.toContain("view=");
  await button(page, "공유 닫기").tap();
  // Closed, and there again as it was.
  await expect(maker.getByLabel("과제 이름")).toHaveValue("거꾸로 전등");
  await maker.getByRole("button", { name: "닫기" }).tap();

  // ---- the student
  const theirs = await browser.newContext({ ...pixel, locale: "ko-KR", baseURL: test.info().project.use.baseURL });
  const student = await theirs.newPage();
  await student.goto(url);
  await expect(student.getByTestId("receive-task")).toContainText("거꾸로 전등");
  await button(student, "과제 시작").tap();
  const goals = student.getByTestId("goals");
  await expect(goals).toContainText("금요일까지");
  await expect(student.getByTestId("task-score")).toHaveText("0/1");
  await expect(goals.locator(".goal")).toHaveCount(1);
  await fits(student);
  await button(student, "코드 고치러 가기").tap();
  await button(student, /시작 코드/).first().tap();
  await student.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  const field = student.getByLabel(/번째 줄 고치기/);
  await field.fill("    bool on = !button_down(&button);");
  await field.press("Enter");
  await build(student);
  await tab(student, "과제");
  await goals.getByRole("button", { name: /확인하기/ }).tap();
  await expect(goals.locator(".goal-say.ok")).toBeVisible({ timeout: 30_000 });
  await expect(student.getByTestId("task-score")).toHaveText("1/1");
  // It is kept with the task; the link opened again goes on with it.
  await student.waitForTimeout(700);
  await student.goto("/");
  await student.goto(url);
  await button(student, "이어서 하기").tap();
  await expect(status(student)).toContainText("×", { timeout: 15_000 });
  await expect(student.getByTestId("task-score")).toHaveText("1/1");
  await expect(button(student, "📤 선생님께 보내기")).toBeDisabled();
  await student.getByLabel("내 이름").fill("3학년 2반 김하나");
  await button(student, "📤 선생님께 보내기").tap();
  const back = await link(student);
  await theirs.close();

  // ---- the teacher again
  await page.goto("/");
  await page.goto(back);
  await expect(page.getByTestId("receive-result")).toContainText("김하나");
  await button(page, "👩‍🏫 결과 모아보기에 추가").tap();
  const table = page.getByRole("dialog", { name: "결과 모아 보기" });
  await expect(table.getByTestId("results-sum")).toHaveText(/거꾸로 전등\s*1명 중 1명/);
  const card = table.locator("[data-student='3학년 2반 김하나']");
  await expect(card).toContainText("1/1");
  await card.locator("summary").tap();
  await expect(card.locator("li[data-pass=true]")).toHaveCount(1);
  await fits(page);
  const saved = page.waitForEvent("download");
  await button(page, "표로 저장 (CSV)").tap();
  expect(readFileSync(await (await saved).path(), "utf8")).toContain("3학년 2반 김하나");
  await button(page, "회로와 코드 보기").tap();
  await expect(page.locator(".bench-title")).toContainText("김하나");
  await tab(page, "코드");
  await expect(page.getByTestId("code-editor")).toContainText("!button_down");
  await button(page, "예제 목록으로").tap();
  // The phone's own "back" goes to the table as well.
  await button(page, "회로와 코드 보기").or(card.locator("summary")).first().tap();
  await button(page, "회로와 코드 보기").tap();
  await expect(page.locator(".bench-title")).toContainText("김하나");
  await page.goBack();
  await expect(table.getByTestId("results-sum")).toBeVisible();
  // Kept after a reload; and the same one twice is one.
  await page.goto("/");
  await button(page, "내 것").tap();
  await button(page, "👩‍🏫 결과 모아 보기").tap();
  await expect(table.getByTestId("results-sum")).toContainText("1명 중 1명");
  await table.getByText("결과 더하기").tap();
  await table.getByLabel("결과 링크").fill(`선생님 여기요 ${new URL(back, page.url()).href} 감사합니다`);
  await button(page, "링크에서 더하기").tap();
  await expect(table.getByRole("status")).toContainText("이미 있는");
  await card.locator("summary").tap();
  await card.getByRole("button", { name: "지우기" }).tap();
  await page.getByRole("alertdialog").getByRole("button", { name: "지우기" }).tap();
  await expect(card).toHaveCount(0);
});

test("a task to wire: judged as the wires go in", async ({ page }) => {
  await start(page, "버튼 전등");
  await menu(page, "📝 과제로 내기 (선생님)");
  const maker = page.getByRole("dialog", { name: "과제로 내기" });
  await maker.getByText("부품만").tap();
  await maker.locator("[data-goal=toggle] input").check();
  await button(page, "링크·QR 만들기").tap();
  await page.goto(await link(page));
  await button(page, "과제 시작").tap();
  const wiring = page.getByTestId("task-wiring");
  await expect(wiring.locator("li[data-pass=false]").first()).toBeVisible();
  await expect(page.locator("[data-goal=toggle]")).toContainText("부품을 먼저 이으세요");
  await wiring.getByRole("button", { name: "배선하러 가기" }).tap();
  await expect(page.locator(".tab-row").getByRole("button", { name: "배선", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goto("/");
  await button(page, "내 것").tap();
  await expect(page.getByTestId("mine")).toContainText("📝 과제");
});

test("a task changed by the teacher, and code changed after a goal", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await start(page, "버튼 전등");
  await tab(page, "코드");
  await page.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  const type = async (at: Page, text: string) => {
    await at.getByLabel(/번째 줄 고치기/).fill(text);
    await at.getByLabel(/번째 줄 고치기/).press("Enter");
  };
  await type(page, "    bool on = !button_down(&button);");
  const send = async (words: string) => {
    await menu(page, "📝 과제로 내기 (선생님)");
    const maker = page.getByRole("dialog", { name: "과제로 내기" });
    await maker.getByLabel("학생에게 할 말").fill(words);
    await maker.locator("[data-goal=invert] input").check();
    await maker.getByText("지금 이 코드").tap();
    await button(page, "링크·QR 만들기").tap();
    const url = await link(page);
    await button(page, "공유 닫기").tap();
    await maker.getByRole("button", { name: "닫기" }).tap();
    return url;
  };
  const first = await send("금요일까지");
  const again = await send("목요일까지");
  const theirs = await browser.newContext({ ...pixel, locale: "ko-KR", baseURL: test.info().project.use.baseURL });
  const student = await theirs.newPage();
  await student.goto(first);
  await button(student, "과제 시작").tap();
  await tab(student, "코드");
  await build(student);
  await tab(student, "과제");
  const goals = student.getByTestId("goals");
  await goals.getByRole("button", { name: /확인하기/ }).tap();
  await expect(goals.locator(".goal-say.ok")).toBeVisible({ timeout: 30_000 });
  await expect(goals).not.toContainText("다시 확인하세요");
  await tab(student, "코드");
  await student.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  await type(student, "    bool on = button_down(&button);");
  await tab(student, "과제");
  await expect(goals).toContainText("고친 뒤 다시 확인하세요");
  await student.waitForTimeout(700);
  // A wire gone: the goal cannot be tried, and is not passed off as done.
  await tab(student, "배선");
  await button(student, "고르기").tap();
  // (The one over the resistor's end, on top of it.)
  await student.locator('.bench-circuit [data-id^="resistor"]').first().tap();
  await button(student, "선 지우기").tap();
  await tab(student, "과제");
  await expect(goals.locator("[data-goal=invert]")).toContainText("부품을 먼저 이으세요");
  await expect(goals.locator("[data-goal=invert]")).toContainText("고친 뒤 다시 확인하세요");
  await student.waitForTimeout(700);
  // Other words: on with it, and they are there.
  await student.goto("/");
  await student.goto(again);
  await expect(button(student, "새로 시작")).toHaveCount(0);
  await button(student, "이어서 하기").tap();
  await expect(goals).toContainText("목요일까지");
  await expect(goals).toContainText("고친 뒤 다시 확인하세요");
  // Other code: asked.
  await tab(page, "코드");
  await page.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  await type(page, "    bool on = 0;");
  const third = await send("목요일까지");
  await student.goto("/");
  await student.goto(third);
  await button(student, "새로 시작").tap();
  await expect(student.getByTestId("task-score")).toHaveText("0/1");
  await student.goto("/");
  await button(student, "내 것").tap();
  await expect(student.locator("[data-mine]")).toHaveCount(2);
  await theirs.close();
});

test("a task on the PC screen: opened on the phone's", async ({ page, browser }) => {
  await start(page, "버튼 전등");
  await menu(page, "📝 과제로 내기 (선생님)");
  await page.locator("[data-goal=blink] input").check();
  await button(page, "링크·QR 만들기").tap();
  const url = await link(page);
  const pc = await browser.newContext({ locale: "ko-KR", viewport: { width: 1300, height: 800 }, baseURL: test.info().project.use.baseURL });
  const at = await pc.newPage();
  await at.goto(url);
  await at.getByRole("button", { name: "📱 폰 화면에서 과제 열기" }).click();
  await at.getByRole("button", { name: "과제 시작" }).click();
  await expect(at.getByTestId("goals")).toContainText("0/1");
  await pc.close();
});

test("the circuit as a picture, the code as a CubeIDE project", async ({ page }) => {
  await start(page, "버튼 전등");
  // (A browser without a UTF-8 locale gives a file with a Korean name another.)
  await button(page, "회로 메뉴").tap();
  await page.getByLabel("회로 이름").fill("my lamp");
  await button(page, "닫기").tap();
  let saved = page.waitForEvent("download");
  await menu(page, "🖼 그림으로 저장");
  const png = await saved;
  expect(png.suggestedFilename()).toBe("my_lamp.png");
  expect(readFileSync(await png.path()).subarray(1, 4).toString()).toBe("PNG");
  saved = page.waitForEvent("download");
  await menu(page, "⬇ CubeIDE 프로젝트로 저장");
  const zip = await saved;
  expect(zip.suggestedFilename()).toMatch(/\.zip$/);
  const bytes = readFileSync(await zip.path());
  for (const name of [".project", ".cproject", "main.c"]) expect(bytes.includes(name), name).toBe(true);
});
