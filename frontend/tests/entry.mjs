// The first screen of the web: opening it always lets you choose (demo, new account, sign in), even with a session open.
// Same preparation as demo.mjs: frontend built, backend on a temporary database, DEMA_E2E_URL and CHROMIUM_PATH.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const viewport = { width: 390, height: 844 };
let browser;

async function open(context, address = "/") {
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin + address);
  return page;
}
const choices = async (page) => {
  await page.getByTestId("welcome-demo").waitFor();
  await page.getByRole("button", { name: "Crea un compte fictici" }).waitFor();
  await page.getByRole("button", { name: "Ja tinc compte" }).waitFor();
};
const inside = (page) => page.getByTestId("nav-avui").waitFor();
const account = async (context) => {
  const response = await context.request.get(`${origin}/api/v1/auth/session`);
  return response.ok() ? (await response.json()).user.id : null;
};

let stepName = "Obrir Chromium";
async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
  const context = await browser.newContext({ viewport, locale: "ca-ES" });
  let page;
  let demo;

  await step("Primera visita: la pantalla inicial, sense cap sessió per continuar", async () => {
    page = await open(context);
    await choices(page);
    assert.equal(await page.getByTestId("welcome-resume").count(), 0);
  });

  await step("Entrar a la demo i recarregar no torna a la pantalla inicial", async () => {
    await page.getByTestId("welcome-demo").click();
    await inside(page);
    await page.reload();
    await inside(page);
    demo = await account(context);
  });

  await step("Tornar a obrir la web mostra la pantalla inicial sense tancar la sessió", async () => {
    await page.close();
    page = await open(context);
    await choices(page);
    assert.equal(await page.getByTestId("nav-avui").count(), 0);
    assert.equal(await account(context), demo);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "desbordament horitzontal");
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/entrada.png`, fullPage: true });
  });

  await step("Continuar recupera el mateix compte", async () => {
    await page.getByTestId("welcome-resume").click();
    await inside(page);
    assert.equal(await account(context), demo);
    await page.reload();
    await inside(page);
  });

  await step("Escriure l’adreça a la mateixa pestanya també torna a la pantalla inicial", async () => {
    await page.goto(origin);
    await choices(page);
    await page.reload();
    await choices(page);
  });

  await step("Un avís obre l’app directament", async () => {
    const notice = await open(context, "/#/avui");
    await inside(notice);
    await notice.close();
  });

  await step("Crear un compte o entrar-hi substitueix la sessió anterior; equivocar-se no la tanca", async () => {
    const alias = `DEMO-E${Date.now().toString(36).toUpperCase()}`;
    const stale = await open(context);
    await choices(stale);
    const other = await open(context);
    await other.getByRole("button", { name: "Crea un compte fictici" }).click();
    await other.getByLabel("Identificador").fill(alias);
    await other.getByLabel("Contrasenya").fill("contrasenya fictícia");
    await other.getByRole("button", { name: "Crea el compte" }).click();
    await other.getByRole("heading", { name: "Els teus permisos" }).waitFor();
    const created = await account(context);
    assert(created && created !== demo);
    await other.close();
    await stale.getByTestId("welcome-resume").click();
    await stale.getByTestId("profile-logout").waitFor(); // the new account, not the demo this tab had loaded
    assert.equal(await stale.getByTestId("nav-avui").count(), 0);
    await stale.close();

    const again = await open(context);
    await again.getByRole("button", { name: "Ja tinc compte" }).click();
    await again.getByLabel("Identificador").fill(alias);
    await again.getByLabel("Contrasenya").fill("contrasenya dolenta");
    await again.getByRole("button", { name: "Entra", exact: true }).click();
    await again.getByRole("alert").waitFor();
    assert.equal(await account(context), created);
    await again.getByLabel("Contrasenya").fill("contrasenya fictícia");
    await again.getByRole("button", { name: "Entra", exact: true }).click();
    await again.getByTestId("profile-logout").click(); // without the health consent the app opens on Perfil
    await choices(again);
    assert.equal(await again.getByTestId("welcome-resume").count(), 0);
    assert.equal(await account(context), null);
  });
  await context.close();

  await step("L’app instal·lada conserva l’entrada directa", async () => {
    const installed = await browser.newContext({ viewport, locale: "ca-ES" });
    await installed.addInitScript(() => {
      const real = window.matchMedia.bind(window);
      window.matchMedia = (query) => (query === "(display-mode: standalone)" ? { matches: true } : real(query));
    });
    const first = await open(installed);
    await first.getByTestId("welcome-demo").click();
    await inside(first);
    await first.close();
    await inside(await open(installed));
    await installed.close();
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
