// Informes del pacient en EM i en una altra patologia: llistat, textos, descàrrega, errors i canvi d'usuari.
// From the repository root, install with npm --prefix frontend ci and build with
// npm --prefix frontend run build. Start the server with a fresh temporary
// DEMA_DB_PATH: python -m uvicorn backend.app:app --port 8000.
// Run node frontend/tests/reports-diseases.mjs.
// DEMA_E2E_URL defaults to http://127.0.0.1:8000 (backend serving the build).
// CHROMIUM_PATH optionally points to a Chromium executable; otherwise use Chrome.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const viewport = { width: 390, height: 844 };
const password = "contrasenya-de-prova-1";
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

const apiUrl = (path) => `${origin}/api/v1${path}`;
const isoDay = (day) => day.toISOString().slice(0, 10);

async function successful(response) {
  assert(response.ok(), `${response.url()} ha respost amb HTTP ${response.status()}: ${await response.text()}`);
  return response.status() === 204 ? null : response.json();
}

/** Pacient fictici amb una setmana tancada amb registres i un episodi amb signes (informe setmanal + d'episodi). */
async function patient(request, disease) {
  const alias = `DEMO-INF${disease.slice(0, 2).toUpperCase()}${Date.now() % 1_000_000}`;
  await successful(await request.post(apiUrl("/auth/register"), { data: { alias, password, name: "Prova" } }));
  await successful(await request.put(apiUrl("/consents"), { data: { health: true, weather: false, research: false } }));
  const session = await successful(await request.put(apiUrl("/profile"), { data: { complete: true, timezone: "Europe/Madrid", disease } }));
  assert.equal(session.profile.disease, disease);
  const today = new Date(`${session.today}T12:00:00Z`);
  const monday = new Date(today);
  monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 7);
  const days = [0, 1, 2].map((offset) => { const day = new Date(monday); day.setUTCDate(monday.getUTCDate() + offset); return day; });
  for (const day of days) {
    await successful(await request.put(apiUrl(`/daily/${isoDay(day)}`), { data: { values: { fatigue: 2 }, usual: false, worsening: true } }));
  }
  const signs = (await successful(await request.get(apiUrl("/diseases")))).find((item) => item.id === disease).signs;
  assert(signs.length > 0, `${disease} sense signes`);
  const start = new Date(days[2]);
  start.setUTCHours(9);
  await successful(await request.post(apiUrl("/episodes"), { data: {
    start_at: start.toISOString(), symptoms: [], intensity: 2, impact: 2, classification: "self_reported", notes: "",
    reported_type: disease === "ms" ? "relapse" : "other", type_source: "suspected", crisis_signs: [signs[0].id],
  } }));
  return { alias, disease, week: isoDay(days[2]) };
}

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: "chrome" });
  const context = await browser.newContext({ viewport, locale: "ca-ES", acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const target = (id) => page.getByTestId(id);
  const users = {};
  const seen = {};

  async function openReports() {
    await page.goto(origin);
    await target("welcome-resume").click();
    // Els informes tenen pàgina pròpia al menú lateral; Diari ja no els mostra.
    await target("nav-menu").click();
    await target("nav-diari").click();
    await target("nav-diari").waitFor({ state: "hidden" });
    await page.locator("[data-testid^=diary-entry-]").first().waitFor();
    assert.equal(await target("reports").count(), 0, "Diari no ha de mostrar la llista d’informes");
    await target("nav-menu").click();
    await target("nav-informes").click();
    const list = target("reports");
    await list.scrollIntoViewIfNeeded();
    await list.locator("a.report").first().waitFor();
    await target("nav-informes").waitFor({ state: "hidden" });
    const sharing = (await target("reports-sharing").innerText()).trim();
    assert.match(sharing, /^(Els veu: .+\.|No els comparteixes amb cap professional\. Ho pots activar a Menú → Contacte professional → «Informes»\.)$/,
      `Text de compartició obsolet: ${sharing}`);
    return list;
  }

  async function ids(list) {
    return list.locator("a.report").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
  }

  async function login(user) {
    await context.clearCookies();
    await successful(await context.request.post(apiUrl("/auth/login"), { data: { alias: user.alias, password } }));
  }

  async function downloads(list, user) {
    for (const [kind, expected] of [["weekly", "setmanal"], ["crisis", user.disease === "ms" ? "brot" : "episodi"]]) {
      const link = list.locator(`a.report-${kind}`).first();
      const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
      assert.match(download.suggestedFilename(), new RegExp(`^informe-${expected}-\\d{4}-\\d{2}-\\d{2}\\.pdf$`));
      const bytes = await readFile(await download.path());
      assert.equal(bytes.subarray(0, 4).toString(), "%PDF", `${kind}: no és un PDF`);
    }
  }

  await step("Preparar un pacient d’EM i un de Parkinson amb informes", async () => {
    users.ms = await patient(context.request, "ms");
    await context.clearCookies();
    users.parkinson = await patient(context.request, "parkinson");
  });

  await step("EM: informe setmanal i de brot, textos i descàrrega", async () => {
    await login(users.ms);
    const list = await openReports();
    await list.locator("a.report-weekly").first().waitFor();
    const crisis = list.locator("a.report-crisis").first();
    await crisis.waitFor();
    assert.equal((await crisis.locator(".report-kind").innerText()).trim(), "Brot");
    assert.equal((await list.locator("a.report-weekly .report-kind").first().innerText()).trim(), "Setmanal");
    await downloads(list, users.ms);
    seen.ms = await ids(list);
  });

  await step("Errors de descàrrega: connexió, sessió i informe esborrat", async () => {
    const list = target("reports");
    const link = list.locator("a.report-weekly").first();
    const cases = [
      [503, "No s’ha pogut descarregar l’informe"],
      [401, "La sessió ha caducat"],
      [403, "No tens permís"],
      [404, "ja no existeix"],
    ];
    for (const [status, text] of cases) {
      await page.route("**/api/v1/reports/*/pdf", (route) => route.fulfill({ status, contentType: "application/json", body: "{\"detail\":\"x\"}" }));
      await link.click();
      await target("report-error").filter({ hasText: text }).waitFor();
      assert.equal(page.url().startsWith(origin), true, "No s’ha d’obrir cap pestanya amb l’error");
      await page.unroute("**/api/v1/reports/*/pdf");
    }
    await page.route("**/api/v1/reports/*/pdf", (route) => route.abort("internetdisconnected"));
    await link.click();
    await target("report-error").filter({ hasText: "Comprova la connexió" }).waitFor();
    await page.unroute("**/api/v1/reports/*/pdf");
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    assert.match(download.suggestedFilename(), /^informe-setmanal-/);
    assert.equal(await target("report-error").count(), 0, "Una descàrrega bona esborra l’error");
  });

  await step("Canvi d’usuari a Parkinson: cap informe de l’altre i sense «brot»", async () => {
    await target("nav-menu").click();
    await target("nav-perfil").click();
    await target("profile-logout").click();
    await target("welcome-demo").waitFor();
    await login(users.parkinson);
    const list = await openReports();
    await list.locator("a.report-crisis").first().waitFor();
    seen.parkinson = await ids(list);
    assert.equal(seen.parkinson.filter((href) => seen.ms.includes(href)).length, 0, "Informes barrejats entre usuaris");
    const text = await list.innerText();
    assert(!/\bbrot\b/i.test(text), `Fora d’EM no es parla de brot: ${text}`);
    assert.equal((await list.locator("a.report-crisis .report-kind").first().innerText()).trim(), "Episodi");
    await downloads(list, users.parkinson);
    const other = await context.request.get(new URL(seen.ms[0], origin).href);
    assert.equal(other.status(), 404, "Un pacient no pot baixar l’informe d’un altre");
  });
}

try {
  await run();
} catch (error) {
  console.error(`✗ ${stepName}`);
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
}
