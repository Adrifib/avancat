// Daily-log reminders at 390×844 and desktop, with fictitious accounts only.
// From the repo root, with the frontend built and the backend on a temporary database and throwaway keys:
//   export $(python -m backend.reminders.vapid) DEMA_VAPID_SUBJECT=mailto:prova@example.org DEMA_REMINDERS_SCHEDULER=0
//   DEMA_DB_PATH=/tmp/reminders-e2e.db python -m uvicorn backend.app:app --port 8000
//   node frontend/tests/reminders/reminders-e2e.mjs
// DEMA_E2E_URL and CHROMIUM_PATH work as in frontend/tests/demo.mjs. SHOTS_DIR saves screenshots.
//
// The push service is the only simulated part: subscribe() returns a local subscription, so nothing leaves this
// machine. The push itself is a real browser event delivered to the real service worker through DevTools.
import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const mobile = { width: 390, height: 844 };
const apiUrl = (path) => `${origin}/api/v1${path}`;
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

/** Local PushManager: keeps the subscription across reloads, like the browser does. */
const FAKE_PUSH = () => {
  const KEY = "e2e-push";
  const read = () => JSON.parse(localStorage.getItem(KEY) || "null");
  const wrap = (data) => data && ({
    endpoint: data.endpoint, options: { userVisibleOnly: true },
    toJSON: () => data,
    unsubscribe: async () => {
      const mine = read()?.endpoint === data.endpoint;
      if (mine) localStorage.removeItem(KEY);
      return mine;
    },
  });
  const encode = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
  PushManager.prototype.getSubscription = async () => wrap(read());
  PushManager.prototype.subscribe = async ({ userVisibleOnly, applicationServerKey }) => {
    if (!userVisibleOnly || applicationServerKey.length !== 87) throw new DOMException("Clau no vàlida", "InvalidAccessError");
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    const data = {
      endpoint: `https://fcm.googleapis.com/fcm/send/fictici-${crypto.randomUUID()}`, expirationTime: null,
      keys: { p256dh: encode(await crypto.subtle.exportKey("raw", pair.publicKey)), auth: encode(crypto.getRandomValues(new Uint8Array(16))) },
    };
    localStorage.setItem(KEY, JSON.stringify(data));
    return wrap(data);
  };
};
/** The answer of the permission prompt, which cannot be pressed from a test. */
const PERMISSION = (answer) => {
  Object.defineProperty(Notification, "permission", { configurable: true, get: () => localStorage.getItem("e2e-permission") || "default" });
  Notification.requestPermission = async () => {
    if (answer !== "default") localStorage.setItem("e2e-permission", answer);
    return answer;
  };
};

async function openProfile(page) {
  const menu = page.getByTestId("nav-menu");
  const profile = page.getByTestId("nav-perfil");
  await menu.or(profile).first().waitFor();
  if (await menu.isVisible() && !await profile.isVisible()) await menu.click();
  await profile.click();
}

async function open({ viewport = mobile, permission = "granted", scripts = [FAKE_PUSH] } = {}) {
  const context = await browser.newContext({ viewport, locale: "ca-ES" });
  if (permission === "granted") await context.grantPermissions(["notifications"], { origin });
  for (const script of scripts) await context.addInitScript(script);
  await context.addInitScript(PERMISSION, permission);
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(origin);
  await page.getByTestId("welcome-demo").click();
  await openProfile(page);
  return { context, page };
}

const state = (page, value) => page.locator(`[data-testid=reminders][data-state=${value}]`).waitFor();
const status = async (context) => (await context.request.get(apiUrl("/reminders"))).json();
const local = (page) => page.evaluate(() => localStorage.getItem("e2e-push"));
const unsubscribed = (page) => page.waitForFunction(() => localStorage.getItem("e2e-push") === null);

const worker = (context) => context.serviceWorkers().find((item) => item.url().startsWith(`${origin}/sw.js`));
/** Taps the reminder (a new one if needed). Returns the address of the window it would open, if any. */
const tap = (context) => worker(context).evaluate(async () => {
  if (!(await self.registration.getNotifications()).length) await self.registration.showNotification("Prova");
  const [notification] = await self.registration.getNotifications();
  let address = null;
  self.clients.openWindow = async (url) => { address = url; };
  const event = new NotificationEvent("notificationclick", { notification });
  let work;
  event.waitUntil = (promise) => { work = promise; };
  self.dispatchEvent(event);
  await work;
  return address;
});

async function layout(page, name) {
  const block = page.getByTestId("reminders");
  await block.scrollIntoViewIfNeeded();
  const toggle = page.getByTestId("reminders-toggle");
  if (await toggle.count()) assert((await toggle.boundingBox()).height >= 44, `${name}: botó massa petit`);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name}: desbordament horitzontal`);
  if (process.env.SHOTS_DIR) await block.screenshot({ path: join(process.env.SHOTS_DIR, `${name}.png`) });
}

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
  const { context, page } = await open();

  await step("Els recordatoris neixen desactivats i no demanen permís sols", async () => {
    await state(page, "off");
    assert.equal(await page.evaluate(() => localStorage.getItem("e2e-permission")), null);
    assert.equal((await status(context)).active, false);
    assert.deepEqual(await page.locator(".reminders-slots li").allTextContents(), ["12:00", "18:00", "21:00"]);
    await layout(page, "mobil-desactivat");
  });

  await step("Activar amb el teclat i conservar-ho en recarregar", async () => {
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await page.getByTestId("reminders-toggle").focus();
    await page.keyboard.press("Enter");
    await state(page, "on");
    await page.getByTestId("reminders-notice").filter({ hasText: "T’avisarem" }).waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), "reminders-toggle");
    assert.equal((await status(context)).active, true);
    await layout(page, "mobil-activat");
    await page.reload();
    await openProfile(page);
    await state(page, "on");
    assert(await local(page));
  });

  await step("Rebre l’avís: text genèric, sense dades de la persona", async () => {
    const devtools = await context.newCDPSession(page);
    const registration = new Promise((resolve) => devtools.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      const found = registrations.find((item) => item.scopeURL === `${origin}/` && !item.isDeleted);
      if (found) resolve(found.registrationId);
    }));
    await devtools.send("ServiceWorker.enable");
    await devtools.send("ServiceWorker.deliverPushMessage", {
      origin, registrationId: await registration, data: JSON.stringify({ type: "checkin", text: "NO-HA-DE-SORTIR" }),
    });
    const shown = await page.waitForFunction(async () => {
      const [notification] = await (await navigator.serviceWorker.ready).getNotifications();
      return notification && { title: notification.title, body: notification.body, tag: notification.tag, data: notification.data };
    });
    assert.deepEqual(await shown.jsonValue(), {
      title: "Demà, millor", body: "Tens un moment per al registre d’avui?", tag: "dema-registre", data: null,
    });
    // A message notice is as generic as the reminder; an unknown one falls back to it.
    for (const [data, tag, body] of [
      [JSON.stringify({ type: "message", from: "NO-HA-DE-SORTIR" }), "dema-missatge", "Tens un missatge nou."],
      [JSON.stringify({ type: "test" }), "dema-prova", "Prova correcta: els avisos arriben a aquest dispositiu."],
      ["no és JSON", "dema-registre", "Tens un moment per al registre d’avui?"],
    ]) {
      await worker(context).evaluate(async () => { for (const item of await self.registration.getNotifications()) item.close(); });
      await devtools.send("ServiceWorker.deliverPushMessage", { origin, registrationId: await registration, data });
      const text = await page.evaluate(async (wanted) => {
        const registration = await navigator.serviceWorker.ready;
        for (let tries = 0; tries < 50; tries += 1) {
          const found = await registration.getNotifications();
          if (found.length === 1 && found[0].tag === wanted) return found[0].body;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        return null;
      }, tag);
      assert.equal(text, body);
    }
  });

  await step("Triar quins avisos es reben es conserva", async () => {
    const messages = page.getByTestId("reminders-messages");
    assert.equal(await messages.isChecked(), true);
    await messages.click();
    await page.getByTestId("reminders-notice").filter({ hasText: "Preferències desades" }).waitFor();
    assert.deepEqual([(await status(context)).checkin, (await status(context)).messages], [true, false]);
    await page.reload();
    await openProfile(page);
    await state(page, "on");
    assert.equal(await messages.isChecked(), false);
    await messages.click();
    await page.getByTestId("reminders-notice").filter({ hasText: "Preferències desades" }).waitFor();
    assert.equal((await status(context)).messages, true);
  });

  await step("La prova explica què ha respost el servei d’avisos", async () => {
    for (const [test, testId, text] of [
      [{ state: "sent", reason: null }, "reminders-notice", "Prova enviada"],
      [{ state: "failed", reason: "http_403" }, "reminders-error", "configuració del servidor"],
      [{ state: "failed", reason: "timeout" }, "reminders-error", "no ha enviat la prova"],
    ]) {
      const base = await status(context);
      await page.route("**/api/v1/reminders/test", (route) => route.fulfill({ status: 202, json: { ...base, test } }));
      await page.getByTestId("reminders-test").click();
      await page.getByTestId(testId).filter({ hasText: text }).waitFor();
      await page.unroute("**/api/v1/reminders/test");
    }
    await layout(page, "mobil-prova");
  });

  await step("Tocar l’avís obre Avui a la finestra que ja hi havia, sense perdre el diari", async () => {
    const before = await (await context.request.get(apiUrl("/daily"))).json();
    const [refreshed] = await Promise.all([
      page.waitForResponse((response) => response.url() === apiUrl("/auth/session")), // the current day, not a stale one
      tap(context),
    ]);
    assert(refreshed.ok());
    await page.locator("[data-testid=nav-avui][aria-current=page]").waitFor();
    assert.equal(new URL(page.url()).hash, "#/avui");
    assert.equal(context.pages().length, 1);
    assert.deepEqual(await (await context.request.get(apiUrl("/daily"))).json(), before);
    assert.equal(await worker(context).evaluate(async () => (await self.registration.getNotifications()).length), 0);
  });

  await step("Tocar l’avís quan la finestra no pot respondre hi torna a carregar Avui", async () => {
    await page.route("**/api/v1/auth/session", (route) => route.abort()); // the app stays in its error screen
    await page.reload();
    await page.getByTestId("retry").waitFor();
    await page.unroute("**/api/v1/auth/session");
    await tap(context);
    await page.locator("[data-testid=nav-avui][aria-current=page]").waitFor();
  });

  await step("Amb l’app tancada, i amb només /pro/ obert, l’avís obre una finestra a Avui", async () => {
    const pro = await context.newPage();
    await pro.goto(`${origin}/pro/`);
    await page.goto("about:blank");
    // A browser only opens windows after a real tap: record the address and load it here.
    const address = await tap(context);
    assert.equal(address, "/#/avui");
    assert.equal(new URL(pro.url()).pathname, "/pro/");
    await pro.close();
    await page.goto(origin + address);
    await page.locator("[data-testid=nav-avui][aria-current=page]").waitFor();
  });

  await step("Desactivar ho treu del servidor i del navegador", async () => {
    await openProfile(page);
    await state(page, "on");
    await page.getByTestId("reminders-toggle").click();
    await state(page, "off");
    assert.equal((await status(context)).active, false);
    assert.equal(await local(page), null);
  });

  await step("Retirar el permís de salut apaga els avisos; tornar-lo a donar no els encén", async () => {
    await page.getByTestId("reminders-toggle").click();
    await state(page, "on");
    await page.getByTestId("profile-health-toggle").click();
    await page.getByTestId("reminders").waitFor({ state: "detached" });
    await unsubscribed(page);
    await page.getByTestId("profile-health-toggle").click();
    // Restoring consent remounts the private app on Avui. The old Perfil tab
    // is still clickable while the PUT is pending.
    await page.getByTestId("nav-avui").waitFor();
    await openProfile(page);
    await state(page, "off");
    assert.equal((await status(context)).active, false);
  });

  await step("Tancar la sessió i entrar amb un altre compte no hereta els avisos", async () => {
    await page.getByTestId("reminders-toggle").click();
    await state(page, "on");
    await page.getByTestId("profile-logout").click();
    await page.getByTestId("welcome-demo").waitFor();
    await unsubscribed(page);
    await page.getByTestId("welcome-demo").click();
    await openProfile(page);
    await state(page, "off");
    assert.equal((await status(context)).active, false);
    await context.close();
  });

  await step("Permís denegat, pregunta ignorada i navegador sense suport", async () => {
    const denied = await open({ permission: "denied" });
    await state(denied.page, "off");
    await denied.page.getByTestId("reminders-toggle").press("Enter");
    await state(denied.page, "blocked");
    await denied.page.getByTestId("reminders-help").filter({ hasText: "bloquejats" }).waitFor();
    assert.equal(await denied.page.evaluate(() => document.activeElement?.dataset.testid), "reminders-help");
    assert.equal(await denied.page.getByTestId("reminders-toggle").count(), 0);
    assert.equal((await status(denied.context)).active, false);
    await layout(denied.page, "mobil-bloquejat");
    await denied.context.close();

    const ignored = await open({ permission: "default" });
    await state(ignored.page, "off");
    await ignored.page.getByTestId("reminders-toggle").click();
    await ignored.page.getByTestId("reminders-notice").filter({ hasText: "No has donat permís" }).waitFor();
    await state(ignored.page, "off");
    await ignored.context.close();

    const old = await open({ scripts: [() => { delete window.PushManager; }] });
    await state(old.page, "unsupported");
    assert.equal(await old.page.getByTestId("reminders-toggle").count(), 0);
    await old.page.getByTestId("reminders-help").filter({ hasText: "Chrome, Edge, Firefox o Safari" }).waitFor();
    await layout(old.page, "mobil-sense-suport");
    await old.context.close();

    // The Android app: Capacitor finds its bridge, and its WebView has no push service.
    const app = await open({ scripts: [() => { window.androidBridge = { postMessage() {} }; }] });
    await state(app.page, "unsupported");
    await app.page.getByTestId("reminders-help").filter({ hasText: "L’app d’Android encara no pot rebre avisos" }).waitFor();
    await app.context.close();
  });

  await step("Escriptori", async () => {
    const desktop = await open({ viewport: { width: 1280, height: 900 } });
    await state(desktop.page, "off");
    await desktop.page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await desktop.page.getByTestId("reminders-toggle").click();
    await state(desktop.page, "on");
    await layout(desktop.page, "escriptori-activat");
    await desktop.context.close();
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
