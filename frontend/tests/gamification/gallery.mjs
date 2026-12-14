import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH }
  : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(10000);
  const target = id => page.getByTestId(id);
  const button = name => page.getByRole("button", { name, exact: true });
  await page.goto(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000");
  await target("welcome-demo").click();
  await target("nav-progress").click();
  assert.equal(await page.locator(".game-gallery button").count(), 5);
  const featured = await target("play-daily").locator("strong").innerText();
  await target("play-daily").tap();
  await page.getByTestId("attempt-start").click();
  const dialog = page.getByRole("dialog");
  assert.equal(await dialog.locator("h2").innerText(), featured);
  assert.equal((await dialog.boundingBox()).width, 390);
  await button("Torna").tap();

  // Simulate losing the response after the server committed the score.
  await page.route("**/api/v1/games/scores", async route => {
    const saved = await route.fetch();
    assert(saved.ok());
    await route.fulfill({ status: 503, json: {} });
  }, { times: 1 });
  await target("play-runner").tap();
  await page.getByTestId("attempt-start").click();
  await button("Comença la cursa").tap();
  await target("game-result").getByRole("button", { name: "Torna-ho a provar" }).tap();
  const score = await dialog.locator(".game-total").textContent();
  await button("Veure el rànquing").tap();
  assert.equal(await page.locator(".my-score strong").textContent(), score);
  assert.equal(await page.locator(".score-history > div").count(), 1);
  await page.reload();
  await target("nav-progress").tap();
  await button("Puntuacions").tap();
  await page.getByLabel("Joc", { exact: true }).selectOption("runner");
  // Only today's game has a ranking for today; a free game shows the historic one directly.
  if (await button("Històric").count()) await button("Històric").tap();
  assert.equal(await page.locator(".personal-score strong").textContent(), score);
  assert.equal(await page.locator(".my-score strong").textContent(), score);
  assert.equal(await page.getByRole("button", { name: /rànquing$/ }).filter({ hasText: /Participa|Surt/ }).count(), 0);
  assert.equal(await page.locator(".personal-score strong").textContent(), score);
  assert.deepEqual(errors, []);
  console.log("✓ Joc diari, galeria, pantalla completa, reintent, rànquing i marques privades persistents");
} finally {
  await browser.close();
}
