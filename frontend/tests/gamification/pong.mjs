import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH }
  : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(7500);
  await page.goto(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
  await page.getByTestId("welcome-demo").click();
  await page.getByTestId("nav-progress").click();
  await page.getByTestId("play-pong").click();
  await page.getByTestId("attempt-start").click();
  const game = page.getByTestId("pong");
  const button = name => game.getByRole("button", { name, exact: true });
  const score = () => game.locator(".pong-score").innerText();
  await game.waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.PONG_PREVIEW) await game.screenshot({path: process.env.PONG_PREVIEW});

  // Exercise the real Web Audio clock before switching to virtual time.
  await page.evaluate(() => {
    window.kicks = [];
    const schedule = AudioParam.prototype.setValueAtTime;
    AudioParam.prototype.setValueAtTime = function (value, at) {
      if (value === 148) window.kicks.push(at);
      return schedule.call(this, value, at);
    };
  });
  await button("Comença el partit").tap();
  await page.waitForFunction(() => window.kicks.length >= 1);
  const result = page.getByTestId("game-result");
  await result.getByText(/Massa tard/).waitFor();
  await result.getByText("Nova partida").click();
  await page.getByTestId("attempt-start").click();
  await button("Música").click();
  assert.equal(await button("Música").getAttribute("aria-pressed"), "false");

  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1200));
  await button("Comença el partit").tap();
  await page.clock.runFor(2220);
  assert.equal(await button("Esquerra").getAttribute("data-active"), "true");
  await page.clock.runFor(340);
  let elapsed = 2560;
  let next = elapsed;
  for (let i = 0; i < 26; i++) {
    await page.clock.runFor(Math.round(next) - elapsed);
    elapsed = Math.round(next);
    const left = await button("Esquerra").getAttribute("data-active") === "true";
    await page.keyboard.press(left ? "ArrowLeft" : "ArrowRight");
    const bpm = Math.min(190, 104 + i * 4);
    assert.equal(await score(), `${100 * (i + 1)} pts · ${bpm} BPM`);
    next += 120000 / bpm;
  }
  await page.clock.runFor(Math.round(next) - elapsed);
  await button("Dreta").tap();
  await page.clock.runFor(40);
  assert.equal(await result.locator(".game-total").textContent(), "2600 punts");
  await result.getByText(/Costat incorrecte/).waitFor();
  await result.locator(".game-records").waitFor();
  assert.match(await result.locator(".game-records").innerText(), /2600 punts/);
  await result.getByText("Nova partida").click();
  await page.getByTestId("attempt-start").click();
  await page.setViewportSize({ width: 320, height: 720 });
  await game.getByText("Tranquil", { exact: false }).click();
  await button("Comença el partit").tap();
  await page.clock.runFor(3420);
  await button("Esquerra").tap();
  assert.equal(await score(), "60 pts · 84 BPM");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await button("Continua").waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("✓ Ping-pong: música, precisió, errors, pausa, final, dos tempos i 320 px");
} finally {
  await browser.close();
}
