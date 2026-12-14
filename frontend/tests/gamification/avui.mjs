// Run against the normal app (real daily limit) backed by a disposable database.
// From the repo root: node frontend/tests/gamification/avui.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const browser = await chromium.launch({
  args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" }),
});

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const target = (id) => page.getByTestId(id);
  const url = (path) => `${origin}/api/v1${path}`;
  const json = async (response) => {
    assert(response.ok(), `${response.url()} ha respost amb HTTP ${response.status()}`);
    return response.json();
  };
  // The assistant only shows when the server can transcribe.
  await page.route(url("/assistant"), (route) => route.fulfill({ json: { transcription: true, max_seconds: 60 } }));

  const alias = `DEMO-${randomUUID().slice(0, 8).toUpperCase()}`;
  await json(await context.request.post(url("/auth/register"), { data: { alias, name: "Compte fictici", password: randomUUID() } }));
  await json(await context.request.put(url("/consents"), { data: { health: true, weather: false, research: false } }));
  const { today } = await json(await context.request.put(url("/profile"), { data: { complete: true, timezone: "Europe/Madrid", disease: "ms" } }));

  await page.goto(origin);
  await target("welcome-resume").click();
  const flame = target("today-streak");
  await page.getByRole("img", { name: "Ratxa: 0 dies seguits amb registre" }).waitFor();
  assert.equal(await flame.innerText(), "0");

  for (const width of [320, 390, 800]) {
    await page.setViewportSize({ width, height: 844 });
    const box = await flame.boundingBox();
    const toggle = await target("reading-toggle").boundingBox();
    const header = await page.locator(".topbar-inner").boundingBox();
    const logo = await page.locator(".topbar-logo").boundingBox();
    assert(box.x > header.x + header.width / 2 && box.y < 56, `La flama no és a la capçalera a la dreta a ${width} px`);
    assert(Math.abs(header.x + header.width - box.x - box.width - 12) <= 1, `La flama no és al marge dret a ${width} px`);
    assert(Math.abs(logo.x + logo.width / 2 - header.x - header.width / 2) <= 1, `El logotip no és al centre a ${width} px`);
    assert(toggle.width >= 44 && toggle.height >= 44);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Desbordament a ${width} px`);
    await page.getByRole("button", { name: "Mode accessible" }).waitFor();
    if (process.env.DEMA_AVUI_SCREENSHOT) await page.screenshot({ path: `${process.env.DEMA_AVUI_SCREENSHOT}-${width}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  console.log("✓ Ratxa a la capçalera comuna, a la dreta, accessible i sense desbordament");

  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  await json(await context.request.put(url(`/daily/${yesterday.toISOString().slice(0, 10)}`), { data: { usual: true } }));
  await page.reload();
  await page.getByRole("img", { name: "Ratxa: 1 dia seguit amb registre" }).waitFor();

  await target("voice-open").click();
  await target("voice-sheet").waitFor();
  for (const tab of ["diari", "informes", "contacte", "comunitat", "costs", "progress", "perfil"]) {
    if (["diari", "informes", "contacte", "perfil"].includes(tab)) await target("nav-menu").click();
    await target(`nav-${tab}`).click();
    await target("today-streak").waitFor();
    assert.equal(await target("voice-open").count(), 0, `Assistent visible a ${tab}`);
    assert.equal(await target("voice-sheet").count(), 0, `Assistent obert a ${tab}`);
  }
  await target("nav-avui").click();
  await target("voice-open").waitFor();
  // Obrir el menú lateral també tanca l'assistent.
  await target("voice-open").click();
  await target("voice-sheet").waitFor();
  await target("nav-menu").click();
  await target("voice-sheet").waitFor({ state: "detached" });
  await page.keyboard.press("Escape");
  assert.equal(await target("voice-sheet").count(), 0, "L'assistent s'ha de tancar en sortir");
  console.log("✓ Assistent només a Avui i tancat en sortir");

  const { daily } = await json(await context.request.get(url("/games/overview")));
  const free = ["runner", "timer", "tap"].find(game => game !== daily);
  const start = (game = daily) => context.request.post(url("/games/attempts"), { data: { game } });
  await json(await start());
  assert.equal((await start()).status(), 429);
  await json(await context.request.put(url(`/daily/${today}`), { data: { usual: true } }));
  await json(await start());
  assert.equal((await start()).status(), 429);
  // The other games have no limit.
  for (let round = 0; round < 3; round += 1) await json(await start(free));
  await page.reload();
  await page.getByRole("img", { name: "Ratxa: 2 dies seguits amb registre" }).waitFor();
  await target("nav-progress").click();
  await target("attempts").getByText("No et queden intents per al joc diari").waitFor();
  await target(`play-${daily}`).click();
  await target("attempt-none").waitFor();
  assert.equal(await target("attempt-start").count(), 0);
  await page.getByRole("button", { name: "Torna" }).click();
  await target(`play-${free}`).click();
  await page.getByText("Joc lliure: hi pots jugar tantes vegades com vulguis.").waitFor();
  await target("attempt-start").waitFor();
  await page.getByRole("button", { name: "Torna" }).click();
  await page.getByRole("button", { name: "Puntuacions" }).click();
  await page.getByText("Hi participes com a").waitFor();
  assert.equal(await page.getByRole("button", { name: /(Participa en|Surt del) rànquing/ }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("✓ Dues partides del joc diari com a màxim després de recarregar, jocs lliures sense límit i rànquing automàtic sense botó");
} finally {
  await browser.close();
}
