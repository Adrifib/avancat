import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH }
  : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.goto(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
  await page.getByTestId("welcome-demo").click();
  await page.getByTestId("nav-progress").click();
  await page.getByTestId("play-runner").click();
  await page.getByTestId("attempt-start").click();
  const game = page.getByTestId("runner");
  const button = name => game.getByRole("button", { name, exact: true });
  const distance = () => game.getByTestId("distance").textContent();
  await game.waitFor();
  await page.evaluate(() => document.fonts.ready);
  if (process.env.RUNNER_PREVIEW) await game.screenshot({path: process.env.RUNNER_PREVIEW});
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1200));
  await button("Comença la cursa").tap();
  await page.clock.runFor(1040);
  await game.locator("canvas").tap();
  await page.clock.runFor(850);
  assert(parseInt(await distance()) >= 28);
  await button("Posa en pausa").tap();
  const previous = await distance();
  await page.clock.runFor(2000);
  assert.equal(await distance(), previous);
  await button("Continua").click();
  await page.clock.runFor(2200);
  await page.getByTestId("game-result").getByText("Nova partida").click();
  await page.getByTestId("attempt-start").click();
  assert.match(await game.innerText(), /Rècord [1-9]/);
  await button("Tranquil").click();
  assert.equal(await distance(), "0 m");
  await button("Comença la cursa").click();
  await page.clock.runFor(1420);
  await page.keyboard.press("Space");
  await page.clock.runFor(1200);
  assert(parseInt(await distance()) >= 28);
  await page.keyboard.press("Escape");
  await button("Continua").waitFor();
  await page.setViewportSize({width: 320, height: 720});
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.deepEqual(errors, []);
  console.log("✓ Salt tàctil i amb espai, pausa, rècord, dos ritmes i amplada de 320 px");
} finally {
  await browser.close();
}
