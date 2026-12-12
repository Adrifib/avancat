// Navegació del pacient: capçalera comuna, barra inferior, menú lateral i pàgines noves.
// Des de l'arrel, amb el frontend compilat: node frontend/tests/navigation/navigation-e2e.mjs
// Necessita l'app en marxa amb una BD d'un sol ús (DEMA_E2E_URL, per defecte http://127.0.0.1:8000).
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });

try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ca-ES", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const t = (id) => page.getByTestId(id);
  const menu = t("side-menu");
  const heading = (name) => page.getByRole("heading", { level: 1, name, exact: true });
  const openPage = async (id) => {
    await t("nav-menu").click();
    await t(`nav-${id}`).click();
    await menu.waitFor({ state: "detached" });
  };
  const noOverflow = async (where) => assert(await page.evaluate(async () => {
    await document.fonts.ready;
    return document.documentElement.scrollWidth <= innerWidth;
  }), `${where} desborda`);
  const tabs = () => page.locator(".tabbar .tab").evaluateAll((nodes) => nodes.map((node) => node.dataset.testid));

  await page.goto(origin);
  await t("welcome-demo").click();
  await t("today-streak").waitFor();
  assert.deepEqual(await tabs(), ["nav-avui", "nav-progress", "nav-costs", "nav-comunitat"]);
  assert.equal(await t("today-streak").count(), 1);
  assert.equal(await page.locator("main .brand-mark, main .streak").count(), 0, "Marca o ratxa duplicada a Avui");

  // Menú: ordre, focus, Escape, enrere i fons.
  await t("nav-menu").click();
  await menu.waitFor();
  assert.deepEqual(await menu.locator(".drawer-item").evaluateAll((nodes) => nodes.map((node) => node.dataset.testid)),
    ["nav-diari", "nav-informes", "nav-contacte", "nav-perfil"]);
  assert(await menu.evaluate((node) => node.contains(document.activeElement)), "El focus no entra al menú");
  for (let index = 0; index < 8; index += 1) await page.keyboard.press("Tab");
  assert(await menu.evaluate((node) => node.contains(document.activeElement)), "El focus s’escapa del menú");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), "nav-menu");
  await t("nav-menu").click();
  await menu.waitFor();
  await page.goBack();
  await menu.waitFor({ state: "detached" });
  await t("nav-menu").click();
  await page.mouse.click(370, 400);
  await menu.waitFor({ state: "detached" });

  // Pàgines, a l'amplada habitual i a 320 px.
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 640 }]) {
    await page.setViewportSize(viewport);
    await openPage("diari");
    await heading("Diari").waitFor();
    assert.equal(await t("reports").count(), 0);
    await noOverflow("Diari");
    await openPage("informes");
    await heading("Informes").waitFor();
    await t("reports").locator("a.report").first().waitFor();
    await noOverflow("Informes");
    await openPage("contacte");
    await heading("Contacte professional").waitFor();
    await t("care-relation-serra_neurologia").waitFor();
    await noOverflow("Contacte");
    await openPage("perfil");
    await heading("Perfil").waitFor();
    assert.equal(await page.locator("[data-testid^=care-relation-]").count(), 0);
    await noOverflow("Perfil");
    for (const id of ["progress", "costs", "comunitat", "avui"]) {
      await t(`nav-${id}`).click();
      assert.equal(await t(`nav-${id}`).getAttribute("aria-current"), "page");
      await t("today-streak").waitFor();
      await noOverflow(id);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });

  // Enrere des d'una pàgina del menú torna a Avui.
  await openPage("informes");
  await page.goBack();
  await t("prediction-card").waitFor();

  // Editar un dia des del Diari no ofereix l'assistent.
  await openPage("diari");
  await page.locator("[data-testid^=diary-entry-] button").first().click();
  await page.getByRole("dialog").getByRole("button", { name: "Desa el registre" }).waitFor();
  assert.equal(await t("assistant-open").count(), 0);
  await page.keyboard.press("Escape");

  // Sense permís de salut queden Comunitat, Contacte professional i Perfil.
  await openPage("perfil");
  await t("profile-health-toggle").click();
  await page.getByText("Has retirat el permís de salut.", { exact: false }).waitFor();
  assert.deepEqual(await tabs(), ["nav-comunitat"]);
  assert.equal(await t("today-streak").count(), 0);
  await t("nav-menu").click();
  assert.deepEqual(await menu.locator(".drawer-item").evaluateAll((nodes) => nodes.map((node) => node.dataset.testid)),
    ["nav-contacte", "nav-perfil"]);
  await t("nav-contacte").click();
  await t("care-relation-serra_neurologia").waitFor();
  assert.deepEqual(errors, []);
  console.log("✓ Capçalera, barra, menú lateral, pàgines, 320 px i accés sense permís de salut");
} finally {
  await browser.close();
}
