// The phone screen for a teacher: goals in their own words, lessons of
// several steps, a word back to a student. And pictures as SVG.
import { devices, expect, test, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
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
const another = async (browser: Browser) => (await browser.newContext({ ...pixel, locale: "ko-KR", baseURL: test.info().project.use.baseURL })).newPage();
const goal = async (page: Page, fields: Record<string, string>) => {
  const form = page.getByTestId("goal-form");
  for (const [name, value] of Object.entries(fields)) {
    const field = form.locator("label", { has: page.getByText(name, { exact: true }) }).locator("select, input").first();
    if (await field.evaluate((e) => e.tagName === "SELECT")) await field.selectOption({ label: value });
    else await field.fill(value);
  }
  return form;
};

test("a goal of the teacher's own: worded, tried, sent, reached; and a word back", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await start(page, "버튼 전등");
  await tab(page, "코드");
  await build(page);
  await menu(page, "📝 과제로 내기 (선생님)");
  const maker = dialog(page, "과제로 내기");
  await button(page, "＋ 목표 직접 만들기").tap();
  const form = await goal(page, { 무엇이: "LED 5mm", 어떻게: "켜져 있다", 언제: "스위치를 누르고 있을 때" });
  await expect(form.locator(".goal-made")).toHaveText("스위치를 누르고 있을 때 LED가 켜져 있음");
  await expect(button(page, "링크·QR 만들기")).toBeDisabled();
  // "Back" closes the form, not what is under it; and what was written is there after that is closed.
  await maker.getByLabel("학생에게 할 말").fill("천천히 하세요");
  await page.goBack();
  await expect(form).toHaveCount(0);
  await maker.getByRole("button", { name: "닫기" }).tap();
  await menu(page, "📝 과제로 내기 (선생님)");
  await expect(maker.getByLabel("학생에게 할 말")).toHaveValue("천천히 하세요");
  await button(page, "＋ 목표 직접 만들기").tap();
  await goal(page, { 무엇이: "LED 5mm", 어떻게: "켜져 있다", 언제: "스위치를 누르고 있을 때" });
  await fits(page);
  await button(page, "목표 넣기").tap();
  await button(page, "내 회로로 해 보기").tap();
  const goals = page.getByTestId("goals");
  await goals.getByRole("button", { name: /확인하기/ }).first().tap();
  await expect(goals.locator(".goal-say.ok")).toBeVisible({ timeout: 30_000 });
  await button(page, "‘과제로 내기’로 돌아가기").tap();
  await expect(maker).toContainText("✔ 이 회로로 이룸");
  // Changed to one its code does not reach.
  await button(page, "고치기").tap();
  await goal(page, { 어떻게: "몇 초마다 한 번 켜진다 (깜빡인다)", 얼마: "0.5", 언제: "언제나" });
  await button(page, "이대로 바꾸기").tap();
  await expect(maker.locator(".own-goal")).toHaveText(/LED가 0.5초마다 한 번 깜빡임/);
  await button(page, "링크·QR 만들기").tap();
  const url = await link(page);

  // ---- the student
  const student = await another(browser);
  await student.goto(url);
  await button(student, "과제 시작").tap();
  await expect(student.getByTestId("goals")).toContainText("LED가 0.5초마다 한 번 깜빡임");
  await tab(student, "코드");
  await button(student, /시작 코드/).first().tap();
  await student.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  const field = student.getByLabel(/번째 줄 고치기/);
  const theirGoals = student.getByTestId("goals");
  const say = async (code: string) => {
    await field.fill(code);
    await field.press("Enter");
    await build(student);
    await tab(student, "과제");
    await theirGoals.getByRole("button", { name: /확인하기/ }).tap();
  };
  await say("    bool on = millis() / 500 % 2;");
  await expect(theirGoals.locator(".goal-say.no")).toContainText("1초마다 한 번 켜졌습니다", { timeout: 30_000 });
  const send = async () => {
    await student.getByLabel("내 이름").fill("김하나");
    await button(student, "📤 선생님께 보내기").tap();
    const url = await link(student);
    await button(student, "공유 닫기").tap();
    return url;
  };
  const first = await send();

  // ---- a word back
  await page.goto("/");
  await page.goto(first);
  await button(page, "👩‍🏫 결과 모아보기에 추가").tap();
  const card = dialog(page, "결과 모아 보기").locator("[data-student=김하나]");
  await expect(card).toContainText("0/1");
  await card.locator("summary").tap();
  await card.getByLabel("답장").fill("500을 250으로 바꿔 보세요");
  await fits(page);
  await button(page, "답장 링크 만들기").tap();
  const reply = await link(page);
  await button(page, "공유 닫기").tap();
  await expect(card).toContainText("💬");
  // Elsewhere it is only read.
  await page.goto("/");
  await page.goto(reply);
  await expect(page.getByTestId("receive-reply")).toHaveText("500을 250으로 바꿔 보세요");
  await expect(button(page, "하던 작업 열기")).toHaveCount(0);
  await student.waitForTimeout(700);
  await student.goto("/");
  await student.goto(reply);
  await button(student, "하던 작업 열기").tap();
  await expect(student.getByTestId("reply")).toContainText("500을 250으로 바꿔 보세요");
  await fits(student);
  await tab(student, "코드");
  await student.getByTestId("code-editor").locator(".cm-line", { hasText: "bool on =" }).first().tap({ position: { x: 120, y: 8 } });
  await say("    bool on = millis() / 250 % 2;");
  await expect(theirGoals.locator(".goal-say.ok")).toBeVisible({ timeout: 30_000 });
  await page.goto("/");
  await page.goto(await send());
  await button(page, "👩‍🏫 결과 모아보기에 추가").tap();
  await expect(card).toContainText("1/1");
});

test("a lesson of two steps: made, tried, sent, done", async ({ page, browser }) => {
  test.setTimeout(180_000);
  await start(page, "버튼 전등");
  await menu(page, "📖 레슨으로 만들기 (선생님)");
  const maker = dialog(page, "레슨 만들기");
  await button(page, "링크·QR 만들기").tap();
  await expect(maker.getByRole("alert")).toContainText("한 줄로");
  await maker.getByLabel("레슨 이름").fill("전등 켜기");
  await maker.getByLabel("레슨 소개").fill("버튼으로 LED를 켭니다.");
  await maker.getByText("학생이 받는 회로와 코드").tap();
  await maker.getByText("부품만").tap();
  await maker.getByLabel("단계 제목").fill("잇기");
  await maker.getByRole("textbox", { name: "설명", exact: true }).fill("LED와 버튼을 **이으세요**.");
  await button(page, /＋ 배선 확인/).tap();
  await fits(page);
  await maker.getByTestId("wire-checks").getByRole("button", { name: /개 넣기/ }).tap();
  await button(page, "＋ 단계 더하기").tap();
  await maker.getByLabel("단계 제목").fill("켜기");
  await button(page, "＋ 동작 확인").tap();
  await goal(page, { 무엇이: "LED 5mm", 어떻게: "켜져 있다", 언제: "스위치를 누르고 있을 때" });
  await button(page, "링크·QR 만들기").tap();
  await expect(maker.getByRole("alert")).toContainText("넣거나 취소");
  await button(page, "목표 넣기").tap();
  await fits(page);
  await button(page, "해 보기").tap();
  await expect(page.getByTestId("trying")).toBeVisible();
  await expect(page.locator(".lesson-step")).toHaveCount(2);
  // The author's own wires go in for the student's.
  await expect(page.locator(".lesson-check[data-status=pass]")).toHaveCount(0);
  await button(page, "완성한 내 회로와 코드 넣기").tap();
  await expect(page.locator(".lesson-check[data-status=pass]").first()).toBeVisible();
  await button(page, "레슨 고치기로 돌아가기").tap();
  await expect(maker.getByLabel("레슨 이름")).toHaveValue("전등 켜기");
  await button(page, "링크·QR 만들기").tap();
  const url = await link(page);
  await button(page, "공유 닫기").tap();
  // A file of it is one the PC's editor takes.
  const saved = page.waitForEvent("download");
  await button(page, /레슨 파일로 저장/).tap();
  const old = JSON.parse(readFileSync(await (await saved).path(), "utf8"));
  expect(old).toMatchObject({ title: "전등 켜기", steps: [{ title: "잇기" }, { title: "켜기" }] });
  await maker.getByLabel("레슨 소개").fill("버튼으로 LED를 켜 봅니다.");
  await button(page, "링크·QR 만들기").tap();
  const newer = await link(page);
  await button(page, "공유 닫기").tap();
  await maker.getByText("학생이 받는 회로와 코드").tap();
  await maker.getByText("빈 보드").tap();
  await button(page, "링크·QR 만들기").tap();
  const bare = await link(page);
  await button(page, "공유 닫기").tap();
  await maker.getByRole("button", { name: "닫기" }).tap();

  const student = await another(browser);
  await student.goto(url);
  await expect(student.getByTestId("receive-lesson")).toContainText("전등 켜기 · 2단계");
  await button(student, "내 레슨에 담고 열기").tap();
  await expect(student.locator(".lesson-step.current")).toContainText("잇기");
  await expect(student.locator(".lesson-check[data-status=pass]")).toHaveCount(0);
  await fits(student);
  await student.goto("/");
  await student.goto(url);
  await button(student, "이어서 하기").tap();
  await expect(student.locator(".lesson-step")).toHaveCount(2);

  // The changed one; and the old link after that changes nothing.
  await student.goto("/");
  await student.goto(newer);
  await button(student, "고친 레슨 열기").tap();
  await expect(student.locator(".lesson-panel, .bench-lesson").first()).toContainText("켜 봅니다");
  await student.goto("/");
  await student.goto(url);
  await button(student, "가지고 있는 레슨 열기").tap();
  await expect(student.locator(".lesson-panel, .bench-lesson").first()).toContainText("켜 봅니다");

  // On the PC screen: into its list, and open.
  const pc = await (await browser.newContext({ viewport: { width: 1400, height: 820 }, locale: "ko-KR", baseURL: test.info().project.use.baseURL })).newPage();
  await pc.goto(url);
  await button(pc, "내 레슨에 담고 열기").click();
  await expect(pc.locator(".lesson-step")).toHaveCount(2);
  // …with its circuit; which the teacher changes, and the student may take that or go on.
  const leds = pc.locator("[data-kind='led-5mm'], [data-id^='led']");
  await expect(leds.first()).toBeVisible();
  pc.on("dialog", (d) => void d.accept());
  await pc.goto(bare);
  await expect(pc.getByRole("dialog", { name: "레슨 받기" })).toContainText("회로나 코드도 바뀌었습니다");
  await button(pc, "새로 시작").click();
  await expect(leds).toHaveCount(0);
  await expect(pc.locator(".lesson-step")).toHaveCount(2);
  // A file from before does not go over it.
  await button(pc, "← 목록").click();
  await pc.locator(".lesson-mine input[type=file]").setInputFiles({ name: "old.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify({ ...old, changed: "2020-01-01T00:00:00.000Z" })) });
  await expect(pc.locator(".lesson-mine").getByRole("alert")).toContainText("더 새로운 레슨이 있어");
});

test("the circuit as an SVG picture", async ({ page }) => {
  await start(page, "버튼 전등");
  await button(page, "회로 메뉴").tap();
  await page.getByLabel("회로 이름").fill("my lamp");
  const saved = page.waitForEvent("download");
  await button(page, "SVG 그림으로 저장").tap();
  const file = await saved;
  expect(file.suggestedFilename()).toBe("my_lamp.svg");
  const svg = readFileSync(await file.path(), "utf8");
  expect(svg).toMatch(/^<svg[^>]*viewBox/);
});

test("a box closed on the list, then a circuit chosen: it opens and stays", async ({ page }) => {
  await page.goto("/");
  await button(page, "내 것").tap();
  await button(page, "👩‍🏫 결과 모아 보기").tap();
  await page.getByRole("dialog", { name: "결과 모아 보기" }).getByRole("button", { name: "닫기" }).tap();
  await button(page, "실습").tap();
  await page.locator("[data-lesson]:not([disabled])").first().tap();
  await expect(page.locator(".lesson-step").first()).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page).toHaveURL(/#lesson=/);
  await page.goBack();
  await expect(page.locator(".lesson-step")).toHaveCount(0);
  await expect(page.locator("[data-lesson]").first()).toBeVisible();
});
