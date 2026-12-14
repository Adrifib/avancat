// Fòrum per malaltia des del navegador amb dos pacients ficticis de malalties diferents (ELA i miastènia).
// Des de l'arrel: dependències de Python i del frontend, npm --prefix frontend run build i
//   node frontend/tests/forum-diseases.mjs
// Aixeca el seu propi backend amb una BD temporal, com pathologies.mjs.
//   DEMA_E2E_PYTHON, CHROMIUM_PATH  Python i Chromium (per defecte python3 i Chrome)
//   DEMA_E2E_STRICT=1               un recorregut pendent d'integració compta com a error
// Cobreix el que pathologies.mjs no fa: llegir el que ha escrit l'altre pacient, respondre al canal propi i
// canviar d'usuari dins la mateixa pestanya sense que quedin el redactor ni els permisos de l'anterior.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const python = process.env.DEMA_E2E_PYTHON || "python3";
const strict = process.env.DEMA_E2E_STRICT === "1";
const phone = { width: 390, height: 844 };
const password = randomBytes(12).toString("hex");
const stamp = randomBytes(3).toString("hex");
// Canals oberts a tots els pacients, a més del de la seva malaltia.
const OPEN = ["general", "consells", "experiencies", "fora-de-context"];

const results = [];
const note = (mark, kind, name, detail = "") => {
  results.push({ kind, name });
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ""}`);
};
class Pending extends Error {}
async function step(name, perform) {
  try {
    await perform();
    note("✓", "passed", name);
    return true;
  } catch (error) {
    if (error instanceof Pending) note("○", "pending", name, `pendent d’integració: ${error.message}`);
    else note("✗", "failed", name, error.message);
    return false;
  }
}

async function run(browser, origin) {
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const external = new Set();
  const context = await browser.newContext({ viewport: phone, locale: "ca-ES", serviceWorkers: "block" });
  await context.route((url) => /^https?:$/.test(url.protocol) && url.origin !== origin, (route) => {
    external.add(new URL(route.request().url()).origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const t = (id) => page.getByTestId(id);
  const button = (name) => page.getByRole("button", { name, exact: true });
  const request = (method, path, data) => context.request.fetch(apiUrl(path), { method, data });
  async function json(method, path, data) {
    const response = await request(method, path, data);
    assert(response.ok(), `${method} ${path}: HTTP ${response.status()} ${await response.text()}`);
    return response.status() === 204 ? null : response.json();
  }

  /** Pacient fictici amb la malaltia triada; deixa la sessió oberta en aquest context. */
  async function patient(code) {
    const user = { code, alias: `DEMO-F${code}${stamp}`.toUpperCase(), username: `f_${code}_${stamp}` };
    await json("POST", "/auth/register", { alias: user.alias, password, name: "Pacient fictici", username: user.username });
    await json("PUT", "/consents", { health: true, weather: false, research: false });
    await json("PUT", "/profile", { complete: true, timezone: "Europe/Madrid", disease: code });
    return user;
  }

  /** Canvi d'usuari dins la mateixa pestanya: surt des de Perfil i entra amb el formulari, sense recarregar. */
  async function switchTo(user) {
    await t("nav-menu").click();
    await t("nav-perfil").click();
    await t("profile-logout").click();
    await t("welcome-demo").waitFor();
    await button("Ja tinc compte").click();
    await page.locator("#alias").fill(user.alias);
    await page.locator("#password").fill(password);
    await button("Entra").click();
    await t("nav-comunitat").waitFor();
  }

  async function open(channel) {
    const path = `/forum/channels/${channel}/posts`;
    const [read] = await Promise.all([
      page.waitForResponse((item) => item.request().method() === "GET" && item.url().startsWith(apiUrl(path))),
      page.locator(`button[aria-labelledby="forum-channel-${channel}"]`).click(),
    ]);
    assert.equal(read.status(), 200, `No es pot llegir ${channel}`);
    await page.getByRole("list", { name: "Publicacions", exact: true }).waitFor();
  }

  async function locked(channel, parent) {
    await page.locator(".forum-locked").waitFor();
    assert.equal(await page.locator("#forum-body").count(), 0, `${channel}: hi ha redactor`);
    assert.equal(await button("Respon").count(), 0, `${channel}: es pot respondre`);
    const path = `/forum/channels/${channel}/posts`;
    assert.equal((await request("POST", path, { body: "No s’hauria de publicar (fictici)." })).status(), 403);
    if (parent) assert.equal((await request("POST", path, { body: "Resposta no permesa (fictici).", reply_to: parent })).status(), 403);
  }

  async function publish(channel, body) {
    await page.locator("#forum-body").fill(body);
    const [response] = await Promise.all([
      page.waitForResponse((item) => item.request().method() === "POST" && item.url() === apiUrl(`/forum/channels/${channel}/posts`)),
      page.locator("form.forum-composer button[type=submit]").click(),
    ]);
    assert.equal(response.status(), 201, `Publicar a ${channel}: HTTP ${response.status()}`);
    const post = await response.json();
    await page.getByRole("article").filter({ hasText: body }).waitFor();
    return post;
  }

  let als;
  let mg;
  const posts = {};
  const ready = await step("Dos pacients ficticis, d’ELA i de miastènia", async () => {
    mg = await patient("mg");
    await context.clearCookies();
    als = await patient("als");
    const channels = await json("GET", "/forum/channels");
    for (const code of ["als", "mg"]) {
      if (!channels.some((channel) => channel.id === code)) throw new Pending("backend/community encara no té canals per malaltia");
    }
    assert.deepEqual(channels.filter((channel) => channel.can_post).map((channel) => channel.id).sort(), [...OPEN, "als"].sort());
    await page.goto(origin);
    await t("welcome-resume").click();
    await t("nav-comunitat").click();
  });
  if (!ready) return;

  await step("ELA publica al seu canal i només llegeix el de miastènia", async () => {
    await open("als");
    posts.als = await publish("als", `Hola des del canal d’ELA (fictici ${stamp})`);
    await button("Torna als canals").click();
    await open("mg");
    await locked("mg");
  });

  await step("Canvi a miastènia a la mateixa pestanya: llegeix ELA sense poder-hi escriure ni respondre", async () => {
    await switchTo(mg);
    await t("nav-comunitat").click();
    const channels = await json("GET", "/forum/channels");
    assert.deepEqual(channels.filter((channel) => channel.can_post).map((channel) => channel.id).sort(), [...OPEN, "mg"].sort());
    await open("als");
    await page.getByRole("article").filter({ hasText: posts.als.body }).waitFor();
    await locked("als", posts.als.id);
    await button("Torna als canals").click();
  });

  await step("Miastènia publica i respon al seu canal", async () => {
    await open("mg");
    posts.mg = await publish("mg", `Hola des del canal de miastènia (fictici ${stamp})`);
    await page.getByRole("article").filter({ hasText: posts.mg.body }).getByRole("button", { name: "Respon", exact: true }).click();
    await page.getByText("Resposta a", { exact: false }).waitFor();
    const reply = await publish("mg", `Resposta dins el canal de miastènia (fictici ${stamp})`);
    assert.equal(reply.reply_to, posts.mg.id);
    await page.locator(".forum-reply-ref").filter({ hasText: mg.username }).waitFor();
    await button("Torna als canals").click();
  });

  await step("Tornada a ELA: llegeix miastènia sense redactor i el canal propi continua obert", async () => {
    await switchTo(als);
    await t("nav-comunitat").click();
    await open("mg");
    await page.getByRole("article").filter({ hasText: posts.mg.body }).waitFor();
    await locked("mg", posts.mg.id);
    await button("Torna als canals").click();
    await open("als");
    await page.locator("#forum-body").waitFor();
    assert.equal(await button("Respon").count() > 0, true, "Al canal propi s’hi ha de poder respondre");
  });

  await step("Cap petició del navegador a serveis externs", async () => {
    assert.deepEqual([...external], []);
  });
  await context.close();
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-forum-diseases-"));
  const database = join(directory, "test.sqlite");
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("DEMA_")));
  const server = spawn(python, ["-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", "0"], {
    cwd: root,
    env: {
      ...env, DEMA_DB_PATH: database, DEMA_FRONTEND_PATH: join(root, "frontend", "dist"), DEMA_SECURE_COOKIES: "0",
      DEMA_WEATHER_MODE: "synthetic", DEMA_REMINDERS_SCHEDULER: "0", DEMA_SEED_POPULATION: "0", PYTHONDONTWRITEBYTECODE: "1",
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

  const total = (kind) => results.filter((item) => item.kind === kind).length;
  console.log(`\n${total("passed")} superats · ${total("failed")} fallats · ${total("pending")} pendents d’integració`);
  if (total("pending")) console.log("Els pendents no s’han comprovat: cal repetir la prova amb DEMA_E2E_STRICT=1 un cop integrat el backend.");
  if (total("failed") || (strict && total("pending"))) process.exitCode = 1;
}

await main();
