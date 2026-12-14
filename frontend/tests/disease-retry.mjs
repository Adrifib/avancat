// Regressió: alta i episodis quan GET /diseases falla o tarda (patologies-03, repair-3).
// From the repository root, install with npm --prefix frontend ci and build with
// npm --prefix frontend run build. Start the server with a fresh temporary
// DEMA_DB_PATH: python -m uvicorn backend.app:app --port 8000.
// Run node frontend/tests/disease-retry.mjs.
// DEMA_E2E_URL defaults to http://127.0.0.1:8000 (backend serving the build).
// CHROMIUM_PATH optionally points to a Chromium executable; otherwise use Chrome.
// /diseases es controla amb page.route: sense temporitzadors ni dependència de la xarxa real.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const viewport = { width: 390, height: 844 };
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

/** Usuari nou amb consentiment de salut i /diseases controlat: "ok", "fail" (503) o "hold" (no respon fins a release()). */
async function patient() {
  const context = await browser.newContext({ viewport, locale: "ca-ES" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const alias = `DEMO-RETRY${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  const register = await context.request.post(apiUrl("/auth/register"), { data: { alias, password: "contrasenya-de-prova-1", name: "Prova" } });
  assert(register.ok(), `Registre: HTTP ${register.status()}`);
  const consents = await context.request.put(apiUrl("/consents"), { data: { health: true, weather: false, research: false } });
  assert(consents.ok(), `Consentiments: HTTP ${consents.status()}`);
  const control = { mode: "ok", calls: 0, held: [] };
  control.release = () => { const held = control.held.splice(0); held.forEach((resume) => resume()); };
  await page.route("**/api/v1/diseases", async (route) => {
    control.calls += 1;
    if (control.mode === "fail") return route.fulfill({ status: 503, contentType: "application/json", body: "{\"detail\":\"No disponible\"}" });
    if (control.mode === "hold") await new Promise((resume) => control.held.push(resume));
    return route.continue();
  });
  const diseases = async () => {
    const response = await context.request.get(apiUrl("/diseases"));
    assert(response.ok(), `/diseases: HTTP ${response.status()}`);
    return response.json();
  };
  return { context, page, control, diseases, target: (id) => page.getByTestId(id) };
}

const usualLabels = (page) => page.getByTestId("onboarding-usual").locator("select")
  .evaluateAll((elements) => elements.map((element) => element.getAttribute("aria-label")));

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: "chrome" });

  await step("Alta: la malaltia és obligatòria", async () => {
    const { context, page, target } = await patient();
    await page.goto(origin);
    await target("welcome-resume").click();
    await target("onboarding-save").click();
    await page.getByText("Tria la teva malaltia per continuar").waitFor();
    assert.equal(await page.locator("[data-testid^=disease-][aria-checked=true]").count(), 0, "Cap malaltia preseleccionada");
    await context.close();
  });

  await step("Alta: /diseases falla, sense preguntes d’EM i reintent que conserva respostes", async () => {
    const { context, page, control, diseases, target } = await patient();
    control.mode = "fail";
    await page.goto(origin);
    await target("welcome-resume").click();
    await target("disease-parkinson").click();
    await target("onboarding-retry").waitFor();
    assert.equal(await target("onboarding-usual").count(), 0, "No s’han de mostrar preguntes del catàleg d’EM");
    assert.equal(await page.getByLabel("Tipus d’esclerosi múltiple").count(), 0);
    assert.equal(await page.getByRole("alert").filter({ hasText: "No s’han pogut carregar les preguntes" }).count(), 1);
    await page.getByLabel("Com dorms normalment?").selectOption("2");
    await page.getByLabel("Amb quina freqüència notes empitjoraments?").selectOption("monthly");
    const before = control.calls;
    control.mode = "ok";
    await target("onboarding-retry").click();
    await target("onboarding-usual").waitFor();
    assert(control.calls > before, "El botó ha de tornar a demanar /diseases");
    assert.equal(await target("onboarding-retry").count(), 0);
    assert.equal(await page.getByLabel("Com dorms normalment?").inputValue(), "2");
    assert.equal(await page.getByLabel("Amb quina freqüència notes empitjoraments?").inputValue(), "monthly");
    const parkinson = new Set((await diseases()).find((item) => item.id === "parkinson").catalog.map((item) => item.label));
    for (const label of await usualLabels(page)) {
      assert(parkinson.has(label.replace(/ en un dia normal$/, "")), `Pregunta aliena a Parkinson: ${label}`);
    }
    const [request] = await Promise.all([
      page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/v1/profile")),
      target("onboarding-save").click(),
    ]);
    const body = request.postDataJSON();
    assert.equal(body.disease, "parkinson");
    assert.equal(body.typical_sleep, 2);
    assert.equal(body.prior_frequency, "monthly");
    await target("brot-card").waitFor();
    await context.close();
  });

  await step("Alta: canviar de patologia abans de desar només envia respostes de la nova", async () => {
    const { context, page, diseases, target } = await patient();
    await page.goto(origin);
    await target("welcome-resume").click();
    await target("disease-ms").click();
    await target("onboarding-usual").waitFor();
    await page.getByLabel("Tipus d’esclerosi múltiple").selectOption("rrms");
    await page.getByRole("group", { name: "La calor t’afecta?" }).getByRole("button", { name: "Molt" }).click();
    const selects = target("onboarding-usual").locator("select");
    for (let index = 0; index < await selects.count(); index += 1) await selects.nth(index).selectOption({ index: 2 });
    await page.getByLabel("Com dorms normalment?").selectOption("1");
    await target("disease-als").click();
    assert.equal(await target("disease-als").getAttribute("aria-checked"), "true");
    assert.equal(await target("disease-ms").getAttribute("aria-checked"), "false");
    assert.equal(await page.getByLabel("Tipus d’esclerosi múltiple").count(), 0, "Subtipus només en EM");
    await target("onboarding-usual").waitFor();
    assert.equal(await page.getByLabel("Com dorms normalment?").inputValue(), "1", "Les respostes comunes es conserven");
    const [request] = await Promise.all([
      page.waitForRequest((request) => request.method() === "PUT" && request.url().endsWith("/api/v1/profile")),
      target("onboarding-save").click(),
    ]);
    const body = request.postDataJSON();
    const als = new Set((await diseases()).find((item) => item.id === "als").catalog.map((item) => item.id));
    assert.equal(body.disease, "als");
    assert.equal(body.diagnosis, null);
    assert.equal(body.heat_sensitivity, null);
    assert.equal(body.cold_sensitivity, null);
    assert.equal(body.typical_sleep, 1);
    for (const id of Object.keys(body.baseline ?? {})) assert(als.has(id), `Referència d’una altra patologia: ${id}`);
    await target("brot-card").waitFor();
    await context.close();
  });

  await step("Alta: /diseases lent mostra «Carregant» i després les preguntes", async () => {
    const { context, page, control, target } = await patient();
    control.mode = "hold";
    await page.goto(origin);
    await target("welcome-resume").click();
    await target("disease-mg").click();
    await page.getByRole("status").filter({ hasText: "Carregant les preguntes de la teva malaltia" }).waitFor();
    assert.equal(await target("onboarding-usual").count(), 0);
    control.mode = "ok";
    control.release();
    await target("onboarding-usual").waitFor();
    await context.close();
  });

  await step("Episodis: sense /diseases no surten signes d’EM; el reintent conserva notes i signes", async () => {
    const { context, page, control, diseases, target } = await patient();
    await page.goto(origin);
    await target("welcome-resume").click();
    await target("disease-mg").click();
    await target("onboarding-usual").waitFor();
    await page.getByRole("button", { name: "Salta les preguntes", exact: true }).click();
    await target("brot-card").waitFor();
    control.mode = "fail";
    await page.reload();
    await target("crisis-open").click();
    await target("episode-signs-retry").waitFor();
    assert.equal(await page.locator("[data-testid^=sign-]").count(), 0, "Cap signe d’EM fora d’EM");
    const notes = "Des d’ahir veig doble i em cansa parlar.";
    await target("episode-crisis-notes").fill(notes);
    control.mode = "ok";
    await target("episode-signs-retry").click();
    const mg = (await diseases()).find((item) => item.id === "mg").signs;
    await target(`sign-${mg[0].id}`).waitFor();
    assert.equal(await page.locator("[data-testid^=sign-]").count(), mg.length);
    assert.equal(await target("episode-crisis-notes").inputValue(), notes);
    await target(`sign-${mg[0].id}`).click();
    const [request] = await Promise.all([
      page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/v1/episodes")),
      page.getByRole("button", { name: "Desa l’episodi" }).click(),
    ]);
    const body = request.postDataJSON();
    assert.deepEqual(body.crisis_signs, [mg[0].id]);
    assert.equal(body.reported_type, "other", "Fora d’EM no es desa cap brot");
    assert.equal(body.notes, notes);
    await context.close();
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
