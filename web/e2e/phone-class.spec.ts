// The phone screen for a whole class: a course of lessons and tasks, who has
// not handed in, a lesson copied and filled in, and all of it moved elsewhere.
import { devices, expect, test, type Browser, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const link = async (page: Page) => {
  const box = page.getByTestId("share-link");
  await expect(box).toHaveValue(/#s1=/);
  return "/" + (await box.inputValue()).replace(/^https?:\/\/[^/]+\//, "");
};
const another = async (browser: Browser) => (await browser.newContext({ ...pixel, locale: "ko-KR", baseURL: test.info().project.use.baseURL })).newPage();
const mine = async (page: Page) => {
  await page.goto("/");
  await button(page, "내 것").tap();
};

test("a course: a task and a lesson in order, done by a student; who has not handed in; all of it to another phone", async ({ page, browser }) => {
  test.setTimeout(180_000);
  // ---- a task to wire, sent once
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "버튼 전등").tap();
  await button(page, "만들기").tap();
  await expect(page.locator(".bench-title")).toHaveText("버튼 전등");
  await button(page, "회로 메뉴").tap();
  await button(page, "📝 과제로 내기 (선생님)").tap();
  await dialog(page, "과제로 내기").getByLabel("과제 이름").fill("전등 잇기");
  await dialog(page, "과제로 내기").getByText("부품만").tap();
  await button(page, "링크·QR 만들기").tap();
  await link(page);
  // ---- the course
  await page.waitForTimeout(500);
  await mine(page);
  await button(page, "＋ 수업 묶음 만들기 (선생님)").tap();
  const maker = dialog(page, "수업 묶음 만들기");
  await button(page, "링크·파일로 보내기").tap();
  await expect(maker.getByRole("alert")).toContainText("이름");
  await maker.getByLabel("묶음 이름").fill("3주차");
  await maker.getByLabel("기본 실습").selectOption({ index: 1 });
  await button(page, "＋ 전등 잇기").tap();
  await expect(maker.locator(".course-items li")).toHaveCount(2);
  await button(page, "전등 잇기를 위로").tap();
  await expect(maker.locator(".course-items li").first()).toContainText("전등 잇기");
  await fits(page);
  await button(page, "링크·파일로 보내기").tap();
  const url = await link(page);
  await button(page, "공유 닫기").tap();
  await maker.getByRole("button", { name: "닫기" }).tap();
  await page.locator("[data-course]").tap();
  await expect(dialog(page, "수업 묶음").locator(".course-items li")).toHaveCount(2);
  await page.waitForTimeout(500);
  await button(page, "고치기·보내기").tap();
  await expect(maker.getByLabel("묶음 이름")).toHaveValue("3주차");

  // ---- the student
  const student = await another(browser);
  await student.goto(url);
  await expect(student.getByTestId("receive-course")).toContainText("3주차 · 2개");
  await button(student, "담고 열기").tap();
  const toc = dialog(student, "수업 묶음");
  await expect(toc.getByTestId("course-score")).toContainText("0/2");
  await fits(student);
  await button(student, "시작하기").tap();
  await expect(student.getByTestId("task-wiring")).toBeVisible();
  await student.getByLabel("내 이름").fill("2반 1번 김하나");
  await button(student, "📤 선생님께 보내기").tap();
  const handed = await link(student);
  await button(student, "공유 닫기").tap();
  // Back is to the contents, where it is known as begun; and it goes on, not afresh.
  await student.goBack();
  await expect(toc.locator("[data-item='0']")).toHaveAttribute("data-state", "started");
  await toc.locator("[data-item='1']").tap();
  await expect(student.locator(".lesson-step").first()).toBeVisible();
  await student.goBack();
  await expect(toc.locator("[data-item='1']")).toHaveAttribute("data-state", "started");
  await toc.locator("[data-item='0']").tap();
  await expect(student.getByTestId("task-wiring")).toBeVisible();
  await student.goBack();
  await student.goBack();
  await expect(toc).toHaveCount(0);
  await expect(student.locator("[data-mine]")).toHaveCount(1);
  // The same link again.
  await student.goto("/");
  await student.goto(url);
  await button(student, "이어서 하기").tap();
  await expect(toc).toBeVisible();

  // ---- the task in other words, sent again; the course takes it along
  await mine(page);
  await page.locator("[data-mine]").first().tap();
  await button(page, "회로 메뉴").tap();
  await button(page, "📝 과제로 내기 (선생님)").tap();
  await dialog(page, "과제로 내기").getByLabel("학생에게 할 말").fill("빨간 선부터 이으세요");
  await button(page, "링크·QR 만들기").tap();
  await link(page);
  await page.waitForTimeout(500);
  await mine(page);
  await page.locator("[data-course]").tap();
  await button(page, "고치기·보내기").tap();
  await button(page, "링크·파일로 보내기").tap();
  const again = await link(page);
  await student.goto("/");
  await student.goto(again);
  await button(student, "고친 묶음 열기").tap();
  await toc.locator("[data-item='0']").tap();
  await expect(student.locator(".task-note")).toContainText("빨간 선부터 이으세요");

  // ---- another circuit and code to start from: other things are checked, so another task
  await page.goto("/");
  await mine(page);
  await page.locator("[data-mine]").first().tap();
  const lend = async (choice: string, code: boolean) => {
    await button(page, "회로 메뉴").tap();
    await button(page, "📝 과제로 내기 (선생님)").tap();
    await dialog(page, "과제로 내기").getByText(choice).tap();
    if (code) await dialog(page, "과제로 내기").getByText("지금 이 코드").tap();
    await button(page, "링크·QR 만들기").tap();
    await link(page);
    await button(page, "공유 닫기").tap();
    const maker = dialog(page, "과제로 내기");
    if (await maker.count()) await maker.getByRole("button", { name: "닫기" }).tap();
    await page.waitForTimeout(500);
  };
  const resend = async () => {
    await page.goto("/");
    await mine(page);
    await page.locator("[data-course]").tap();
    await button(page, "고치기·보내기").tap();
  };
  await lend("빈 보드", false);
  await resend();
  await expect(maker.locator(".course-newer")).toContainText("전등 잇기");
  await fits(page);
  await button(page, "바꾸기").tap();
  await expect(maker.locator(".course-newer")).toHaveCount(0);
  await expect(maker.locator(".course-items li")).toHaveCount(2);
  const opens = async () => {
    await button(page, "링크·파일로 보내기").tap();
    const to = await link(page);
    await student.goto("/");
    await student.goto(to);
    await button(student, "고친 묶음 열기").tap();
    await expect(toc).toBeVisible();
    await toc.locator("[data-item='0']").tap();
  };
  await opens();
  await expect(student.getByTestId("task-wiring")).toBeVisible();
  await page.goto("/");
  await mine(page);
  await page.locator("[data-mine]").first().tap();
  await lend("빈 보드", true);
  await resend();
  await expect(maker.locator(".course-newer")).toHaveCount(0);
  await opens();
  // Another start of the same task: asked, and "back" is to the contents.
  const asked = dialog(student, "고친 과제 열기");
  await expect(asked).toBeVisible();
  await fits(student);
  await student.goBack();
  await expect(asked).toHaveCount(0);
  await expect(toc).toBeVisible();
  await toc.locator("[data-item='0']").tap();
  await button(student, "이어서 하기").tap();
  await expect(student.getByTestId("task-wiring")).toBeVisible();
  await student.goBack();
  await expect(toc).toBeVisible();
  await toc.locator("[data-item='0']").tap();
  await expect(student.getByTestId("task-wiring")).toBeVisible();

  // ---- the class
  await page.goto("/");
  await page.goto(handed);
  await button(page, "👩‍🏫 결과 모아보기에 추가").tap();
  const results = dialog(page, "결과 모아 보기");
  await button(page, "👥 우리 반 명단 넣기").tap();
  await results.getByLabel("반 이름").fill("2학년 2반");
  await results.getByRole("textbox", { name: "학생 이름" }).fill("김하나\n이두리\n박세모");
  await button(page, "명단 저장").tap();
  await expect(results.getByTestId("missing")).toContainText("안 낸 학생 2명 이두리, 박세모");
  await results.getByText("반 전체를 한 표로").tap();
  await expect(results.getByTestId("class-table").locator("tbody tr")).toHaveCount(3);
  await expect(results.getByTestId("class-table").locator("tbody tr").first()).toContainText(/0\/\d/);
  await fits(page);

  // ---- to another phone
  await mine(page);
  await button(page, "🧳 백업·옮기기").tap();
  const box = dialog(page, "백업·옮기기");
  await expect(box.getByTestId("backup-counts")).toContainText("내 회로와 과제 1개");
  const saved = page.waitForEvent("download");
  await button(page, "백업 파일 만들기").tap();
  const file = await (await saved).path();
  await expect(box).toContainText("마지막 백업");
  await fits(page);
  const other = await another(browser);
  await mine(other);
  await other.getByTestId("file-input").setInputFiles({ name: "simucleo-backup.json", mimeType: "application/json", buffer: readFileSync(file) });
  await expect(dialog(other, "백업·옮기기")).toContainText("수업 묶음 1개");
  await button(other, "되살리기").tap();
  await expect(dialog(other, "백업·옮기기")).toContainText("되살렸습니다");
  await dialog(other, "백업·옮기기").getByRole("button", { name: "닫기" }).tap();
  await expect(other.locator("[data-mine]")).toContainText("버튼 전등");
  await expect(other.locator("[data-course]")).toContainText("3주차");
  await button(other, "👩‍🏫 결과 모아 보기").tap();
  await expect(dialog(other, "결과 모아 보기").getByTestId("missing")).toContainText("이두리, 박세모");
  // On the PC screen too.
  const pc = await (await browser.newContext({ viewport: { width: 1400, height: 820 }, locale: "ko-KR", baseURL: test.info().project.use.baseURL })).newPage();
  await pc.goto(url);
  await expect(button(pc, "폰 화면에서 열기")).toBeVisible();
  await pc.goto("/");
  await pc.getByRole("button", { name: "📝 실습" }).click();
  await button(pc, "🧳 백업·옮기기").click();
  await expect(dialog(pc, "백업·옮기기")).toContainText("지금 만드는 회로는 백업에 들어가지 않습니다");
  await pc.getByTestId("backup-input").setInputFiles({ name: "b.json", mimeType: "application/json", buffer: readFileSync(file) });
  await button(pc, "되살리기").click();
  await expect(dialog(pc, "백업·옮기기")).toContainText("폰 화면의 ‘내 것’에 있습니다");
});

test("a built-in lesson copied, and what it says beside its steps", async ({ page }) => {
  await page.goto("/");
  await button(page, "실습").tap();
  const card = page.locator("[data-lesson]:not([disabled])").first();
  const title = (await card.locator("b").textContent())!;
  await card.tap();
  await button(page, "회로 메뉴").tap();
  await button(page, "📖 이 실습을 복사해서 고치기 (선생님)").tap();
  const maker = dialog(page, "레슨 만들기");
  await expect(maker.getByLabel("레슨 이름")).toHaveValue(`${title} (복사)`);
  await maker.getByText("더 쓰기: 학습 목표, 흔한 실수, 도전 과제").tap();
  await maker.getByLabel("흔한 실수").fill("다리를 바꿔 꽂는다\n\n저항을 빼먹는다");
  await maker.getByLabel("개념 설명").first().fill("전류는 **한쪽**으로만 흐릅니다.");
  await fits(page);
  await button(page, "해 보기").tap();
  await expect(page.locator(".lesson-theory").first()).toContainText("한쪽");
  await expect(page.locator(".lesson-mistakes li")).toHaveCount(2);
});
