import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH }
  : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 720 }, hasTouch: true });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
  await page.getByTestId("welcome-demo").click();
  await page.getByTestId("nav-progress").click();
  await page.getByTestId("play-music").click();
  await page.getByTestId("attempt-start").click();
  const game = page.getByTestId("music-game");
  const keys = game.locator(".music-keys button");
  await game.waitFor();
  assert.equal(await keys.count(), 8);
  const colors = await keys.evaluateAll(buttons => buttons.map(button => getComputedStyle(button).backgroundColor));
  assert.equal(new Set(colors).size, 8);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.evaluate(() => {
    window.tones = [];
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      window.tones.push(this.frequency.value);
      return start.apply(this, args);
    };
    Math.random = () => 0.25;
  });
  await game.getByText("Comença a jugar").tap();
  await game.locator('[data-lit="true"]').waitFor();
  await keys.first().dispatchEvent("click");
  await game.getByText("Et toca! · 0 de 1").waitFor();
  assert.equal(await page.evaluate(() => window.tones.length), 8);
  await keys.nth(2).tap();
  await game.getByText("Et toca! · 0 de 2").waitFor();
  assert.equal(await page.evaluate(() => window.tones.length), 32);
  await game.getByRole("button", { name: "So", exact: true }).tap();
  await game.getByText("Repeteix la seqüència").tap();
  await game.getByText("Et toca! · 0 de 2").waitFor();
  await keys.nth(2).tap();
  await keys.nth(2).tap();
  await game.getByText("Et toca! · 0 de 3").waitFor();
  await keys.first().tap();
  const result = page.getByTestId("game-result");
  await result.getByText("Tocava Mi.").waitFor();
  assert.equal(await result.locator(".game-total").textContent(), "2 punts");
  assert.equal(await page.evaluate(() => window.tones.length), 32);
  await result.getByText("Nova partida").tap();
  await page.getByTestId("attempt-start").click();
  await game.getByText("Comença a jugar").tap();
  await game.getByText("Et toca! · 0 de 1").waitFor();
  assert.match(await game.innerText(), /Millor marca\s*2/);
  // La partida s'acaba sola en superar la cinquena ronda.
  for (let round = 1; round <= 5; round++) {
    await game.getByText(`Et toca! · 0 de ${round}`).waitFor({ timeout: 10000 });
    for (let i = 0; i < round; i++) await keys.nth(2).tap();
  }
  await result.getByText("Has superat les 5 rondes!").waitFor();
  assert.equal(await result.locator(".game-total").textContent(), "5 punts");
  assert.deepEqual(errors, []);
  console.log("✓ Memòria musical, so, repeticions, puntuació, límit de 5 rondes i reinici a 320 px");
} finally {
  await browser.close();
}
