// Ajust al telèfon i botó «enrere» del sistema, amb dades fictícies.
// Des de l'arrel: npm --prefix frontend run build i node frontend/tests/mobile/mobile.mjs
// Cada mida es prova també com un navegador antic que no entén les unitats dvh.
// DEMA_E2E_PYTHON i CHROMIUM_PATH trien Python i Chromium; DEMA_E2E_SHOTS desa captures en una carpeta.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const PHONES = [
  { name: "320x568", width: 320, height: 568 },
  { name: "360x640", width: 360, height: 640 },
  { name: "412x915", width: 412, height: 915 },
  { name: "640x320 apaïsat", width: 640, height: 320 },
];
const KEYBOARD = 260;
// Barra inferior fixa; la resta de destinacions s'obren des del menú lateral (nav-menu).
const TABS = ["nav-avui", "nav-progress", "nav-costs", "nav-comunitat"];
const MENU = ["nav-diari", "nav-informes", "nav-contacte", "nav-perfil"];
let failures = 0;

async function step(name, perform) {
  try {
    await perform();
    console.log(`✓ ${name}`);
  } catch (error) {
    failures += 1;
    console.log(`✗ ${name}\n    ${String(error.message).split("\n").slice(0, 3).join("\n    ")}`);
  }
}

async function open(browser, origin, viewport, { old = false } = {}) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height }, locale: "ca-ES", hasTouch: true, isMobile: true,
    serviceWorkers: "block",
  });
  if (old) {
    // Un navegador sense dvh ignora la declaració sencera.
    await context.route("**/*.css", async (route) => {
      const response = await route.fetch();
      const body = (await response.text()).replace(/[\w-]+:[^;{}]*\ddvh[^;{}]*;?/g, "");
      await route.fulfill({ response, body });
    });
  }
  const page = await context.newPage();
  page.setDefaultTimeout(6_000);
  await page.goto(origin);
  await page.getByTestId("welcome-demo").click();
  await page.getByTestId("nav-menu").waitFor();
  await page.getByTestId("crisis-open").waitFor();
  return { context, page };
}

const shot = async (page, name) => {
  if (!process.env.DEMA_E2E_SHOTS) return;
  await page.waitForTimeout(350); // final de les animacions
  await page.screenshot({ path: join(process.env.DEMA_E2E_SHOTS, `${name.replace(/[^\w-]+/g, "_")}.png`) });
};

/** El full cap a la pantalla, es pot desplaçar fins al final i el botó de tancar sempre es veu. */
async function checkSheet(page, closeName) {
  const body = page.locator(".sheet-body");
  await body.waitFor();
  await page.waitForTimeout(350); // animació d'obertura
  const measure = () => body.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return { top: box.top, bottom: box.bottom, screen: innerHeight, client: node.clientHeight, scroll: node.scrollHeight,
      overflowX: node.scrollWidth - node.clientWidth, page: document.documentElement.scrollWidth - innerWidth };
  });
  const size = await measure();
  assert(size.top >= 0 && size.bottom <= size.screen + 1, `El full surt de la pantalla: ${JSON.stringify(size)}`);
  assert(size.overflowX <= 0 && size.page <= 0, `Desborda a l'ample: ${JSON.stringify(size)}`);
  assert(size.scroll > size.client, "El contingut llarg ha de tenir desplaçament propi");
  const closeVisible = async (where) => {
    const box = await page.locator(".sheet-head").getByRole("button", { name: closeName, exact: true }).boundingBox();
    assert(box && box.y >= 0 && box.y + box.height <= size.screen, `${where}: no es veu el botó de tancar (${JSON.stringify(box)})`);
  };
  await closeVisible("A dalt");
  await body.evaluate((node) => { node.scrollTop = node.scrollHeight; });
  await page.waitForTimeout(50);
  await closeVisible("A baix");
  const last = await body.locator(":scope > :last-child").evaluate((node) => node.getBoundingClientRect().bottom);
  assert(last <= size.screen, `L'última acció queda tallada (${last} > ${size.screen})`);
  await body.evaluate((node) => { node.scrollTop = 0; });
}

async function screens(browser, origin) {
  for (const phone of PHONES) for (const old of [false, true]) {
    const label = `${phone.name}${old ? " sense dvh" : ""}`;
    const { context, page } = await open(browser, origin, phone, { old });
    const t = (id) => page.getByTestId(id);
    await step(`${label}: les pestanyes caben a l'ample`, async () => {
      const ids = await page.locator(".tabbar [data-testid^=nav-]").evaluateAll((nodes) => nodes.map((node) => node.dataset.testid));
      assert.deepEqual(ids, TABS, "Barra inferior: només Avui, Progrés, Costos i Comunitat");
      const menu = await t("nav-menu").boundingBox();
      assert(menu && menu.y >= 0 && menu.x >= 0 && menu.x + menu.width <= phone.width, `El botó de menú no es veu: ${JSON.stringify(menu)}`);
      const tabs = await page.locator(".tabbar .tab").evaluateAll((nodes) => nodes.map((node) => {
        const text = node.lastElementChild.getBoundingClientRect();
        return { left: text.left, right: text.right, bottom: node.getBoundingClientRect().bottom };
      }));
      tabs.forEach((tab, index) => {
        assert(tab.left >= 0 && tab.right <= phone.width && tab.bottom <= phone.height, `Pestanya ${index} fora: ${JSON.stringify(tab)}`);
        if (index) assert(tab.left >= tabs[index - 1].right, `Les etiquetes ${index - 1} i ${index} se solapen`);
      });
      await shot(page, `${label}-avui`);
    });
    await step(`${label}: el menú lateral cap a la pantalla i es tanca`, async () => {
      await t("nav-menu").click();
      for (const id of MENU) {
        await t(id).scrollIntoViewIfNeeded();
        const box = await t(id).boundingBox();
        assert(box && box.x >= 0 && box.x + box.width <= phone.width && box.y >= 0 && box.y + box.height <= phone.height,
          `${id} fora de la pantalla: ${JSON.stringify(box)}`);
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert(overflow <= 0, `El menú desborda a l'ample (${overflow} px)`);
      await shot(page, `${label}-menu`);
      await page.keyboard.press("Escape");
      for (const id of MENU) await t(id).waitFor({ state: "hidden" });
      await page.waitForTimeout(150); // el tancament retira l'entrada de l'historial
    });
    await step(`${label}: la finestra de brot es pot recórrer, tancar i desar`, async () => {
      await t("crisis-open").click();
      await t("episode-crisis").waitFor();
      await shot(page, `${label}-brot`);
      await checkSheet(page, "Tanca");
      await page.locator(".sheet-head").getByRole("button", { name: "Tanca", exact: true }).click({ timeout: 2_000 });
      await page.locator(".sheet").waitFor({ state: "detached" });
    });
    if (await page.locator(".sheet").count()) await page.keyboard.press("Escape");
    await step(`${label}: el xat amb el professional s'ajusta i s'hi pot escriure amb el teclat obert`, async () => {
      await t("care-chat-serra_neurologia").click();
      await t("care-chat-body").waitFor();
      await t("care-contact").waitFor();
      await checkSheet(page, "Torna");
      await t("care-chat-body").scrollIntoViewIfNeeded();
      await shot(page, `${label}-xat`);
      await t("care-chat-body").tap();
      if (phone.height > 500) {
        // El teclat tapa la part de baix: com a iOS, només canvia el visualViewport.
        await page.evaluate((keyboard) => {
          const view = window.visualViewport;
          const height = innerHeight - keyboard;
          Object.defineProperty(view, "height", { configurable: true, get: () => height });
          view.dispatchEvent(new Event("resize"));
        }, KEYBOARD);
        await page.waitForTimeout(300);
        const visible = phone.height - KEYBOARD;
        for (const id of ["care-chat-body", "care-chat-send"]) {
          const box = await t(id).boundingBox();
          assert(box.y >= 0 && box.y + box.height <= visible + 1, `${id} queda sota el teclat (${box.y + box.height} > ${visible})`);
        }
        assert(!(await page.locator(".tabbar").isVisible()), "La barra de pestanyes s'ha d'amagar amb el teclat obert");
        await shot(page, `${label}-xat-teclat`);
      }
      await t("care-chat-body").fill("Missatge de prova (fictici)");
      await t("care-chat-send").click();
      await t("care-chat").getByText("Missatge de prova (fictici)", { exact: true }).waitFor();
      const list = await page.locator(".care-messages").evaluate((node) => node.scrollHeight - node.clientHeight - node.scrollTop);
      assert(list <= 2, "L'últim missatge ha de quedar a la vista");
    });
    await step(`${label}: el redactor de Comunitat no queda sota les pestanyes`, async () => {
      if (await page.locator(".sheet").count()) await page.keyboard.press("Escape");
      await page.evaluate(() => { document.activeElement?.blur(); delete window.visualViewport.height; window.visualViewport.dispatchEvent(new Event("resize")); });
      await t("nav-comunitat").click();
      const own = await page.evaluate(async () => (await (await fetch("/api/v1/forum/channels")).json()).find((item) => item.can_post).name);
      await page.locator(".forum-channel").filter({ has: page.getByText(own, { exact: true }) }).click();
      await page.locator(".forum-composer").waitFor();
      // A mig llegir, amb el redactor enganxat a baix; en apaïsat no s'enganxa i és al final.
      await page.evaluate((y) => scrollTo(0, y), phone.height < 400 ? 1e6 : 200);
      await page.waitForTimeout(100);
      const [composer, tabbar] = [await page.locator(".forum-composer").boundingBox(), await page.locator(".tabbar").boundingBox()];
      assert(composer.y + composer.height <= tabbar.y + 1, `El redactor queda tapat: ${composer.y + composer.height} > ${tabbar.y}`);
      await shot(page, `${label}-comunitat`);
    });
    await context.close();
  }
}

async function back(browser, origin) {
  const { context, page } = await open(browser, origin, { width: 390, height: 780 });
  const t = (id) => page.getByTestId(id);
  const goBack = () => page.evaluate(() => { history.back(); }).then(() => page.waitForTimeout(250));
  const depth = () => page.evaluate(() => history.state?.demaDepth ?? 0);
  const menuClosed = async () => {
    for (const id of MENU) await t(id).waitFor({ state: "hidden" });
    await page.waitForTimeout(150);
  };
  /** Les destinacions del menú lateral s'hi marquen amb aria-current; tancar-lo no deixa passos a l'historial. */
  const current = async (id) => {
    await page.waitForTimeout(150);
    assert(page.url().startsWith(origin), `Ha sortit de l'app: ${page.url()}`);
    if (!MENU.includes(id)) {
      assert.equal(await t(id).getAttribute("aria-current"), "page", `S'esperava ${id}`);
      return;
    }
    const before = await depth();
    await t("nav-menu").click();
    assert.equal(await t(id).getAttribute("aria-current"), "page", `S'esperava ${id}`);
    await page.keyboard.press("Escape");
    await menuClosed();
    assert.equal(await depth(), before, "Tancar el menú ha de retirar la seva entrada de l'historial");
  };
  const go = async (id) => {
    if (MENU.includes(id)) await t("nav-menu").click();
    await t(id).click();
    if (MENU.includes(id)) await menuClosed();
  };

  await step("Enrere des de cada destinació (pestanyes i menú) torna a Avui", async () => {
    for (const id of ["nav-diari", "nav-comunitat", "nav-costs", "nav-progress", "nav-informes", "nav-contacte", "nav-perfil"]) {
      await go(id);
      await current(id);
      await goBack();
      await current("nav-avui");
    }
  });
  await step("Enrere amb el menú lateral obert només el tanca", async () => {
    await go("nav-costs");
    await t("nav-menu").click();
    await t("nav-perfil").waitFor();
    await goBack();
    await menuClosed();
    await current("nav-costs");
    await goBack();
    await current("nav-avui");
    assert.equal(await depth(), 0);
  });
  await step("Enrere després de passar per unes quantes pestanyes torna a Avui d'un sol cop", async () => {
    for (const id of ["nav-diari", "nav-costs", "nav-informes", "nav-perfil"]) await go(id);
    await goBack();
    await current("nav-avui");
    assert.equal(await depth(), 0);
  });
  await step("Enrere tanca el brot i el xat sense sortir", async () => {
    await t("crisis-open").click();
    await t("episode-crisis").waitFor();
    await goBack();
    await page.locator(".sheet").waitFor({ state: "detached" });
    await current("nav-avui");
    await t("care-chat-serra_neurologia").click();
    await t("care-chat-body").waitFor();
    await goBack();
    await page.locator(".sheet").waitFor({ state: "detached" });
    await current("nav-avui");
  });
  await step("Tancar amb el botó no deixa passos de més a l'historial", async () => {
    for (let round = 0; round < 3; round += 1) {
      await t("crisis-open").click();
      await t("episode-crisis").waitFor();
      await page.locator(".sheet-head").getByRole("button", { name: "Tanca", exact: true }).click();
      await page.waitForTimeout(150);
      assert.equal(await depth(), 0);
    }
    for (let round = 0; round < 3; round += 1) {
      await t("nav-menu").click();
      await t("nav-perfil").waitFor();
      await page.keyboard.press("Escape");
      await menuClosed();
      assert.equal(await depth(), 0, "Obrir i tancar el menú no deixa passos");
    }
    await go("nav-diari");
    await t("nav-avui").click();
    await page.waitForTimeout(150);
    assert.equal(await depth(), 0);
  });
  await step("Enrere dins de Comunitat: canal → canals → Avui", async () => {
    await t("nav-comunitat").click();
    await page.locator(".forum-channel").first().click();
    await page.locator(".forum-channel-view").waitFor();
    await goBack();
    await page.locator(".forum-channel-view").waitFor({ state: "detached" });
    await current("nav-comunitat");
    await goBack();
    await current("nav-avui");
  });
  await step("Enrere surt d'un joc i torna a Progrés, i després a Avui", async () => {
    await t("nav-progress").click();
    await t("play-daily").click();
    await page.locator("dialog.game-room").waitFor();
    await goBack();
    await page.locator("dialog.game-room").waitFor({ state: "detached" });
    await current("nav-progress");
    await goBack();
    await current("nav-avui");
  });
  await step("El xat obert des de Contacte torna a Contacte", async () => {
    await go("nav-contacte");
    await t("care-relation-serra_neurologia").getByRole("button", { name: /xat/i }).first().click();
    await page.getByTestId("care-sheet").waitFor();
    await goBack();
    await page.getByTestId("care-sheet").waitFor({ state: "detached" });
    await t("care-relation-serra_neurologia").waitFor();
    await current("nav-contacte");
  });
  await context.close();
}

async function run(browser, origin) {
  await screens(browser, origin);
  await back(browser, origin);
  assert.equal(failures, 0, `${failures} proves fallades`);
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-mobil-"));
  const server = spawn(process.env.DEMA_E2E_PYTHON || (process.platform === "win32" ? "python" : "python3"),
    ["-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", "0"], {
      cwd: root,
      env: {
        ...process.env,
        DEMA_DB_PATH: join(directory, "test.sqlite"),
        DEMA_FRONTEND_PATH: join(root, "frontend", "dist"),
        DEMA_SECURE_COOKIES: "0",
        PYTHONDONTWRITEBYTECODE: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  const closed = new Promise((resolve) => server.once("close", resolve));
  let browser;
  let log = "";
  let timer;
  try {
    const origin = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("El servidor de proves no s’ha iniciat a temps.")), 20_000);
      const read = (chunk) => {
        log += chunk;
        const address = log.match(/Uvicorn running on (http:\/\/127\.0\.0\.1:\d+)/);
        if (address) resolve(address[1]);
      };
      server.stdout.on("data", read);
      server.stderr.on("data", read);
      server.once("error", reject);
      server.once("close", (code) => reject(new Error(`El servidor de proves ha acabat amb codi ${code}.`)));
    });
    clearTimeout(timer);
    browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
    await run(browser, origin);
  } catch (error) {
    console.error(log.slice(-3000));
    throw error;
  } finally {
    clearTimeout(timer);
    await browser?.close();
    server.kill();
    await closed;
    await rm(directory, { recursive: true, force: true });
  }
}

await main();
