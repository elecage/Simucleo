// Free wiring, waveforms and the debugger on the phone screen.
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const status = (page: Page) => page.getByTestId("bench-status");
const tab = (page: Page, name: string) => page.locator(".tab-row").getByRole("button", { name, exact: true }).tap();
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const wiring = (page: Page) => page.getByTestId("wiring");
const wires = (page: Page) => page.locator(".bench-circuit path[data-wire]");
const boardPin = (page: Page, name: string) => wiring(page).locator(".pin-group button").filter({ hasText: new RegExp(`^${name}(P[A-H]\\d+)?$`) }).tap();
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const led = (page: Page, id = "led1") => page.locator(`.bench-circuit [data-id="${id}"] [data-brightness]`).first();

async function open(page: Page, hash: string) {
  await page.goto(`/#${hash}`);
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
}

/** Tap a wire (where it runs `over` something), or a pin, in the circuit. */
async function tapWire(page: Page, id: string, over = ".bench-circuit svg") {
  const find = () => page.evaluate(([id, over]) => {
    const path = document.querySelector<SVGPathElement>(`.bench-circuit path[data-wire="${id}"]`)!;
    const box = document.querySelector(".bench-circuit svg")!.getBoundingClientRect();
    const on = document.querySelector(over)!.getBoundingClientRect();
    const m = path.getScreenCTM()!;
    const n = 60;
    const inside = Array.from({ length: n + 1 }, (_, i) => path.getPointAtLength((path.getTotalLength() * i) / n).matrixTransform(m)).filter(
      // (Not under the buttons in the lower right corner.)
      (q) => q.x > box.left + 5 && q.x < box.right - 5 && q.y > box.top + 5 && q.y < box.bottom - 3 && q.x > on.left && q.x < on.right && q.y > on.top && q.y < on.bottom && !(q.x > box.right - 150 && q.y > box.bottom - 60),
    );
    const q = inside[Math.floor(inside.length / 2)];
    return q && { x: q.x, y: q.y };
  }, [id, over]);
  // The view may still be on its way: until the wire stays where it is.
  let at: { x: number; y: number } | undefined;
  await expect(async () => {
    at = await find();
    await page.waitForTimeout(100);
    expect(at).toBeTruthy();
    expect(await find()).toEqual(at);
  }).toPass();
  await page.touchscreen.tap(at!.x, at!.y);
}
async function tapPin(page: Page, part: string, pin: string) {
  const at = page.locator(`.bench-circuit [data-pins="${part}"] [data-pin="${pin}"]`);
  const view = (await page.locator(".bench-circuit").boundingBox())!;
  // The view may still be on its way (the click of a tap comes after it): in sight, and at rest.
  let b = (await at.boundingBox())!;
  await expect(async () => {
    const was = b;
    await page.waitForTimeout(60);
    b = (await at.boundingBox())!;
    expect(Math.hypot(b.x - was.x, b.y - was.y)).toBeLessThan(0.5);
    expect(b.x > view.x && b.x < view.x + view.width && b.y > view.y && b.y < view.y + view.height).toBe(true);
  }).toPass({ timeout: 5000 });
  await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
}

test("a wire is deleted, put back, and drawn again hole by hole; the work is kept", async ({ page }) => {
  await open(page, "ex=lesson-led-on");
  await expect(led(page)).not.toHaveAttribute("data-brightness", "0.00");
  const count = await wires(page).count();
  await tab(page, "배선");
  await fits(page);
  await button(page, "고르기").tap();
  await button(page, "회로 전체 보기").tap();
  const orange = await page.locator('.bench-circuit path[data-wire][stroke="#fb8c00"]').getAttribute("data-wire");
  await tapWire(page, orange!);
  await expect(page.getByTestId("picked")).toContainText("D7 (PA8)");
  await button(page, "선 지우기").tap();
  await expect(wires(page)).toHaveCount(count - 1);
  await expect(led(page)).toHaveAttribute("data-brightness", "0.00");
  await button(page, "되돌리기").tap();
  await expect(wires(page)).toHaveCount(count);
  await expect(led(page)).not.toHaveAttribute("data-brightness", "0.00");
  await button(page, "다시 하기").tap();
  await expect(wires(page)).toHaveCount(count - 1);

  // By hand: near the hole, then with the arrows, then to the board.
  await button(page, "선 잇기").tap();
  await button(page, "회로 전체 보기").tap();
  await tapPin(page, "bb1", "f12");
  const aimed = page.getByTestId("aimed");
  await expect(aimed).toContainText("브레드보드");
  // The first tap has zoomed in: now it is hit exactly.
  await tapPin(page, "bb1", "g11");
  await expect(aimed).toContainText("브레드보드 g11");
  await aimed.getByRole("button", { name: "왼쪽" }).tap();
  await expect(aimed).toContainText("브레드보드 g10");
  await aimed.getByRole("button", { name: "오른쪽" }).tap();
  await expect(aimed).toContainText("브레드보드 g11");
  await fits(page);
  // Back to the row the resistor is in.
  const row = await page.evaluate(() => {
    const pins = [...document.querySelectorAll(".bench-circuit [data-pins]")].flatMap((g) => [...g.querySelectorAll("[data-pin]")].map((c) => ({ part: g.getAttribute("data-pins")!, pin: c.getAttribute("data-pin")!, b: c.getBoundingClientRect() })));
    const leg = pins.find((p) => p.part === "r1" && p.pin === "1")!;
    return pins.find((p) => p.part === "bb1" && Math.hypot(p.b.x - leg.b.x, p.b.y - leg.b.y) < 1)!.pin;
  });
  await tapPin(page, "bb1", row);
  await button(page, "여기서 선 시작").tap();
  await expect(wiring(page)).toContainText("시작");
  await boardPin(page, "D7");
  await expect(wiring(page)).toContainText("선을 꽂았습니다");
  await expect(wires(page)).toHaveCount(count);
  await expect(led(page)).not.toHaveAttribute("data-brightness", "0.00");

  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.getByTestId("restored")).toBeVisible();
  await expect(wires(page)).toHaveCount(count);
  await expect(led(page)).not.toHaveAttribute("data-brightness", "0.00");
});

test("a part is found, added, moved and deleted", async ({ page }) => {
  await open(page, "ex=hal-blinky");
  await tab(page, "배선");
  await button(page, "＋ 부품").tap();
  await page.getByRole("searchbox", { name: "부품 찾기" }).fill("저항");
  await page.getByTestId("part-list").getByRole("button", { name: "저항", exact: true }).tap();
  const picked = page.getByTestId("picked");
  await expect(picked).toContainText("저항");
  const part = page.locator('.bench-circuit [data-id^="resistor"]');
  const before = await part.getAttribute("transform");
  await picked.getByRole("button", { name: "오른쪽" }).tap();
  await expect(part).not.toHaveAttribute("transform", before!);
  await picked.getByRole("button", { name: "왼쪽" }).tap();
  await expect(part).toHaveAttribute("transform", before!);
  await picked.locator("input").fill("1000");
  await button(page, "부품 지우기").tap();
  await expect(part).toHaveCount(0);
  await button(page, "되돌리기").tap();
  await expect(part).toHaveCount(1);
});

test("the broken button lesson is mended by moving wire ends, and passes", async ({ page }) => {
  await page.goto("/");
  await button(page, "실습").tap();
  await page.locator("[data-lesson=button-poll]").tap();
  await expect(status(page)).toContainText("×", { timeout: 15_000 });
  await tab(page, "배선");
  /** Unplug the end of a wire and put it on a board pin. */
  const move = async (id: string, end: string, to: string) => {
    await button(page, "고르기").tap();
    await button(page, "회로 전체 보기").tap();
    await tapWire(page, id);
    await page.getByTestId("picked").locator(".wiring-do button", { hasText: end }).tap();
    await boardPin(page, to);
    await expect(wiring(page)).toContainText("옮겨 꽂았습니다");
  };
  // The button's other side to GND; the LED the right way round.
  await move("w5", "3V3", "GND");
  // Black, as a new wire to ground is.
  await expect(page.locator('.bench-circuit path[data-wire="w5"]').first()).toHaveAttribute("stroke", "#212121");
  // Another tap there takes the breadboard under the wire, one more the wire again.
  await button(page, "회로 전체 보기").tap();
  for (const what of ["선 지우기", "부품 지우기", "선 지우기", "부품 지우기"]) {
    await tapWire(page, "w3", '.bench-circuit [data-id="bb1"]');
    await expect(button(page, what)).toBeVisible();
  }
  await move("w3", "D7", "GND");
  await move("w1", "아래쪽 − 줄", "D7");
  await expect(page.locator('.bench-circuit path[data-wire="w1"]').first()).not.toHaveAttribute("stroke", "#212121");
  await tab(page, "실습");
  const panel = page.getByRole("complementary", { name: "실습" });
  await panel.getByRole("button", { name: "채점", exact: true }).tap();
  await expect(page.getByTestId("lesson-complete")).toBeVisible({ timeout: 20_000 });
});

test("a lesson's wires can be placed by hand instead of picked, and that is kept", async ({ page }) => {
  await open(page, "lesson=led-on");
  const count = await wires(page).count();
  await tab(page, "선 꽂기 2");
  await button(page, "직접 배선하기").tap();
  await page.getByRole("alertdialog").getByRole("button", { name: "직접 배선하기" }).tap();
  await expect(wiring(page)).toBeVisible();
  await expect(wires(page)).toHaveCount(count);
  await expect(button(page, "되돌리기")).toBeDisabled();
  await wiring(page).locator("summary", { hasText: "보드 핀에서 고르기" }).tap();
  await boardPin(page, "D7");
  await boardPin(page, "D8");
  await expect(wires(page)).toHaveCount(count + 1);
  await page.waitForTimeout(800);
  await page.reload();
  await expect(status(page)).toContainText("×");
  await expect(wires(page)).toHaveCount(count + 1);
  await expect(page.locator(".tab-row").getByRole("button", { name: /선 꽂기/ })).toHaveCount(0);
});

test("the waveform tab measures the pin just added and decodes the UART", async ({ page }) => {
  await open(page, "lesson=scope-measure");
  await tab(page, "파형");
  await page.getByLabel("프로브 핀 추가").selectOption("PB4");
  await expect(async () => {
    expect(Number(await page.getByTestId("scope-freq").getAttribute("data-hz"))).toBeCloseTo(2000, -2);
    expect(Number(await page.getByTestId("scope-duty").getAttribute("data-duty"))).toBeCloseTo(0.25, 1);
  }).toPass({ timeout: 10_000 });
  await fits(page);
  const div = page.getByLabel("시간/눈금");
  const before = await div.inputValue();
  await button(page, "시간 축 확대").tap();
  expect(await div.inputValue()).not.toBe(before);

  await button(page, "디코더").tap();
  await page.getByLabel("디코더 추가").selectOption("uart");
  await page.getByLabel("UART TX/RX").selectOption("PA9");
  await page.getByLabel("UART 보드레이트").fill("9600");
  await page.getByLabel("표시 형식").selectOption("ascii");
  await expect(page.getByLabel("트리거 소스")).toBeHidden();
  await button(page, "트리거").tap();
  await expect(page.getByLabel("트리거 소스")).toBeVisible();
  await page.getByLabel("트리거 소스").selectOption("PA9");
  await page.getByLabel("트리거 에지").selectOption("falling");
  await page.getByLabel("시간/눈금").selectOption({ label: "2 ms/div" });
  await expect(page.locator(".decode-table").first()).toContainText(/[A-Z]/, { timeout: 10_000 });
  await fits(page);
});

test("the debugger stops at a tapped line, shows and changes values, and says so on another tab", async ({ page }) => {
  await open(page, "lesson=debugger");
  await tab(page, "디버그");
  const line = page.locator(".src-line", { hasText: "sum += samples[i];" });
  await line.locator(".gutter").tap();
  await expect(page.getByTestId("debug-status")).toContainText("중단점");
  await expect(line).toHaveClass(/here/);
  const sum = page.getByTestId("locals").locator('[data-var="sum"]');
  await expect(sum).toHaveText("0");
  await fits(page);
  // One tap edits.
  await sum.tap();
  await page.getByLabel("sum 값").fill("200");
  await page.getByLabel("sum 값").press("Enter");
  await expect(sum).toHaveText("200");
  await button(page, "⤼ 한 줄").tap();
  await expect(page.getByTestId("debug-status")).toContainText("스텝");

  await page.getByRole("group", { name: "디버그 정보" }).getByRole("button", { name: "감시식" }).tap();
  await page.getByRole("textbox", { name: "감시식" }).fill("samples[i]");
  await page.getByTestId("watches").locator("..").getByRole("button", { name: "추가" }).first().tap();
  await expect(page.getByTestId("watches").locator(".var-value")).toBeVisible();

  // Running on, it stops again while the console is looked at.
  await tab(page, "콘솔");
  await button(page, "▶ 실행").tap();
  await expect(page.getByTestId("stopped-at")).toBeVisible();
  await button(page, "디버그 보기").tap();
  await expect(line).toHaveClass(/here/);
  await page.getByRole("group", { name: "디버그 정보" }).getByRole("button", { name: "중단점" }).tap();
  await page.getByTestId("breakpoints").getByRole("button").tap();
  await button(page, "▶ 계속").tap();
  await expect(status(page)).toContainText("×");
});

test("grading runs past a breakpoint left behind, which stays", async ({ page }) => {
  await open(page, "lesson=debugger");
  await tab(page, "디버그");
  const line = page.locator(".src-line", { hasText: "sum += samples[i];" });
  await line.locator(".gutter").tap();
  await expect(line).toHaveClass(/here/);
  await tab(page, "실습");
  const panel = page.getByRole("complementary", { name: "실습" });
  await panel.getByRole("button", { name: "채점", exact: true }).tap();
  await expect(panel.getByRole("button", { name: "채점", exact: true })).toBeHidden();
  await expect(panel.getByRole("button", { name: "채점", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("lesson-complete")).toHaveCount(0);
  await tab(page, "디버그");
  await page.locator(".bench > header").getByRole("button", { name: "▶ 실행" }).tap();
  await expect(line).toHaveClass(/here/);
  await expect(line.locator(".gutter")).toHaveClass(/bp/);
});

test("on a low screen a button works while the keyboard is up; lying down, the wiring has the height", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 377 });
  await open(page, "ex=hal-blinky");
  await tab(page, "배선");
  await button(page, "＋ 부품").tap();
  await page.getByRole("searchbox", { name: "부품 찾기" }).tap();
  await page.keyboard.type("led");
  await expect(page.locator(".bench-circuit")).toBeHidden();
  const at = (await page.getByTestId("part-list").getByRole("button", { name: "LED 5mm", exact: true }).boundingBox())!;
  await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
  await expect(page.getByTestId("picked")).toContainText("LED");
  await expect(page.locator(".bench-circuit")).toBeVisible();

  await page.setViewportSize({ width: 839, height: 412 });
  for (const part of [".bench-circuit", ".bench-panel"]) expect((await page.locator(part).boundingBox())!.height).toBeGreaterThan(300);
  await fits(page);
});
