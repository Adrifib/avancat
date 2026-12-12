// From the repository root, install with npm --prefix frontend ci and build with
// npm --prefix frontend run build. Start the server with a fresh temporary
// DEMA_DB_PATH: python -m uvicorn backend.app:app --port 8000.
// Run npm --prefix frontend run test:e2e.
// DEMA_E2E_URL defaults to http://127.0.0.1:8000 (backend serving the build).
// CHROMIUM_PATH optionally points to a Chromium executable; otherwise use Chrome.
// DEMA_REQUIRE_PREDICTOR=1 also requires the new predictor and episode-reporting contract.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const viewport = { width: 390, height: 844 };
const episodeKinds = ["relapse", "pseudo", "fatigue"];
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: "chrome" });
  const context = await browser.newContext({ viewport, locale: "ca-ES", timezoneId: "UTC", acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const target = (id) => page.getByTestId(id);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const api = (path) => context.request.get(apiUrl(path));

  async function successful(response) {
    assert(response.ok(), `${response.url()} ha respost amb HTTP ${response.status()}`);
    return response.json();
  }

  async function mutation(method, path, act) {
    const [response] = await Promise.all([
      page.waitForResponse((response) =>
        response.request().method() === method && response.url() === apiUrl(path)),
      act(),
    ]);
    return successful(response);
  }

  async function noOverflow(destination) {
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert(width <= viewport.width, `${destination}: amplada ${width} px a ${viewport.width} px`);
  }

  async function fillFatigue(value) {
    const field = page.getByLabel("Fatiga", { exact: true });
    await field.selectOption(String(value));
  }

  function assertPercentage(value) {
    assert(Number.isInteger(value) && value >= 0 && value <= 100, `Percentatge fora del contracte: ${value}`);
  }

  async function checkTypes(prediction, scope) {
    assert.equal(prediction.type_scope, scope);
    assert.deepEqual(prediction.episode_types.map(row => row.id), episodeKinds);
    await target("prediction-types").waitFor();
    if (scope === "synthetic_demo") {
      assert.equal(prediction.episode_types.reduce((sum, row) => sum + row.share, 0), 100);
      const joint = prediction.episode_types.reduce((sum, row) => sum + row.probability, 0);
      assert(Math.abs(joint - prediction.score) <= 1);
    } else {
      await target("prediction-types").getByText("Sense estimació validada del tipus d’episodi.").waitFor();
    }
    for (const row of prediction.episode_types) {
      const rendered = target(`prediction-type-${row.id}`);
      await rendered.waitFor();
      if (scope === "synthetic_demo") {
        assertPercentage(row.share);
        assertPercentage(row.probability);
        const values = await rendered.locator("dd").allTextContents();
        assert.deepEqual(values, [`${row.probability} % · simulació`, `${row.share} % · simulació`]);
      } else {
        assert.equal(row.share, null);
        assert.equal(row.probability, null);
        await rendered.getByText("No estimable", { exact: true }).waitFor();
        assert.doesNotMatch(await rendered.innerText(), /%/);
      }
    }
  }

  let session;
  let hasNewPredictor = false;
  await step("Entrar en una demo nova i veure la predicció a Avui", async () => {
    await page.goto(origin);
    await target("welcome-demo").waitFor();
    assert.equal((await api("/auth/session")).status(), 401);
    const predictionRequest = page.waitForResponse(response => response.request().method() === "GET" && response.url() === apiUrl("/predictions"));
    session = await mutation("POST", "/auth/demo", () => target("welcome-demo").click());
    assert.equal(session.user.demo, true);
    await target("prediction-card").waitFor();
    await target("prediction-disclaimer").filter({
      hasText: "Estimació experimental — model simulat, no validat clínicament",
    }).waitFor();
    const { current } = await successful(await predictionRequest);
    const time = timeZone => new Intl.DateTimeFormat("ca-ES", { hour: "numeric", minute: "2-digit", timeZone })
      .format(new Date(current.generated_at));
    const madrid = time(session.profile.timezone);
    assert.equal(session.profile.timezone, "Europe/Madrid");
    assert.notEqual(madrid, time("UTC"));
    await target("prediction-issued").filter({ hasText: new RegExp(`(?:^|\\s)${madrid}$`) }).waitFor();
    hasNewPredictor = current.type_scope !== undefined;
    if (process.env.DEMA_REQUIRE_PREDICTOR === "1") {
      assert(hasNewPredictor, "El servidor ha d’exposar el contracte del predictor nou.");
    }
    if (hasNewPredictor) {
      assertPercentage(current.score);
      await checkTypes(current, "synthetic_demo");
    }
    await noOverflow("Avui");
  });


  await step("Obrir i cancel·lar el formulari d’episodis amb el teclat", async () => {
    const launcher = target("episodes-open");
    await launcher.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Episodis" });
    const register = dialog.getByRole("button", { name: "Registra un episodi", exact: true });
    await register.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "episode-start");
    await dialog.getByRole("button", { name: "Cancel·la", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.activeElement?.id === "episode-register");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert(await launcher.evaluate(element => document.activeElement === element));
  });

  await step("Desar un check-in i comprovar que un zero es conserva", async () => {
    await target("checkin-open").click();
    await fillFatigue(0);
    const saved = await mutation("PUT", `/daily/${session.today}`, () => target("checkin-save").click());
    assert.equal(saved.values.fatigue, 0);
  });

  await step("Editar el registre des de Diari", async () => {
    await target("nav-diari").click();
    const entry = target(`diary-entry-${session.today}`);
    await entry.waitFor();
    await noOverflow("Diari");
    const edit = entry.getByRole("button", { name: /Edita/ });
    if (await edit.count()) await edit.click();
    else await entry.click();
    await fillFatigue(1);
    const edited = await mutation("PUT", `/daily/${session.today}`, () => target("checkin-save").click());
    assert.equal(edited.values.fatigue, 1);
    const journal = await successful(await api("/daily"));
    assert.equal(journal.entries.find(({ date }) => date === session.today)?.values.fatigue, 1);
  });

  await step("Confirmar una finestra de predicció ja tancada", async () => {
    await target("nav-diari").click();
    const forecast = await successful(await api("/predictions"));
    const expired = forecast.pending.find(({ end_at }) => Date.parse(end_at) <= Date.now());
    assert(expired, "La demo ha de proporcionar una finestra pendent i vençuda");
    const outcome = target(`outcome-${expired.id}`);
    await outcome.waitFor();
    const rowNo = outcome.getByTestId("outcome-no");
    const no = await rowNo.count() ? rowNo : target("outcome-no");
    const saved = await mutation("PUT", `/outcomes/${expired.id}`, () => no.click());
    assert.equal(saved.id, expired.id);
    assert.equal(saved.worsening, false);
  });

  await step("Registrar un reemborsament i veure el cost d’espera de 500 a 400 €", async () => {
    await target("nav-costs").click();
    const waiting = target("costs-waiting-current");
    await waiting.filter({ hasText: /^500(?:,00)?\s*€$/ }).waitFor();
    await noOverflow("Cost ocult");
    const before = await successful(await api("/costs/summary"));
    assert.equal(before.waiting.current_net_cents, 50_000);
    await button("Cobraments").click();
    await button("Afegeix un cobrament").click();
    await page.getByLabel("Import rebut (€)", { exact: true }).fill("100");
    await page.getByLabel("Data del cobrament", { exact: true }).fill(session.today);
    const expenseSelect = page.getByLabel("Despesa que reemborsa", { exact: true });
    const expense = expenseSelect.locator("option").filter({ hasText: /Fisioteràpia neurològica/ });
    await expenseSelect.selectOption(await expense.getAttribute("value"));
    const payment = await mutation("POST", "/payments", () => button("Desa").click());
    assert.equal(payment.amount_cents, 10_000);
    await waiting.filter({ hasText: /^400(?:,00)?\s*€$/ }).waitFor();
    const after = await successful(await api("/costs/summary"));
    assert.equal(after.waiting.current_net_cents, 40_000);
    assert.equal(after.net_cents, before.net_cents - 10_000);
  });

  await step("Desar zona i ciutat, veure la ratxa i descarregar el JSON", async () => {
    await target("nav-perfil").click();
    await target("profile-streak").getByText("Actual", { exact: true }).waitFor();
    await noOverflow("Perfil");
    const timezone = page.getByLabel("Zona horària (IANA)", { exact: true });
    await timezone.fill("Europe/Paris");
    await page.getByLabel("Ciutat per a la meteorologia", { exact: true }).selectOption("Girona");
    const saved = await mutation("PUT", "/profile", () => target("profile-prefs-save").click());
    assert.equal(saved.profile.timezone, "Europe/Paris");
    assert.equal(saved.profile.location.city, "Girona");
    const [download, response] = await Promise.all([
      page.waitForEvent("download"),
      page.waitForResponse(apiUrl("/export")),
      target("profile-export").click(),
    ]);
    assert(response.ok(), "L’exportació ha de respondre amb HTTP 200");
    assert.match(response.headers()["cache-control"] ?? "", /\bno-store\b/i);
    assert.equal(download.suggestedFilename(), "dema-millor.json");
    const data = JSON.parse(await readFile(await download.path(), "utf8"));
    assert.deepEqual(data.user, session.user);
    assert.equal(data.profile.location.city, "Girona");
    assert(Array.isArray(data.daily));
  });

  await step("Revocar el consentiment de salut i tancar la sessió des de Perfil", async () => {
    const updated = await mutation("PUT", "/consents", () => target("profile-health-toggle").click());
    assert.equal(updated.consents.health, false);
    assert.equal(updated.consents.weather, session.consents.weather);
    assert.equal(updated.consents.research, session.consents.research);
    await target("nav-perfil").waitFor();
    await target("profile-export").waitFor();
    await Promise.all(["nav-avui", "nav-diari", "nav-costs", "profile-streak"]
      .map((id) => target(id).waitFor({ state: "hidden" })));
    assert.equal((await api("/daily")).status(), 403);
    assert.equal((await api("/weather")).status(), 403);
    await noOverflow("Perfil amb salut revocada");
    await target("profile-logout").click();
    await target("welcome-demo").waitFor();
    assert.equal((await api("/auth/session")).status(), 401);
  });

  if (!hasNewPredictor) {
    console.log("El servidor utilitza el contracte anterior; per exigir el predictor nou, activa DEMA_REQUIRE_PREDICTOR=1.");
    return;
  }

  await step("Veure una estimació de referència amb un compte nou i sense tipus estimable", async () => {
    await button("Crea un compte fictici").click();
    await page.getByLabel("Nom o àlies", { exact: true }).fill("Prova sintètica");
    await page.getByLabel("Identificador", { exact: true }).fill(`DEMO-COLD${randomUUID().slice(0, 8).toUpperCase()}`);
    await page.getByLabel("Contrasenya", { exact: true }).fill("Prova-sintetica-2026");
    await mutation("POST", "/auth/register", () => button("Crea el compte").click());
    await page.getByRole("checkbox", { name: /Dades de salut/ }).check();
    await mutation("PUT", "/consents", () => button("Continua").click());
    const firstEstimate = page.waitForResponse(response =>
      response.request().method() === "GET" && response.url() === apiUrl("/predictions"));
    await mutation("PUT", "/profile", () => button("Salta les preguntes").click());
    const forecast = await successful(await firstEstimate);
    assertPercentage(forecast.current.score);
    assert.equal(forecast.current.target_window, null);
    assert.equal(forecast.current.data_sufficiency.level, "insufficient");
    assert.equal(forecast.current.data_sufficiency.coverage, 0);
    assert.deepEqual(forecast.pending, []);
    assert.deepEqual((await successful(await api("/daily"))).entries, []);
    await target("prediction-score").filter({ hasText: `${forecast.current.score} %` }).waitFor();
    await target("prediction-evidence").filter({ hasText: /^Baixa · estimació de referència$/ }).waitFor();
    await checkTypes(forecast.current, "unavailable");
    await noOverflow("Compte nou");
  });

  await step("Desar i corregir un episodi amb origen declarat i hora del perfil", async () => {
    const schema = await successful(await page.request.get(`${origin}/api/openapi.json`));
    const fields = schema.components?.schemas?.EpisodeInput?.properties ?? {};
    for (const field of ["symptom_change", "reported_type", "type_source"]) {
      assert(field in fields, `L’API d’episodis ha d’admetre ${field}.`);
    }
    await target("episodes-open").click();
    const dialog = page.getByRole("dialog", { name: "Episodis" });
    await dialog.getByRole("button", { name: "Registra un episodi", exact: true }).click();
    const start = dialog.getByLabel("Inici", { exact: true });
    const end = dialog.getByLabel("Final (opcional)", { exact: true });
    const change = dialog.getByLabel("Canvi dels símptomes", { exact: true });
    const type = dialog.getByLabel("Tipus declarat", { exact: true });
    const source = dialog.getByLabel("Origen del tipus declarat", { exact: true });
    const symptom = dialog.getByRole("button", { name: "Problemes de visió", exact: true });
    await start.fill("2026-01-15T05:10");
    await end.fill("2026-01-15T07:15");
    await symptom.click();
    await change.selectOption("new");
    assert(await source.isDisabled());
    await type.selectOption("relapse");
    assert(await source.evaluate(field => field.validity.valueMissing));
    await source.selectOption("suspected");
    const first = await mutation("POST", "/episodes", () => button("Desa l’episodi").click());
    assert.equal(first.symptom_change, "new");
    assert.equal(first.reported_type, "relapse");
    assert.equal(first.type_source, "suspected");
    assert.equal(first.infection, null);
    assert.deepEqual(first.symptoms, ["vision"]);
    assert.equal(Date.parse(first.start_at), Date.parse("2026-01-15T04:10:00Z"));
    assert.equal(Date.parse(first.end_at), Date.parse("2026-01-15T06:15:00Z"));
    assert.match(first.recorded_at, /(?:Z|\+00:00)$/);
    assert.equal(first.updated_at, first.recorded_at);
    await target(`episode-type-${first.id}`).filter({ hasText: /Sospita pròpia/ }).waitFor();
    await checkTypes((await successful(await api("/predictions"))).current, "unavailable");

    const edit = dialog.getByRole("button", { name: "Edita", exact: true });
    await edit.click();
    assert.equal(await start.inputValue(), "2026-01-15T05:10");
    assert.equal(await end.inputValue(), "2026-01-15T07:15");
    assert.equal(await symptom.getAttribute("aria-pressed"), "true");
    await change.selectOption("usual_worse");
    await type.selectOption("fatigue");
    await source.selectOption("clinician_reported");
    await dialog.getByLabel("Febre o infecció", { exact: true }).selectOption("false");
    const edited = await mutation("PUT", `/episodes/${first.id}`, () => button("Desa l’episodi").click());
    assert.equal(edited.reported_type, "fatigue");
    assert.equal(edited.type_source, "clinician_reported");
    assert.equal(edited.symptom_change, "usual_worse");
    assert.equal(edited.infection, false);
    assert.equal(edited.recorded_at, first.recorded_at);
    assert(Date.parse(edited.updated_at) >= Date.parse(first.updated_at));
    assert.equal(edited.start_at, first.start_at);
    assert.equal(edited.end_at, first.end_at);
    const exported = await successful(await api("/export"));
    const episode = exported.episodes.find(({ id }) => id === first.id);
    for (const field of ["start_at", "end_at", "recorded_at", "updated_at", "reported_type", "type_source", "symptom_change"]) {
      assert.equal(episode[field], edited[field]);
    }
    await target(`episode-type-${first.id}`).filter({ hasText: /Valoració d’un professional/ }).waitFor();

    await edit.click();
    await page.waitForFunction(() => document.activeElement?.id === "episode-start");
    assert.equal(await source.inputValue(), "clinician_reported");
    await type.selectOption("pseudo");
    assert.equal(await source.inputValue(), "");
    assert(await source.evaluate(field => field.validity.valueMissing));
    await dialog.getByRole("button", { name: "Cancel·la", exact: true }).click();
    await page.waitForFunction(id => document.activeElement?.id === id, `episode-edit-${first.id}`);

    await edit.click();
    assert.equal(await source.inputValue(), "clinician_reported");
    await type.selectOption("");
    assert(await source.isDisabled());
    const cleared = await mutation("PUT", `/episodes/${first.id}`, () => button("Desa l’episodi").click());
    assert.equal(cleared.reported_type, null);
    assert.equal(cleared.type_source, null);
    assert.equal(cleared.recorded_at, first.recorded_at);
    await target(`episode-type-${first.id}`).waitFor({ state: "hidden" });
    await page.waitForFunction(id => document.activeElement?.id === id, `episode-edit-${first.id}`);
    await noOverflow("Episodis");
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
