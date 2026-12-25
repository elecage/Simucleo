// The phone screen: the check of the phone, the speed, larger words, parts in
// words for a screen reader, and what the grader does set on the phone.
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const status = (page: Page) => page.getByTestId("bench-status");
const open = async (page: Page, example: string) => {
  await page.goto(`/#ex=${example}`);
  await expect(status(page)).toContainText("×", { timeout: 20_000 });
};

test("the phone is checked, one thing at a time, and the results are a text to copy", async ({ page, context }) => {
  test.setTimeout(120_000);
  await context.grantPermissions(["clipboard-read", "clipboard-write", "accelerometer", "gyroscope"]);
  await page.addInitScript(() => {
    navigator.vibrate = () => true;
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException("no", "NotAllowedError");
    };
  });
  const sent: string[] = [];
  page.on("request", (r) => r.method() !== "GET" && sent.push(r.url()));
  await page.goto("/");
  await button(page, "📋 이 폰 점검하기").tap();
  const box = dialog(page, "이 폰 점검하기");
  const item = (name: string) => box.locator(`[data-item=${name}]`);
  await expect(box.locator("textarea")).toHaveValue(/– 진동: 해 보지 않음/);
  await button(page, "저장해 보기").tap();
  await expect(item("store")).toHaveAttribute("data-ok", "true");
  await button(page, "속도 재기").tap();
  await expect(item("speed").locator(".check-say")).toContainText("가장 무거운 예제 ×", { timeout: 60_000 });
  await button(page, "빌드해 보기").tap();
  await expect(item("build")).toHaveAttribute("data-ok", "true", { timeout: 60_000 });
  // What is refused is said, and is in the text.
  await button(page, "🎤 폰의 마이크로 듣기").tap();
  await expect(item("mic")).toHaveAttribute("data-ok", "false");
  await button(page, "📱 폰을 기울여 움직이기").tap();
  await expect(button(page, "■ 폰 기울이기 멈추기")).toBeVisible();
  for (const beta of [0, 15, 30, 45]) {
    await page.evaluate((b) => window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta: b, gamma: 0 })), beta);
    await page.waitForTimeout(120);
  }
  await expect(item("tilt")).toHaveAttribute("data-ok", "true");
  await button(page, "떨게 하기").tap();
  await button(page, "안 떨렸어요").tap();
  await fits(page);
  // Closed and opened again, and after a reload, the results are there.
  await box.getByRole("button", { name: "닫기" }).tap();
  await page.reload();
  await button(page, "📋 이 폰 점검하기").tap();
  await button(page, "결과 복사").tap();
  await expect(box.getByText("복사했습니다.")).toBeVisible();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toMatch(/✔ 시뮬레이션 속도[^]*✔ 저장[^]*✔ 코드 빌드: 빌드 [^]*✔ 기울이기[^]*✘ 마이크[^]*– 카메라: 해 보지 않음\n✘ 진동/);
  expect(sent, "nothing is sent").toEqual([]);
});

test("the speed: what it is, and performance mode, which takes the glow away", async ({ page }) => {
  await open(page, "hal-blinky");
  await status(page).tap();
  const box = dialog(page, "시뮬레이션 속도");
  await expect(box.getByTestId("speed-now")).toContainText("실제 시간의 ×");
  await box.getByRole("radio", { name: /^켜기/ }).tap();
  await expect(page.locator(".mobile")).toHaveClass(/perf-lite/);
  await box.getByRole("radio", { name: /^끄기/ }).tap();
  await expect(page.locator(".mobile")).not.toHaveClass(/perf-lite/);
  await box.getByRole("radio", { name: /^자동/ }).tap();
  // The check has the processor to itself.
  await box.getByRole("button", { name: "📋 이 폰 점검하기" }).tap();
  await expect(dialog(page, "이 폰 점검하기")).toBeVisible();
  await page.goBack();
  await expect(dialog(page, "이 폰 점검하기")).toHaveCount(0);
  await expect(button(page, "▶ 실행")).toBeVisible();
});

test("held sideways, every list can be reached", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/");
  for (const name of ["실습", "내 것", "예제"]) {
    await button(page, name).first().tap();
    await expect(button(page, name).first()).toHaveAttribute("aria-pressed", "true");
  }
});

test("a link opened in this tab after something was closed is not taken for \"back\"", async ({ page }) => {
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "닫기").tap();
  await page.goto("/#ex=hal-blinky");
  await expect(status(page)).toContainText("×", { timeout: 20_000 });
});

test("the buttons at the top stay where they are when the program starts or pauses", async ({ page }) => {
  await open(page, "hal-blinky");
  const x = async () => (await button(page, "회로 메뉴").boundingBox())!.x;
  await expect(button(page, "⏸ 일시정지")).toBeVisible();
  const running = await x();
  await button(page, "⏸ 일시정지").tap();
  await expect(button(page, "▶ 실행")).toBeVisible();
  expect(await x()).toBeCloseTo(running, 0);
});

test("larger words stay, and break no screen", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 700 });
  await page.goto("/");
  const title = page.locator(".mobile-list b").first();
  const size = () => title.evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize));
  const was = await size();
  await button(page, "글자 아주 크게").tap();
  expect(await size()).toBeCloseTo(was * 1.4, 1);
  await fits(page);
  await open(page, "app-plant-watering");
  await page.reload();
  await expect(status(page)).toContainText("×", { timeout: 20_000 });
  for (const t of ["조작", "콘솔", "코드"]) {
    await tab(page, t);
    await fits(page);
    // Nothing of the header is pushed out of the screen, and the corner's words do not cover its buttons.
    const over = await page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      const [a, b] = [box(".bench-status"), box(".bench-tools")];
      return [...document.querySelectorAll(".bench > header button")].some((e) => e.getBoundingClientRect().right > innerWidth + 1) || (a.right > b.left + 1 && a.bottom > b.top && a.top < b.bottom);
    });
    expect(over, t).toBe(false);
  }
});

test("larger words in a low window: \"try it\" comes back, and the wiring's buttons can all be pressed", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("phone.text", "1.4"));
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, "app-water-tank");
  const tip = page.locator(".tip-row");
  await expect(tip).toBeVisible();
  await tab(page, "파형");
  await expect(tip).toBeHidden();
  await tab(page, "조작");
  await expect(tip).toBeVisible();
  // Water takes its time: a bare "click" keeps it running for a while.
  await page.locator(".chips button", { hasText: "물탱크" }).first().tap();
  await page.getByText("그림 대신 버튼으로 누르기").tap();
  const use = button(page, "🚿 물 쓰기");
  await use.evaluate((e: HTMLElement) => {
    e.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    e.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    e.click();
  });
  await page.waitForTimeout(1500);
  await expect(use).toHaveClass(/down/);
  await expect(use).not.toHaveClass(/down/, { timeout: 5000 });
  await page.setViewportSize({ width: 640, height: 360 });
  await tab(page, "배선");
  await page.locator(".wiring-bar").getByRole("button", { name: "고르기" }).tap();
  await expect(page.locator(".wiring-bar").getByRole("button", { name: "고르기" })).toHaveAttribute("aria-pressed", "true");
});

test.describe("without a connection", () => {
  // (Nothing kept by the service worker: a phone that has not fetched the compiler yet.)
  test.use({ serviceWorkers: "block" });
  test("what could not be fetched is not held against the phone, and works once there is one", async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.goto("/");
    await button(page, "📋 이 폰 점검하기").tap();
    await context.setOffline(true);
    for (const i of ["speed", "build"]) {
      const row = page.locator(`[data-item=${i}]`);
      await row.getByRole("button").first().tap();
      await expect(row).toContainText("인터넷이 끊겨", { timeout: 20_000 });
      await expect(row).toHaveAttribute("data-ok", "");
    }
    await context.setOffline(false);
    const build = page.locator("[data-item=build]");
    await build.getByRole("button").first().tap();
    await expect(build).toHaveAttribute("data-ok", "true", { timeout: 60_000 });
  });
});

test("without seeing the drawing: states in words, and buttons that answer a bare click", async ({ page }) => {
  await open(page, "hal-blinky");
  await tab(page, "조작");
  await page.getByText("부품 상태를 글로 보기").tap();
  const states = page.getByTestId("part-states");
  await expect(states).toContainText("초록 LED(LD2) 깜빡이는 중, 1초마다 한 번", { timeout: 10_000 });
  await expect(states.locator("[aria-live]")).toHaveText("");
  await states.getByRole("checkbox").tap();
  await button(page, "리셋").tap();
  await expect(states.locator("[aria-live]")).toContainText("LD2", { timeout: 5000 });
  await expect(page.getByRole("img", { name: /회로 그림/ })).toBeVisible();
  // TalkBack only says "click".
  await open(page, "hal-button-exti");
  await tab(page, "조작");
  const b1 = page.locator(".hold", { hasText: "B1" });
  await b1.evaluate((e: HTMLElement) => e.click());
  await expect(b1).toHaveClass(/down/);
  await expect(b1).not.toHaveClass(/down/);
  // Down, up and "click" at once are one short press, long enough to be seen.
  await b1.evaluate((e: HTMLElement) => {
    e.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    e.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    e.click();
  });
  await expect(b1).toHaveClass(/down/, { timeout: 100 });
  await expect(b1).not.toHaveClass(/down/);
  // A card is laid on the reader without dragging it.
  await open(page, "app-rfid-lock");
  await tab(page, "조작");
  const rfid = page.locator(".chips button", { hasText: "RFID" });
  if (await rfid.count()) await rfid.first().tap();
  await page.getByText("그림 대신 버튼으로 누르기").tap();
  await button(page, "카드 A").tap();
  await expect(page.locator("[data-testid=enlarged] [data-card]")).toHaveAttribute("data-card", "1");
});

test("a lesson whose grader presses the switch, made on the phone", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "버튼 전등").tap();
  await button(page, "만들기").tap();
  await button(page, "회로 메뉴").tap();
  await button(page, "📖 레슨으로 만들기 (선생님)").tap();
  const maker = dialog(page, "레슨 만들기");
  await maker.getByLabel("레슨 이름").fill("누르면 켜지기");
  await maker.getByLabel("레슨 소개").fill("버튼으로 LED를 켭니다.");
  await maker.getByLabel("단계 제목").fill("켜기");
  await maker.getByText("학생이 받는 회로와 코드").tap();
  await maker.getByText("완성된 회로").tap();
  const check = async (how: string, from: string, to: string) => {
    await button(page, "＋ 동작 확인").tap();
    const form = page.getByTestId("goal-form");
    const field = (name: string) => form.locator("label", { has: page.getByText(name, { exact: true }) }).locator("select").first();
    await field("무엇이").selectOption({ label: "LED 5mm" });
    await field("어떻게").selectOption({ label: how });
    await field("언제").selectOption({ label: "채점하는 동안 정한 시간에만" });
    await form.getByLabel("끝 (초)").fill("");
    await expect(button(page, "목표 넣기")).toBeDisabled();
    await form.getByLabel("시작 (초)").fill(from);
    await form.getByLabel("끝 (초)").fill(to);
    await fits(page);
    await button(page, "목표 넣기").tap();
  };
  await check("켜져 있다", "1.3", "1.9");
  await check("꺼져 있다", "2.3", "3");
  await expect(maker.locator("[data-check='0']")).toContainText("채점 1.3초에서 1.9초 사이에 LED");
  await maker.getByText("채점 중 조작", { exact: true }).tap();
  await button(page, "＋ 조작 더하기").tap();
  const act = page.getByTestId("act-form");
  await act.getByLabel("무엇을").selectOption({ label: "스위치 누르기" });
  await act.getByLabel("누르는 시간 (초)").fill("99");
  await expect(button(page, "조작 넣기")).toBeDisabled();
  await act.getByLabel("누르는 시간 (초)").fill("1");
  // Unfinished, the lesson does not go out.
  await button(page, "해 보기").tap();
  await expect(maker.getByRole("alert")).toContainText("넣거나 취소");
  await button(page, "조작 넣기").tap();
  await expect(maker.locator("[data-act='0']")).toContainText("1초: 스위치 누르기 (1초 동안)");
  await fits(page);
  await button(page, "해 보기").tap();
  await expect(page.getByTestId("trying")).toBeVisible();
  await tab(page, "코드");
  await button(page, "▶ 빌드").tap();
  const get = button(page, "받고 빌드");
  if (await get.isVisible()) await get.tap();
  await expect(page.getByTestId("build-status")).toContainText("빌드 성공", { timeout: 60_000 });
  await tab(page, "실습");
  await button(page, "채점").tap();
  await expect(page.locator(".lesson-check[data-status=pass]")).toHaveCount(2, { timeout: 30_000 });
});

test("grading begins with the lesson's own values, however the student left the sensors", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await page.locator(".new-part[data-kind=ldr] .name").tap();
  await page.locator(".new-part[data-kind=led-5mm] .name").tap();
  await button(page, "만들기").tap();
  await button(page, "회로 메뉴").tap();
  await button(page, "📖 레슨으로 만들기 (선생님)").tap();
  const maker = dialog(page, "레슨 만들기");
  await maker.getByLabel("레슨 이름").fill("밝기");
  await maker.getByLabel("레슨 소개").fill("밝기를 바꿉니다.");
  await maker.getByLabel("단계 제목").fill("바꾸기");
  await maker.getByText("학생이 받는 회로와 코드").tap();
  await maker.getByText("완성된 회로").tap();
  await button(page, "＋ 동작 확인").tap();
  await button(page, "목표 넣기").tap();
  await maker.getByText("채점 중 조작", { exact: true }).tap();
  await button(page, "＋ 조작 더하기").tap();
  const act = page.getByTestId("act-form");
  await expect(act.getByRole("button", { name: "조작 넣기" })).toBeInViewport();
  await act.getByLabel("무엇을").selectOption((await act.locator("option", { hasText: "빛의 밝기 바꾸기" }).getAttribute("value"))!);
  await button(page, "조작 넣기").tap();
  await button(page, "해 보기").tap();
  await tab(page, "코드");
  await button(page, "▶ 빌드").tap();
  const get = button(page, "받고 빌드");
  if (await get.isVisible()) await get.tap();
  await expect(page.getByTestId("build-status")).toContainText("빌드 성공", { timeout: 60_000 });
  // The student has made it dark.
  await tab(page, "조작");
  await page.getByText("값을 정확히 맞추기").tap();
  const value = page.locator(".ranges b").first();
  const given = await value.textContent();
  await page.locator(".ranges input").first().fill("0");
  const left = await value.textContent();
  expect(left).not.toBe(given);
  await tab(page, "실습");
  await button(page, "채점").tap();
  await tab(page, "조작");
  await page.getByText("값을 정확히 맞추기").tap().catch(() => {});
  await expect(value).toHaveText(given!, { timeout: 2000 });
  await expect(value).toHaveText(left!, { timeout: 20_000 });
});
