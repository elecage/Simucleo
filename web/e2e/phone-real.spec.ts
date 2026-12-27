// The phone screen: "실물 보드로 만들기" (parts, wires one at a time, the file
// for the board, what to look at when it fails), and the words' size sideways.
import { readFileSync } from "node:fs";
import { devices, expect, test, type Page } from "@playwright/test";

const { defaultBrowserType: _, ...pixel } = devices["Pixel 7"];
test.use({ ...pixel, locale: "ko-KR" });

const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: typeof name === "string" });
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const box = (page: Page) => page.getByRole("dialog", { name: "실물 보드로 만들기" });
const open = async (page: Page, example: string) => {
  await page.goto(`/#ex=${example}`);
  await expect(page.getByTestId("bench-status")).toContainText("×", { timeout: 20_000 });
};
const real = async (page: Page) => {
  await button(page, "회로 메뉴").tap();
  await button(page, "🔧 실물 보드로 만들기").tap();
  await expect(box(page)).toBeVisible();
};

/** How many steps of the open project are in storage (written after the tap). */
const kept = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const req = indexedDB.open("simucleo", 1);
        req.onsuccess = () => {
          const all = req.result.transaction("kv").objectStore("kv").openCursor();
          let n = 0;
          all.onsuccess = () => {
            const c = all.result;
            if (!c) return resolve(n);
            if (String(c.key).startsWith("phone-real:")) n = Math.max(n, (c.value as string[]).filter((k) => !k.startsWith("have:")).length);
            c.continue();
          };
        };
      }),
  );

test("the circuit is built on the table: parts, then wire after wire, going on where it was left", async ({ page }) => {
  await open(page, "hal-relay");
  await real(page);
  await expect(box(page).getByText("LED 5mm 노랑 × 1")).toBeVisible();
  await box(page).getByLabel(/^택트 스위치 × 1/).check();
  await fits(page);
  await button(page, "꽂으러 가기").tap();
  const step = page.getByTestId("real-step");
  await expect(step).toContainText("택트 스위치 꽂기");
  await expect(step).toContainText("왼쪽 위 다리 → 브레드보드 e6");
  // The real one is two holes wide, and its GND goes to the leg across from the signal's.
  await expect(step).toContainText("오른쪽 아래 다리 → 브레드보드 f8");
  await expect(box(page).getByText("USB와 전원을 빼 두세요")).toBeVisible();
  await button(page, "✓ 꽂았어요").tap();
  await expect(step).toContainText("LED 5mm 노랑 꽂기");
  await button(page, "✓ 꽂았어요").tap();
  await button(page, "✓ 꽂았어요").tap();
  await button(page, "✓ 놓았어요").tap();
  await expect(step).toContainText("검정 선");
  await expect(step).toContainText("브레드보드 j14");
  // The drawing goes to the wire's end, and holds only what is there by now.
  const drawing = page.getByTestId("real-drawing");
  await expect(drawing.locator(".wire")).toHaveCount(1);
  const view = await drawing.locator("svg.canvas").getAttribute("viewBox");
  await button(page, "다른 쪽 끝").tap();
  await expect.poll(() => drawing.locator("svg.canvas").getAttribute("viewBox")).not.toBe(view);
  await button(page, "✓ 꽂았어요").tap();
  // Left (once the step is in storage) and come back to, with the page loaded anew.
  await expect(step).toContainText("6 / 15");
  await expect.poll(() => kept(page)).toBeGreaterThanOrEqual(5);
  await page.reload();
  await expect(page.getByTestId("bench-status")).toContainText("×", { timeout: 20_000 });
  await real(page);
  await expect(box(page).getByText("15개 가운데 5개")).toBeVisible();
  await expect(step).toContainText("6 / 15");
  while (await step.isVisible()) await button(page, "✓ 꽂았어요").tap();
  await expect(page.getByTestId("real-looks").locator("[data-ok=false]")).toHaveCount(0);
  await expect(page.getByTestId("real-looks")).toContainText("전원과 GND가 바로 이어진 곳이 없습니다");
  await fits(page);
  await button(page, "프로그램 넣으러 가기").tap();
  await expect(button(page, "⬇ 보드에 넣을 파일(.bin) 만들기")).toBeVisible();
});

test("the program goes out as a .bin that begins with the vector table", async ({ page }) => {
  await page.addInitScript(() => void (navigator.canShare = () => false));
  await open(page, "hal-pwm-led");
  await real(page);
  await button(page, "넣기").tap();
  const [file] = await Promise.all([page.waitForEvent("download"), button(page, "⬇ 보드에 넣을 파일(.bin) 만들기").tap()]);
  const bin = readFileSync(await file.path());
  expect(bin.readUInt32LE(0) >>> 24).toBe(0x20);
  expect(bin.readUInt32LE(4) >>> 24).toBe(0x08);
  await expect(box(page).getByRole("status")).toContainText(/\.bin \(\d+\.\d KB\)을 만들었습니다/);
  await fits(page);
});

test("when it fails, one thing at a time is compared with the simulator", async ({ page }) => {
  await open(page, "hal-pwm-led");
  await real(page);
  await button(page, "안 될 때").tap();
  await button(page, "LED가 안 켜져요").tap();
  const guide = page.getByTestId("real-trouble");
  await expect(guide).toContainText("시뮬레이터에서는 되나요?");
  while (!(await page.getByTestId("real-compare").isVisible())) await button(page, "괜찮아요, 다음").tap();
  await expect(page.getByTestId("real-compare").locator("dd").first()).toHaveText(/.+/);
  await button(page, "여기가 문제였어요").tap();
  await expect(guide).toContainText("찾았군요!");
  await button(page, "아직 안 돼요").tap();
  await button(page, "다른 증상").tap();
  await button(page, "PC에 보드가 안 보여요").tap();
  await expect(guide).toContainText("LD3");
  await button(page, "닫기").tap();
  // It ran before, and runs again.
  await expect(button(page, "⏸ 일시정지")).toBeVisible();
});

/** Opened at once, with no other tab looked at: what is on which pin must be known all the same. */
test("the key's own pin is named, and its value follows the key", async ({ page }) => {
  await open(page, "app-queue-number");
  await real(page);
  await button(page, "안 될 때").tap();
  await button(page, "버튼을 눌러도 반응이 없어요").tap();
  await button(page, "괜찮아요, 다음").tap();
  const guide = page.getByTestId("real-trouble");
  await expect(guide).toContainText("택트 스위치 1: 시뮬레이터에서 누를 때 D4의 값");
  await expect(guide).not.toContainText("다른 부품을 거쳐");
  const row = page.getByTestId("real-compare").locator("dl > div").first();
  await expect(row.locator("dt")).toHaveText("D4");
  // Pressed for real: the level goes down and comes back.
  const hold = button(page, /누르고 있기/);
  const press = async () => {
    await expect(row.locator("dd")).toHaveText("High (약 3.3V)");
    await hold.dispatchEvent("pointerdown", { pointerId: 1, isPrimary: true });
    await expect(row.locator("dd")).toHaveText("Low (0V)");
    await hold.dispatchEvent("pointerup", { pointerId: 1, isPrimary: true });
    await expect(row.locator("dd")).toHaveText("High (약 3.3V)");
  };
  await press();
  await fits(page);
  // The simulator stops again when one goes on plugging in.
  await button(page, "꽂기").tap();
  await expect(box(page).getByTestId("real-step")).toBeVisible();
  await expect(button(page, "▶ 실행").first()).toBeAttached();
  for (const [name, pin] of [["hal-button-exti", "D2"], ["hal-relay", "D4"]]) {
    await open(page, name);
    await real(page);
    await button(page, "안 될 때").tap();
    await button(page, "버튼을 눌러도 반응이 없어요").tap();
    await button(page, "괜찮아요, 다음").tap();
    await expect(row.locator("dt")).toHaveText(pin);
    await press();
  }
});

/** "안 될 때" up to the part that is pressed or moved. */
const atKey = async (page: Page, example: string) => {
  await open(page, example);
  await real(page);
  await button(page, "안 될 때").tap();
  await button(page, "버튼을 눌러도 반응이 없어요").tap();
  await button(page, "괜찮아요, 다음").tap();
  const compare = page.getByTestId("real-compare");
  const value = (pin: string) => compare.locator("dl > div").filter({ has: page.locator("dt", { hasText: new RegExp(`^${pin}$`) }) }).locator("dd");
  /** Down on a spot of the part's drawing, as a finger is. */
  const down = async (spot: string) => {
    const at = compare.getByTestId("enlarged").locator(spot).first();
    await at.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const b = (await at.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    return b;
  };
  return { value, down };
};

test("a joystick's pins are voltages, and move with it", async ({ page }) => {
  for (const example of ["app-pan-tilt", "hal-joystick-oled", "lesson-joystick-servos"]) {
    const { value, down } = await atKey(page, example);
    await expect(page.locator(".real-try")).toContainText("움직일 때");
    for (const pin of ["A0", "A1"]) await expect(value(pin)).toHaveText(/^약 1\.[67] V$/);
    const b = await down('[data-drag="stick"]');
    await page.mouse.move(b.x + b.width * 2, b.y + b.height / 2, { steps: 4 });
    await expect(value("A0")).toHaveText("약 3.3 V");
    await page.mouse.up();
    await expect(value("A0")).toHaveText(/^약 1\.[67] V$/);
    await fits(page);
  }
});

test("a keypad and an encoder are worked where their pins are shown", async ({ page }) => {
  const pad = await atKey(page, "app-keypad-lock");
  await expect(pad.value("D9")).toHaveText("High (약 3.3V)");
  await pad.down('[data-action="key:A"]');
  await expect(pad.value("D9")).toHaveText("빠르게 바뀌는 중");
  await expect(pad.value("D8")).toHaveText("High (약 3.3V)");
  await expect(pad.value("D9")).toBeInViewport();
  await page.mouse.up();
  await expect(pad.value("D9")).toHaveText("High (약 3.3V)");
  await fits(page);

  const knob = await atKey(page, "app-kitchen-timer");
  await expect(page.locator(".real-try")).toContainText("돌리거나 누르는 동안만");
  for (const pin of ["D8", "D7"]) await expect(knob.value(pin)).toHaveText("High (약 3.3V)");
  await knob.down('[data-action="cw"]');
  await page.mouse.up();
  for (const pin of ["D8", "D7"]) await expect(knob.value(pin)).toHaveText(/ · 방금 바뀜$/, { timeout: 1000 });
  for (const pin of ["D8", "D7"]) await expect(knob.value(pin)).toHaveText("High (약 3.3V)");
  await knob.down('[data-action="press"]');
  await expect(knob.value("D4")).toContainText("Low (0V)");
  await page.mouse.up();
  await expect(knob.value("D4")).toHaveText("High (약 3.3V)");
});

test("a supply of its own: − first, a look, + last; moved wires one thing at a time", async ({ page }) => {
  test.setTimeout(60_000);
  await open(page, "app-robot-arm");
  await real(page);
  await button(page, "꽂으러 가기").tap();
  const step = page.getByTestId("real-step");
  const next = button(page, /^✓ (꽂|놓)았어요$/);
  while (!(await page.getByTestId("real-acts").isVisible())) await next.tap();
  await expect(page.getByTestId("real-acts").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("real-differs")).toContainText("그림은 원래 회로입니다");
  await fits(page);
  while (!(await step.textContent())!.includes("5V 전원의 −를 GND에 잇기")) await next.tap();
  await expect(step).toContainText("콘센트에서 뺀 채로");
  while ((await step.getAttribute("data-kind")) !== "check") await next.tap();
  await button(page, "✓ 확인했어요").tap();
  await expect(step.locator(".real-ends")).toContainText("5V 전원의 +");
  await expect(step.locator(".real-ends")).not.toContainText("보드의 5V");
  // The drawing marks the part's end only: the supply is not in it, and the board's 5V is not where this goes.
  const drawing = page.getByTestId("real-drawing");
  await expect(drawing.locator(".pin.marked")).toHaveCount(1);
  await expect(drawing.locator('.pin.marked[data-pin="5V"]')).toHaveCount(0);
  await expect(drawing.locator(".wire.selected")).toHaveCount(0);
  await expect(page.getByTestId("real-differs")).toContainText("5V 전원은 그림에 없습니다");
});

test("the battery's + comes after a look at it all, and a servo's pulses are no slow blink", async ({ page }) => {
  await open(page, "hal-stepper-a4988");
  await real(page);
  await button(page, "꽂으러 가기").tap();
  const step = page.getByTestId("real-step");
  while ((await step.getAttribute("data-kind")) !== "check") await button(page, /^✓ (꽂|놓)았어요$/).tap();
  await expect(step).toContainText("+ 선만 남았습니다");
  await fits(page);
  await button(page, "✓ 확인했어요").tap();
  await expect(step).toContainText("VMOT");
  await expect(step).toContainText("콘센트에서 뺀 채로");

  await open(page, "hal-servos-multi");
  await real(page);
  await button(page, "안 될 때").tap();
  await button(page, "모터나 릴레이가 안 움직여요").tap();
  while (!(await page.getByTestId("real-compare").isVisible())) await button(page, "괜찮아요, 다음").tap();
  await expect(page.getByTestId("real-compare").locator("dd").first()).toHaveText("빠르게 바뀌는 중", { timeout: 10_000 });
});

test("on short screens and with big letters the pin values never cover the buttons", async ({ page }) => {
  for (const [width, height, size] of [[740, 360, "1"], [390, 664, "1.4"]] as const) {
    await page.setViewportSize({ width, height });
    await open(page, "app-keypad-lock");
    await real(page);
    await button(page, "안 될 때").tap();
    await button(page, "버튼을 눌러도 반응이 없어요").tap();
    while (!(await page.getByTestId("real-compare").isVisible())) await button(page, "괜찮아요, 다음").tap();
    await page.evaluate((v) => document.documentElement.style.setProperty("--text-size", v), size);
    const covered = await page.locator(".real-do button").evaluateAll((all) =>
      all.filter((b) => {
        const r = b.getBoundingClientRect();
        return [0.1, 0.5, 0.9].some((x) => [0.2, 0.5, 0.8].some((y) => !b.contains(document.elementFromPoint(r.left + x * r.width, r.top + y * r.height))));
      }).map((b) => b.textContent),
    );
    expect(covered, `${width}×${height}, ${size}`).toEqual([]);
  }
});

test("an example's code that was changed and not built is told of", async ({ page }) => {
  await open(page, "hal-blinky");
  const old = box(page).getByText("이 파일에는 고치기 전의 프로그램이 들어갑니다");
  const code = page.getByRole("tab", { name: "코드" }).or(button(page, "코드")).first();
  await code.tap();
  await expect(page.locator(".cm-content")).toContainText("HAL_", { timeout: 20_000 });
  // Opened, but as it was.
  await real(page);
  await button(page, "넣기").tap();
  await expect(button(page, "⬇ 보드에 넣을 파일(.bin) 만들기")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(old).toHaveCount(0);
  await button(page, "닫기").tap();
  await button(page, "⌨ 편집").tap();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("/* mine */ ");
  await button(page, "✓ 편집 끝").tap();
  await real(page);
  await button(page, "넣기").tap();
  await expect(old).toBeVisible();
});

test("the grader presses the second switch where the lesson says so", async ({ page }) => {
  test.setTimeout(60_000);
  const { parts, wires } = JSON.parse(readFileSync(new URL("../examples/app-queue-number.simucleo.json", import.meta.url), "utf8"));
  const lesson = {
    id: "two-switches", title: "번호표", level: "입문", order: 1, goal: "두 스위치", start: { project: { parts, wires } }, firmware: { example: "app-queue-number.elf" },
    steps: [{ title: "부르기", text: "번호를 뽑고 부릅니다.", checks: [{ type: "console", pattern: "ticket 1" }, { type: "console", pattern: "number 1, please" }] }],
    grade: { ms: 4000, stimuli: [{ at: 1000, press: "tact-switch", ms: 150, part: "sw1" }, { at: 2000, press: "tact-switch", ms: 150, part: "sw2" }] },
  };
  await page.goto("/");
  await button(page, "내 것").tap();
  await page.getByTestId("file-input").setInputFiles({ name: "two.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(lesson)) });
  await page.locator('[data-lesson="two-switches"]').tap();
  await button(page, "채점").tap();
  await expect(page.locator(".lesson-check[data-status=pass]")).toHaveCount(2, { timeout: 30_000 });
});

test("held sideways with larger words, their size is changed without going through the whole list", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("phone.text", "1.4"));
  await page.setViewportSize({ width: 740, height: 340 });
  await page.goto("/");
  await expect(button(page, "글자 보통")).toBeInViewport();
  await fits(page);
});
