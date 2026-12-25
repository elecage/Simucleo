// The schematic, the inside of the board, the user's own circuits and
// lessons, and the configuration tool on the phone screen.
import { readFileSync } from "node:fs";
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const status = (page: Page) => page.getByTestId("bench-status");
const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const chip = (page: Page, name: string) => page.locator(".inside > .chips").getByRole("button", { name, exact: true }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

async function open(page: Page, hash: string) {
  await page.goto(`/#${hash}`);
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
}
async function mine(page: Page) {
  await page.goto("/");
  await button(page, "내 것").tap();
  await expect(page.getByTestId("mine")).toBeVisible();
}
const file = (name: string, content: unknown) => ({ name, mimeType: "application/json", buffer: Buffer.from(typeof content === "string" ? content : JSON.stringify(content)) });

test("the schematic is looked at, zoomed with two fingers, and a part of it operated", async ({ page }) => {
  await open(page, "ex=app-keypad-lock");
  await button(page, "회로도").tap();
  const drawing = page.locator(".bench-circuit svg.schematic");
  await expect(drawing.locator('[data-part="kp"]')).toBeVisible();
  await fits(page);
  const net = drawing.locator("[data-net]:not(.supply)", { has: page.locator(".net-text") }).first();
  const name = await net.getAttribute("data-net");
  await net.tap();
  await expect(page.getByTestId("net-info")).toContainText(`${name}:`);
  // Two fingers apart: larger, and nothing is wired or lost by it.
  const width = async () => (await drawing.boundingBox())!.width;
  const before = await width();
  const box = (await page.locator(".schematic-scroll").boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  const at = (d: number) => [-d, d].map((x, id) => ({ id, x: box.x + box.width / 2 + x, y: box.y + box.height / 2 }));
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(40) });
  for (const d of [50, 65, 80]) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(d) });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(width).toBeGreaterThan(before * 1.6);
  await button(page, "회로 전체 보기").tap();
  // All of it, where at first it was no smaller than can be read.
  await expect.poll(async () => (await width()) <= page.viewportSize()!.width + 1).toBe(true);
  await button(page, "브레드보드").tap();
  await expect(drawing).toHaveCount(0);
});

test("inside the board: RTOS tasks, registers, an SFR written by hand, memory", async ({ page }) => {
  await open(page, "ex=freertos-two-tasks");
  await expect(page.locator(".tip-go")).toHaveText("보드 속 탭");
  await tab(page, "보드 속");
  await expect(page.getByTestId("task-state-Blink")).toBeVisible();
  await fits(page);
  await chip(page, "레지스터");
  await expect(page.locator(".registers")).toContainText("84.0 MHz");
  await chip(page, "메모리");
  await button(page, "플래시").tap();
  // The vector table: the stack pointer at the end of the RAM.
  await expect(page.locator(".memory tbody tr").first()).toContainText("0x08000000");
  await expect(page.locator(".memory tbody tr").first()).toContainText("20");
  await fits(page);
  await chip(page, "SFR");
  await page.getByTestId("sfr-search").fill("GPIOA.MODER");
  await expect(page.locator('[data-key="GPIOA.MODER"]').first()).toHaveAttribute("data-value", /^0x/);
  await fits(page);
  await page.getByTestId("sfr-search").fill("GPIOA.OSPEEDR");
  const speed = page.locator('[data-key="GPIOA.OSPEEDR"]').first();
  await speed.getByTestId("sfr-value").tap();
  await speed.getByTestId("sfr-input").fill("0x0C000003");
  await speed.getByTestId("sfr-input").press("Enter");
  await expect(speed).toHaveAttribute("data-value", "0x0C000003");
  await chip(page, "FLASH");
  await expect(page.getByTestId("flash-sector")).toHaveCount(8);
  await fits(page);
});

test("the SWV example is done on the phone: the trace goes on behind another tab", async ({ page }) => {
  await open(page, "ex=hal-swv-trace");
  await tab(page, "보드 속");
  await page.getByTestId("swv-on").tap();
  await expect(page.getByTestId("swv-itm")).toContainText("wave");
  const count = async () => (await page.getByTestId("swv-itm").textContent())!.length;
  const before = await count();
  await tab(page, "콘솔");
  await page.waitForTimeout(700);
  await tab(page, "보드 속");
  expect(await count()).toBeGreaterThan(before);
  await fits(page);
});

test("a new circuit is wired, named, kept, and deleted", async ({ page }) => {
  await mine(page);
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "빈 회로로").tap();
  await expect(page.getByTestId("wiring")).toBeVisible();
  await button(page, "＋ 부품").tap();
  await page.getByRole("checkbox").uncheck();
  await button(page, "LED 5mm").tap();
  await expect(page.locator('.bench-circuit [data-id^="led"]').first()).toBeVisible();
  await button(page, "회로 메뉴").tap();
  await page.getByLabel("회로 이름").fill("내 전등");
  await button(page, "닫기").tap();
  await expect(page.locator(".bench-title")).toHaveText("내 전등");
  await button(page, "예제 목록으로").tap();
  await expect(page.locator("[data-mine]")).toContainText("내 전등");
  await page.reload();
  await page.locator("[data-mine]").tap();
  await expect(page.locator('.bench-circuit [data-id^="led"]').first()).toBeVisible();
  // Firmware of one's own: runs at once, and is kept with the circuit.
  await button(page, "회로 메뉴").tap();
  await page.getByTestId("elf-input").setInputFiles(new URL("../public/examples/hal-blinky.elf", import.meta.url).pathname);
  await expect(status(page)).toContainText("×");
  await page.waitForTimeout(700);
  await page.reload();
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await button(page, "회로 메뉴").tap();
  await button(page, "회로 지우기").tap();
  await button(page, "지우기").tap();
  await expect(page.getByTestId("mine")).toBeVisible();
  await expect(page.locator("[data-mine]")).toHaveCount(0);
});

test("an example copied to one's own runs, and is saved as a file that opens again", async ({ page }) => {
  await open(page, "ex=lesson-led-on");
  await button(page, "회로 메뉴").tap();
  await button(page, "📋 내 회로로 복사").tap();
  await expect(page).toHaveURL(/#my=/);
  await expect(status(page)).toContainText("×");
  await page.reload();
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await button(page, "회로 메뉴").tap();
  const saved = page.waitForEvent("download");
  await button(page, "💾 파일로 저장").tap();
  const text = readFileSync(await (await saved).path(), "utf8");
  await button(page, "회로 메뉴").tap();
  await button(page, "🔗 링크·QR로 공유").tap();
  await expect(page.getByTestId("share-link")).toHaveValue(/#/);
  await fits(page);
  await button(page, "공유 닫기").tap();
  await mine(page);
  await page.getByTestId("file-input").setInputFiles(file("copy.simucleo.json", text));
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await button(page, "예제 목록으로").tap();
  await expect(page.locator("[data-mine]")).toHaveCount(2);
  await page.getByTestId("file-input").setInputFiles(file("photo.jpg", "not a project"));
  await expect(page.getByRole("alert")).toContainText("photo.jpg");
});

test("a teacher's lesson file is opened, done and removed", async ({ page }) => {
  const lesson = JSON.parse(readFileSync(new URL("../lessons/01-led-blink.json", import.meta.url), "utf8"));
  await mine(page);
  await page.getByTestId("file-input").setInputFiles(file("same.json", lesson));
  await expect(page.getByRole("alert")).toContainText("기본 실습과 같습니다");
  await page.getByTestId("file-input").setInputFiles(file("mine.json", { ...lesson, id: "our-led", title: "우리 반 LED" }));
  const card = page.locator('[data-lesson="our-led"]');
  await expect(card).toContainText("우리 반 LED");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await card.tap();
  await expect(page).toHaveURL(/#lesson=our-led/);
  await expect(button(page, /채점/).first()).toBeVisible();
  await page.reload();
  await expect(page.locator(".bench-title")).toHaveText("우리 반 LED");
  await button(page, "예제 목록으로").tap();
  await button(page, "지우기").tap();
  await button(page, "지우기").last().tap();
  await expect(card).toHaveCount(0);
});

test("the configuration tool makes a project on the phone, and changes it", async ({ page }) => {
  await mine(page);
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "빈 회로로").tap();
  await tab(page, "코드");
  await page.getByTestId("new-cube").tap();
  const panel = page.getByTestId("config-panel");
  await panel.getByLabel("핀 찾기").fill("D7");
  await expect(panel.locator("[data-row]")).toHaveCount(1);
  await panel.getByLabel("PA8 신호", { exact: true }).selectOption("GPIO_Output");
  for (const name of ["클럭", "주변장치", "코드 생성"]) {
    await panel.getByRole("tab", { name }).tap();
    await fits(page);
  }
  await page.getByTestId("generate").tap();
  await expect(panel).toHaveCount(0);
  await expect(page.getByTestId("build-status")).toContainText("코드를 만들었습니다");
  await expect(page.getByTestId("code-editor")).toContainText("USER CODE BEGIN");
  // Kept, and the tool goes on from it; leaving a change asks on the page.
  await page.waitForTimeout(700);
  await page.reload();
  await tab(page, "코드");
  await button(page, "⚙ 설정").tap();
  await panel.getByLabel("핀 찾기").fill("PA8");
  await expect(panel.getByLabel("PA8 신호", { exact: true })).toHaveValue("GPIO_Output");
  await panel.getByLabel("PA8 신호", { exact: true }).selectOption("");
  await button(page, "설정 도구 닫기").tap();
  await button(page, "취소").tap();
  await expect(panel).toBeVisible();
  // So does the phone's "back", whose second press is a "no".
  await page.goBack();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await page.waitForTimeout(100);
  await page.goBack();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(panel).toBeVisible();
  await button(page, "설정 도구 닫기").tap();
  await button(page, "버리고 닫기").tap();
  await expect(panel).toHaveCount(0);
});

/** The centre of a pin end in the schematic. */
const end = (page: Page, key: string) => ({
  async tap() {
    const b = (await page.locator(`.bench-circuit [data-end="${key}"] .pin-hit`).boundingBox())!;
    await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
  },
});

test("the schematic is wired by tapping one pin end and then another, and taken apart", async ({ page }) => {
  await mine(page);
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await page.locator('[data-kind="led-5mm"] .name').tap();
  await expect(page.getByTestId("new-pins")).toContainText("D7");
  await button(page, "만들기").tap();
  await tab(page, "배선");
  await button(page, "회로도").tap();
  // Another part, without wires, joined pin by pin.
  await button(page, "＋ 부품").tap();
  await page.getByRole("checkbox").uncheck();
  await button(page, "수동 부저").tap();
  const buzzer = (await page.locator('.bench-circuit [data-part^="buzzer"]').getAttribute("data-part"))!;
  await button(page, "회로 전체 보기").tap();
  await end(page, `${buzzer}|-`).tap();
  await expect(page.getByTestId("wire-from")).toContainText("수동 부저");
  await page.locator(".board-pins").getByRole("button", { name: "GND", exact: true }).tap();
  await expect(page.locator(".wiring-said")).toContainText("선을 꽂았습니다");
  await end(page, `${buzzer}|+`).tap();
  await page.locator(".board-pins").getByRole("button", { name: /^D3/ }).tap();
  await expect(page.locator(`.bench-circuit [data-part="${buzzer}"] [data-net]`)).toHaveCount(2);
  // Pin end to pin end: the buzzer's + is on that net already.
  await end(page, `${buzzer}|+`).tap();
  await expect(page.getByTestId("wire-from")).toContainText("D3");
  await button(page, "연결 끊기").tap();
  await expect(page.locator(".wiring-said")).toContainText("선 1개를 뺐습니다");
  await expect(page.locator(`.bench-circuit [data-part="${buzzer}"] [data-net]`)).toHaveCount(1);
  await button(page, "되돌리기").tap();
  await expect(page.locator(`.bench-circuit [data-part="${buzzer}"] [data-net]`)).toHaveCount(2);
  await fits(page);
});

test("a project made of chosen parts builds as it is, and grows by a part and its code", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "버튼 전등").tap();
  await fits(page);
  await button(page, "만들기").tap();
  await expect(page.locator(".bench-title")).toHaveText("버튼 전등");
  const code = page.getByTestId("code-editor");
  await expect(code).toContainText("button_down(&button)");
  const build = async () => {
    await button(page, "▶ 빌드").tap();
    const get = button(page, "받고 빌드");
    if (await get.isVisible()) await get.tap();
    await expect(page.getByTestId("build-status")).toContainText("빌드 성공", { timeout: 60_000 });
  };
  await build();
  await expect(status(page)).toContainText("×");
  // One more part comes with its wires, and its code by a tap.
  await tab(page, "배선");
  await button(page, "＋ 부품").tap();
  await button(page, "수동 부저").tap();
  await expect(page.locator(".wiring-said")).toContainText("D3");
  await tab(page, "코드");
  await code.locator(".cm-line", { hasText: "pin_write(D7, on);" }).tap({ position: { x: 150, y: 8 } });
  await expect(page.getByTestId("line-bar")).toBeVisible();
  await button(page, "＋ 아래에").tap();
  await page.locator(".snippet-list").getByRole("button", { name: /누를 때마다 한 번/ }).tap();
  await button(page, "＋ 아래에").tap();
  await page.locator(".snippet-list").getByRole("button", { name: /삑/ }).tap();
  await expect(code).toContainText("beep(D3, 1000, 100);");
  await page.getByLabel(/번째 줄 고치기/).fill("beep(D3, 880, 50);");
  await expect(code).toContainText("beep(D3, 880, 50);");
  await page.getByLabel(/번째 줄 고치기/).press("Enter");
  await button(page, "줄 끄기 (주석)").tap();
  await expect(code).toContainText("// beep(D3, 880, 50);");
  await button(page, "줄 끄기 (주석)").tap();
  await fits(page);
  await build();
  // All of it is still there the next time.
  await page.waitForTimeout(700);
  await page.reload();
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await tab(page, "코드");
  await expect(code).toContainText("beep(D3, 880, 50);");
});

test("'back' closes what is on top, and nothing done is lost on the way out", async ({ page }) => {
  await page.goto("/");
  const dialog = page.getByRole("dialog");
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await button(page, "＋ 새 프로젝트 만들기").tap();
  await button(page, "버튼 전등").tap();
  await button(page, "만들기").tap();
  await expect(page.locator(".bench-title")).toHaveText("버튼 전등");
  // Closed on the page and opened again: still one "back" for it.
  await button(page, "＋ 조각").tap();
  await button(page, "닫기").tap();
  await button(page, "＋ 조각").tap();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("code-editor")).toBeVisible();
  // A file that is no firmware changes nothing.
  await page.getByRole("button", { name: "회로 메뉴" }).tap();
  await page.getByTestId("elf-input").setInputFiles({ name: "notes.elf", mimeType: "text/plain", buffer: Buffer.from("hello ".repeat(20)) });
  await expect(page.locator(".bench-alerts")).toContainText("ELF 파일이 아닙니다");
  // Closed on the page, then one "back": to the list. The change just made is kept.
  const code = page.getByTestId("code-editor");
  await code.locator(".cm-line", { hasText: "wait_ms(10);" }).tap({ position: { x: 60, y: 8 } });
  await page.getByLabel(/번째 줄 고치기/).fill("wait_ms(12);");
  // The keys that zoom the circuit do not, when they are typed.
  await button(page, "줄 고치기 닫기").tap();
  const width = async () => Math.round((await page.locator('.bench-circuit [data-id="nucleo"]').boundingBox())!.width);
  await page.waitForTimeout(400);
  const wide = await width();
  await button(page, "⌨ 편집").tap();
  await page.keyboard.type("/*__--*/");
  await button(page, "✓ 편집 끝").tap();
  await page.waitForTimeout(400);
  expect(await width()).toBe(wide);
  await page.getByRole("button", { name: "예제 목록으로" }).tap();
  await expect(page.locator(".bench")).toHaveCount(0);
  await page.locator("[data-mine]", { hasText: "버튼 전등" }).tap();
  await tab(page, "코드");
  await expect(code).toContainText("wait_ms(12);");
  await page.goBack();
  await expect(page.locator(".bench")).toHaveCount(0);
  await expect(button(page, "＋ 새 프로젝트 만들기")).toBeVisible();
});
