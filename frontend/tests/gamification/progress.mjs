// Run against the local app backed by a disposable database.
// From the repo root: node frontend/tests/gamification/progress.mjs
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chromium, request } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const browser = await chromium.launch(process.env.CHROMIUM_PATH
  ? { executablePath: process.env.CHROMIUM_PATH }
  : { channel: "chrome" });

try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    timezoneId: "Etc/GMT+12",
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const target = (id) => page.getByTestId(id);
  const apiUrl = (path) => `${origin}/api/v1${path}`;

  async function json(response) {
    assert(response.ok(), `${response.url()} ha respost amb HTTP ${response.status()}`);
    return response.json();
  }

  async function createAccount(client) {
    const alias = `DEMO-${randomUUID().slice(0, 8).toUpperCase()}`;
    const password = randomUUID();
    await json(await client.post(apiUrl("/auth/register"), { data: { alias, name: "Compte fictici", password } }));
    await json(await client.put(apiUrl("/consents"), { data: { health: true, weather: false, research: false } }));
    const session = await json(await client.put(apiUrl("/profile"), { data: { complete: true, timezone: "Pacific/Kiritimati", disease: "ms" } }));
    return { session, alias, password };
  }

  async function assertJournal() {
    const journal = await json(await context.request.get(apiUrl("/daily")));
    const total = journal.entries.filter((entry) => entry.complete).length;
    for (const [id, value] of [["current", journal.streak.current], ["best", journal.streak.best], ["total", total]]) {
      await target(`progress-${id}`).filter({ hasText: new RegExp(`^${value}\\s`) }).waitFor();
    }
    return journal;
  }

  async function assertLayout(width) {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const navigation = page.getByRole("navigation", { name: "Seccions" });
    assert.equal(await navigation.getByRole("button").count(), 4);
    for (const [tab, name] of [["avui", "Avui"], ["progress", "Progrés"], ["costs", "Cost ocult"], ["comunitat", "Comunitat"]]) {
      const button = navigation.getByRole("button", { name, exact: true });
      const box = await button.boundingBox();
      assert(box && box.width >= 44 && box.height >= 44 && box.x >= 0 && box.x + box.width <= width, `Mida de ${name} a ${width} px`);
      await button.click();
      assert.equal(await target(`nav-${tab}`).getAttribute("aria-current"), "page");
    }
    await target("nav-avui").focus();
    await page.keyboard.press("Tab");
    assert(await target("nav-progress").evaluate((button) => {
      const style = getComputedStyle(button);
      return button === document.activeElement && button.matches(":focus-visible") && style.outlineStyle !== "none";
    }));
    await page.keyboard.press("Enter");
    await page.getByRole("heading", { name: "Progrés", exact: true }).waitFor();
    await target("progress-total").waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }

  const { session: first } = await createAccount(context.request);
  await page.goto(origin);
  await target("welcome-resume").click();
  await target("nav-progress").click();
  await target("progress-empty").waitFor();
  await assertJournal();
  const browserDay = await page.evaluate(() => new Intl.DateTimeFormat("sv-SE").format(new Date()));
  assert.notEqual(first.today, browserDay);
  console.log("✓ Compte buit i data de la zona horària del perfil");

  // Use three nonconsecutive dates so the accumulated milestone and the streak differ.
  for (const [daysAgo, data, complete] of [
    [6, { usual: true }, true], [3, { usual: true }, true], [0, { values: { fatigue: 0 } }, false],
  ]) {
    const date = new Date(`${first.today}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() - daysAgo);
    const saved = await json(await context.request.put(apiUrl(`/daily/${date.toISOString().slice(0, 10)}`), { data }));
    assert.equal(saved.complete, complete);
  }
  await page.reload();
  await target("nav-progress").click();
  await target("progress-today").filter({ hasText: /incomplet/i }).waitFor();
  await assertJournal();
  await target("progress-milestone-3").getByText("Pendent").waitFor();
  await target("nav-avui").click();
  await page.getByText("Avui estic com sempre", { exact: true }).click();
  const [saved] = await Promise.all([
    page.waitForResponse((response) => response.url() === apiUrl(`/daily/${first.today}`) && response.request().method() === "PUT"),
    target("checkin-save").click(),
  ]);
  assert.equal((await json(saved)).complete, true);
  await target("nav-progress").click();
  await target("progress-today").filter({ hasText: /d’avui complet/i }).waitFor();
  await target("progress-milestone-3").getByText("Assolida").waitFor();
  await target("progress-milestone-7").getByText("Pendent").waitFor();
  assert.deepEqual((await assertJournal()).streak, { current: 1, best: 1 });
  const bar = page.locator("#next-milestone");
  assert.equal(await bar.getAttribute("value"), "3");
  assert.equal(await bar.getAttribute("max"), "7");
  await page.reload();
  await target("nav-progress").click();
  await assertJournal();
  await target("progress-milestone-3").getByText("Assolida").waitFor();
  console.log("✓ Registre incomplet, desament des d’Avui, fita acumulada i recàrrega amb dades de l’API");

  await assertLayout(390);
  if (process.env.DEMA_PROGRESS_SCREENSHOT) await page.screenshot({ path: process.env.DEMA_PROGRESS_SCREENSHOT });
  await assertLayout(320);
  console.log("✓ Barra de quatre destinacions, focus de teclat i amplada a 390×844 i 320×844");

  await target("nav-costs").click();
  let release;
  const failure = new Promise((resolve) => { release = resolve; });
  await page.route(apiUrl("/daily"), async (route) => {
    await failure;
    await route.fulfill({ status: 500, json: { detail: "Error fictici" } });
  }, { times: 1 });
  await target("nav-progress").click();
  await page.getByRole("status").filter({ hasText: "Carregant el progrés…" }).waitFor();
  assert.equal(await target("progress-total").count(), 0);
  release();
  await page.getByRole("alert").getByRole("button", { name: "Torna-ho a provar" }).click();
  const firstJournal = await assertJournal();
  console.log("✓ Càrrega, error HTTP i reintent");

  await target("nav-costs").click();
  let releasePrevious;
  const previous = new Promise((resolve) => { releasePrevious = resolve; });
  await page.route(apiUrl("/daily"), async (route) => {
    await previous;
    await route.fulfill({ json: firstJournal });
  }, { times: 1 });
  try {
    await Promise.all([page.waitForRequest(apiUrl("/daily")), target("nav-progress").click()]);
    await page.getByRole("status").filter({ hasText: "Carregant el progrés…" }).waitFor();
    await target("nav-menu").click();
    await target("nav-perfil").click();
    const [updated] = await Promise.all([
      page.waitForResponse((response) => response.url() === apiUrl("/consents") && response.request().method() === "PUT"),
      target("profile-health-toggle").click(),
    ]);
    assert.equal((await json(updated)).consents.health, false);
    await target("nav-progress").waitFor({ state: "detached" });
    assert.equal((await context.request.get(apiUrl("/daily"))).status(), 403);
  } finally {
    releasePrevious();
  }
  assert.equal(await target("progress-total").count(), 0);
  await target("profile-logout").click();
  await target("welcome-demo").waitFor();
  assert.equal((await context.request.get(apiUrl("/auth/session"))).status(), 401);
  const setup = await request.newContext();
  try {
    const second = await createAccount(setup);
    assert.notEqual(second.session.user.id, first.user.id);
    await page.getByRole("button", { name: "Ja tinc compte" }).click();
    await page.getByLabel("Identificador").fill(second.alias);
    await page.getByLabel("Contrasenya").fill(second.password);
    await page.getByRole("button", { name: "Entra", exact: true }).click();
  } finally {
    await setup.dispose();
  }
  await target("nav-progress").click();
  await target("progress-empty").waitFor();
  assert.equal((await assertJournal()).entries.length, 0);
  console.log("✓ Revocació del consentiment, tancament de sessió i segon compte sense dades anteriors");
} finally {
  await browser.close();
}
