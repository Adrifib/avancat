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
  const target = id => page.getByTestId(id);
  const button = name => page.getByRole("button", { name, exact: true });
  await page.goto(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
  await target("welcome-demo").click();
  await target("nav-progress").click();
  await target("play-timer").evaluate(element => element.scrollIntoView({ block: "center" }));
  await target("play-timer").tap();
  await page.getByTestId("attempt-start").click();
  const clockImage = () => target("timer").locator("canvas").evaluate(canvas => canvas.toDataURL());
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1200));
  await button("Comença").tap();
  await page.clock.runFor(2800);
  const visible = await clockImage();
  await page.clock.runFor(300);
  const hidden = await clockImage();
  assert(visible !== hidden);
  await page.clock.runFor(6900);
  assert(hidden === await clockImage());
  await button("Atura").tap();
  const score = page.locator(".game-total");
  assert.equal(await score.textContent(), "10000 punts");
  await button("Nova partida").tap();
  await page.getByTestId("attempt-start").click();
  await page.setViewportSize({width: 320, height: 700});
  await target("timer").getByText("Tranquil").tap();
  await button("Comença").focus();
  await page.keyboard.press("Space");
  await page.clock.runFor(4500);
  assert(hidden !== await clockImage());
  await page.clock.runFor(5250);
  await page.keyboard.press("Space");
  assert.equal(await score.textContent(), "9750 punts");
  await page.getByText("9,750 s · 0,250 s abans").waitFor();
  await button("Nova partida").tap();
  await page.getByTestId("attempt-start").click();
  await button("Comença").tap();
  await page.clock.runFor(10250);
  await button("Atura").tap();
  assert.equal(await score.textContent(), "9750 punts");
  await page.getByText("10,250 s · 0,250 s després").waitFor();
  await button("Veure el rànquing").tap();
  assert.equal(await page.locator(".personal-score strong").textContent(), "9750 punts");
  assert.deepEqual(errors, []);
  console.log("✓ Rellotge ocult, precisió, dos modes, teclat, tacte i rànquing");
} finally {
  await browser.close();
}
