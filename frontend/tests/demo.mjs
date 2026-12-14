// From the repository root, install with npm --prefix frontend ci and build with
// npm --prefix frontend run build. Start the server with a fresh temporary
// DEMA_DB_PATH: python -m uvicorn backend.app:app --port 8000.
// Run npm --prefix frontend run test:e2e.
// DEMA_E2E_URL defaults to http://127.0.0.1:8000 (backend serving the build).
// CHROMIUM_PATH optionally points to a Chromium executable; otherwise use Chrome.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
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

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH
    ? { executablePath: process.env.CHROMIUM_PATH }
    : { channel: "chrome" });
  const context = await browser.newContext({ viewport, locale: "ca-ES", acceptDownloads: true });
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

  // Barra inferior: només Avui, Progrés, Costos i Comunitat. La resta, al menú lateral (nav-menu).
  const TABS = ["nav-avui", "nav-progress", "nav-costs", "nav-comunitat"];
  const MENU = ["nav-diari", "nav-informes", "nav-contacte", "nav-perfil"];
  const topbar = () => page.locator("header").filter({ has: target("nav-menu") });

  async function go(id) {
    if (MENU.includes(id)) {
      await target("nav-menu").click();
      await target(id).click();
      await target(id).waitFor({ state: "hidden" });
    } else {
      await target(id).click();
    }
  }

  async function topbarShowsStreak(destination) {
    const { streak } = await successful(await api("/daily"));
    const bar = topbar();
    await bar.locator(".topbar-logo .brand-mark").waitFor();
    await bar.getByTestId("today-streak").filter({ hasText: new RegExp(`^\\s*${streak.current}\\s*$`) }).waitFor();
    assert.equal(await bar.count(), 1, `${destination}: ha d’haver una sola barra superior`);
    assert.equal(await target("today-streak").count(), 1, `${destination}: ratxa duplicada`);
    assert.equal(await page.locator(".brand-mark").count(), 1, `${destination}: marca duplicada`);
    // Menú a l’esquerra, marca centrada i ratxa a la dreta, tots a la mateixa fila.
    const layout = await bar.evaluate((header) => {
      const box = (selector) => header.querySelector(selector).getBoundingClientRect();
      const inner = box(".topbar-inner"), menu = box("[data-testid=nav-menu]");
      const mark = box(".topbar-logo .brand-mark"), streakBox = box("[data-testid=today-streak]");
      const middle = (rect) => rect.top + rect.height / 2;
      return {
        order: menu.right <= mark.left && mark.right <= streakBox.left,
        centred: Math.abs(mark.left + mark.width / 2 - (inner.left + inner.width / 2)) < 4,
        row: [mark, streakBox].every((rect) => Math.abs(middle(rect) - middle(menu)) < 6),
        inside: streakBox.right <= window.innerWidth && menu.left >= 0,
      };
    });
    assert(layout.order, `${destination}: ordre menú, marca, ratxa`);
    assert(layout.centred, `${destination}: la marca ha d’estar centrada a la barra`);
    assert(layout.row, `${destination}: menú, marca i ratxa a la mateixa fila`);
    assert(layout.inside, `${destination}: la barra superior no surt de la pantalla`);
  }

  async function fillFatigue(value) {
    const levels = ["Cap", "Lleu", "Moderat", "Intens"];
    await target("tile-fatigue").click();
    await page.getByRole("radiogroup", { name: "Fatiga", exact: true })
      .getByRole("radio", { name: levels[value], exact: true }).click();
    await target("tile-fatigue").filter({ hasText: levels[value] }).waitFor();
  }

  let session;
  await step("Entrar en una demo nova i veure la predicció a Avui", async () => {
    await page.goto(origin);
    await target("welcome-demo").waitFor();
    assert.equal((await api("/auth/session")).status(), 401);
    session = await mutation("POST", "/auth/demo", () => target("welcome-demo").click());
    assert.equal(session.user.demo, true);
    await target("prediction-card").waitFor();
    await target("prediction-gauge").locator("svg[role=img]").waitFor();
    await target("prediction-uncertainty").waitFor();
    await target("prediction-disclaimer").filter({
      hasText: "Estimació experimental — model simulat, no validat clínicament",
    }).waitFor();
    await noOverflow("Avui");
  });

  await step("Activar i desactivar el mode accessible a Avui", async () => {
    const toggle = page.getByRole("button", { name: "Mode accessible" });
    const size = () => page.locator("#forecast-title").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const sameRow = () => page.evaluate(() => {
      // La marca és a la capçalera comuna; el botó comparteix fila amb la salutació d’Avui.
      const button = document.querySelector("[data-testid=reading-toggle]");
      const text = button.closest(".greeting").firstElementChild.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const middle = rect.top + rect.height / 2;
      return middle >= text.top && middle <= text.bottom && rect.left >= text.right && rect.right <= window.innerWidth;
    });
    const original = await size();
    await page.evaluate(() => { window.__senseRecarregar = true; });
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    assert(await size() > original, "El text ha de créixer");
    await noOverflow("Mode accessible");
    await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.equal(await size(), original, "La segona pulsació restaura l’aspecte");
    await toggle.focus();
    await page.keyboard.press("Enter");
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");
    await page.keyboard.press("Space");
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert.equal(await size(), original);
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 740 });
      for (const pressed of ["false", "true"]) {
        if (await toggle.getAttribute("aria-pressed") !== pressed) await toggle.click();
        assert(await sameRow(), `${width} px: el botó ha de quedar a la fila de la salutació`);
        const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
        assert(scroll <= width, `${width} px: amplada ${scroll} px`);
      }
      await toggle.click();
      await page.screenshot({ path: `/tmp/pk/acc-${width}.png` });
    }
    await page.setViewportSize(viewport);
    assert.equal(await toggle.getAttribute("aria-pressed"), "false");
    assert(await page.evaluate(() => window.__senseRecarregar), "El canvi no recarrega la pàgina");
    await target("prediction-card").waitFor();
  });

  await step("Veure el tipus d’episodi (simulació de demo) i el nivell d’evidència", async () => {
    const { current } = await successful(await api("/predictions"));
    assert.equal(typeof current.score, "number", "El score global ha de ser numèric en una resposta autoritzada");
    assert.equal(current.type_scope, "synthetic_demo");
    await target("prediction-types").filter({ hasText: /Evidència (baixa|mitjana|alta)/ }).waitFor();
    await target("types-simulated").waitFor();
    assert.equal(await target("prediction-types").filter({ hasText: "/100" }).count(), 0, "No s’ha de mostrar un percentatge de confiança");
    assert.equal(current.episode_types.length, 3);
    assert.equal(current.episode_types.reduce((sum, item) => sum + item.share, 0) >= 99, true);
    for (const item of current.episode_types) await target(`type-${item.id}`).waitFor();
    await noOverflow("Avui amb tipus");
  });

  await step("Barra inferior de quatre pestanyes, menú lateral i barra superior comuna", async () => {
    const tabs = await page.locator(".tabbar [data-testid^=nav-]").evaluateAll((nodes) => nodes.map((node) => node.dataset.testid));
    assert.deepEqual(tabs, TABS, "La barra inferior ha de tenir només Avui, Progrés, Costos i Comunitat, en aquest ordre");
    await target("assistant-open").waitFor();
    for (const id of MENU) await target(id).waitFor({ state: "hidden" });
    await target("nav-menu").click();
    const tops = [];
    for (const id of MENU) {
      await target(id).waitFor();
      tops.push((await target(id).boundingBox()).y);
    }
    assert.deepEqual(tops, [...tops].sort((a, b) => a - b), "Menú: Diari, Informes, Contacte i Perfil, en aquest ordre");
    await noOverflow("Menú lateral");
    await page.keyboard.press("Escape");
    for (const id of MENU) await target(id).waitFor({ state: "hidden" });
    for (const id of [...TABS, ...MENU]) {
      await go(id);
      await topbarShowsStreak(id);
      if (id !== "nav-avui") assert.equal(await target("assistant-open").count(), 0, `${id}: l’assistent només és a Avui`);
      await noOverflow(id);
    }
    await go("nav-avui");
  });


  await step("Desar el registre d’Avui per categories i comprovar que un zero es conserva", async () => {
    const visibleFields = await target("checkin-core").locator(".tile:visible").count();
    assert(visibleFields >= 4 && visibleFields <= 6, `El registre mostra ${visibleFields} símptomes principals; n’han de ser entre 4 i 6`);
    await fillFatigue(0);
    const saved = await mutation("PUT", `/daily/${session.today}`, () => target("checkin-save").click());
    assert.equal(saved.values.fatigue, 0);
  });

  await step("Editar el registre des de Diari", async () => {
    await go("nav-diari");
    const entry = target(`diary-entry-${session.today}`);
    await entry.waitFor();
    assert.equal(await target("reports").count(), 0, "Els informes ja no són a Diari");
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
    await go("nav-diari");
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

  await step("Registrar i editar un episodi amb procedència opcional", async () => {
    await target("nav-avui").click();
    await target("episodes-open").click();
    await button("Registra un episodi").click();
    const symptom = page.getByRole("dialog").locator("fieldset.choice .chip").first();
    await symptom.click();
    const created = await mutation("POST", "/episodes", () => button("Desa l’episodi").click());
    assert(created.id, "L’episodi creat ha de tenir id");
    await noOverflow("Episodis");
    // Editing sends only input fields: never id or server timestamps.
    const row = target(`episode-${created.id}`);
    await row.getByRole("button", { name: "Edita", exact: true }).click();
    await page.getByLabel("Intensitat", { exact: true }).selectOption("2");
    assert("type_source" in created, "El backend ha de retornar la procedència de l’episodi");
    await page.getByLabel("Canvi en els símptomes (opcional)", { exact: true }).selectOption("usual_worse");
    await page.getByLabel("Tipus d’episodi", { exact: true }).selectOption("pseudo");
    await page.getByLabel("D’on ve aquest tipus", { exact: true }).selectOption("clinician_reported");
    const edited = await mutation("PUT", `/episodes/${created.id}`, () => button("Desa l’episodi").click());
    assert.equal(edited.id, created.id);
    assert.equal(edited.intensity, 2);
    assert.equal(edited.symptom_change, "usual_worse");
    assert.equal(edited.reported_type, "pseudo");
    assert.equal(edited.type_source, "clinician_reported");
    await target(`episode-type-${created.id}`).waitFor();
    // «Sense tipus» clears both fields of the pair.
    await row.getByRole("button", { name: "Edita", exact: true }).click();
    await page.getByLabel("Tipus d’episodi", { exact: true }).selectOption("");
    const cleared = await mutation("PUT", `/episodes/${created.id}`, () => button("Desa l’episodi").click());
    assert.equal(cleared.reported_type, null);
    assert.equal(cleared.type_source, null);
    assert.equal(cleared.symptom_change, "usual_worse");
    await page.getByRole("dialog").getByRole("button", { name: "Tanca", exact: true }).click();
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

  await step("Tiquets i justificants: només «Tria un fitxer», sense càmera", async () => {
    for (const [tab, add] of [["Despeses", "Afegeix una despesa"], ["Ingressos", "Afegeix un ingrés perdut"]]) {
      await button(tab).click();
      await button(add).click();
      const input = target("costs-file-input");
      await input.waitFor({ state: "attached" });
      assert.equal(await input.getAttribute("capture"), null, `${tab}: el selector no ha d'obrir la càmera`);
      const label = (await input.locator("xpath=..").innerText()).trim();
      assert.equal(label, "Tria un fitxer", `${tab}: el botó ha de dir només «Tria un fitxer»`);
      assert.equal(await page.getByText(/Fes una foto/).count(), 0, `${tab}: no ha d'oferir fer una foto`);
      await button("Cancel·la").click();
    }
  });

  await step("Contacte: l’equip sanitari i els permisos ja no són a Perfil", async () => {
    await go("nav-contacte");
    await target("care-relation-serra_neurologia").waitFor();
    await noOverflow("Contacte");
    await go("nav-perfil");
    await target("profile-export").waitFor();
    assert.equal(await target("care-relation-serra_neurologia").count(), 0, "Perfil no ha de mostrar els vincles");
  });

  await step("Desar zona i ciutat, veure la ratxa i descarregar el JSON", async () => {
    await topbarShowsStreak("Perfil");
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
    assert.equal(download.suggestedFilename(), "avancat.json");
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
    await target("profile-export").waitFor();
    await Promise.all(["nav-avui", "nav-costs"].map((id) => target(id).waitFor({ state: "hidden" })));
    // Sense consentiment, el menú continua donant accés a Perfil però no a Diari.
    await target("nav-menu").click();
    await target("nav-perfil").waitFor();
    await target("nav-diari").waitFor({ state: "hidden" });
    await target("nav-perfil").click();
    await target("nav-perfil").waitFor({ state: "hidden" });
    await target("profile-export").waitFor();
    assert.equal((await api("/daily")).status(), 403);
    assert.equal((await api("/weather")).status(), 403);
    await noOverflow("Perfil amb salut revocada");
    await target("profile-logout").click();
    await target("welcome-demo").waitFor();
    assert.equal((await api("/auth/session")).status(), 401);
  });

  await step("Compte nou: estimació freda numèrica i tipus no estimables", async () => {
    const alias = `DEMO-E2E${Date.now() % 1_000_000}`;
    await successful(await context.request.post(apiUrl("/auth/register"), {
      data: { alias, password: "contrasenya-de-prova-1", name: "Prova" } }));
    await successful(await context.request.put(apiUrl("/consents"), {
      data: { health: true, weather: false, research: false } }));
    await page.goto(origin);
    await target("welcome-resume").click();
    await page.getByTestId("disease-ms").click();
    await page.getByRole("button", { name: "Salta les preguntes", exact: true }).click();
    await target("prediction-card").waitFor();
    const { current } = await successful(await api("/predictions"));
    assert.equal(typeof current.score, "number", "Historial buit: el score continua sent numèric");
    assert.equal(current.type_scope, "unavailable");
    assert(current.episode_types.every((item) => item.share === null && item.probability === null));
    await target("types-unavailable").waitFor();
    assert.equal(await target("prediction-types").filter({ hasText: "%" }).count(), 0, "Sense percentatges per tipus fora de la demo");
    await noOverflow("Avui (compte nou)");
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
