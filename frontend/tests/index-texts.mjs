// Textos de l'índex de tendència fora de l'EM (miastènia) a l'alta, a Perfil i a Avui, des del navegador.
// Des de l'arrel: dependències de Python i del frontend, npm --prefix frontend run build i
//   node frontend/tests/index-texts.mjs
// Aixeca el seu propi backend amb una BD temporal. DEMA_E2E_PYTHON i CHROMIUM_PATH com a pathologies.mjs.
// Comprova el que va trobar la revisió: la referència declarada no alimenta l'índex, què volen dir 0 i 100,
// quan s'ha calculat i quan es tornarà a calcular, l'avís del registre d'avui també amb dades insuficients,
// i que fora d'EM no es parla de dades simulades ni d'un model que aprèn de les confirmacions.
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
const phone = { width: 390, height: 844 };
const password = randomBytes(12).toString("hex");
const stamp = randomBytes(3).toString("hex");
const MISLEADING = [/com el teu dia habitual/i, /dades simulades/i, /aprèn de tu/i, /probabilitat estimada/i, /pròximes 24 h/i, /\bbrot\b/i];

const results = [];
const note = (mark, kind, name, detail = "") => {
  results.push({ kind, name });
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ""}`);
};
async function step(name, perform) {
  try {
    await perform();
    note("✓", "passed", name);
    return true;
  } catch (error) {
    note("✗", "failed", name, error.message);
    return false;
  }
}

async function run(browser, origin) {
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const context = await browser.newContext({ viewport: phone, locale: "ca-ES", serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const t = (id) => page.getByTestId(id);
  async function json(method, path, data) {
    const response = await context.request.fetch(apiUrl(path), { method, data });
    assert(response.ok(), `${method} ${path}: HTTP ${response.status()} ${await response.text()}`);
    return response.status() === 204 ? null : response.json();
  }
  const clean = (text, where) => {
    for (const pattern of MISLEADING) assert(!pattern.test(text), `${where}: text enganyós ${pattern}`);
  };
  let today;

  await step("Alta de miastènia: la referència no alimenta l’índex", async () => {
    await json("POST", "/auth/register", { alias: `DEMO-IDX${stamp}`.toUpperCase(), password, name: "Pacient fictici", username: `idx_${stamp}` });
    today = (await json("PUT", "/consents", { health: true, weather: false, research: false })).today;
    await page.goto(origin);
    await t("welcome-resume").click();
    await t("disease-mg").click();
    const usual = t("onboarding-usual-note");
    await usual.waitFor();
    assert.match(await usual.innerText(), /l’índex de tendència no la fa servir, només compara els registres del teu diari/);
    assert.doesNotMatch(await usual.innerText(), /previsió/);
    await t("onboarding-save").click();
    await t("brot-card").waitFor();
  });

  await step("Perfil: la referència queda al perfil però no compta per a l’índex", async () => {
    await t("nav-menu").click();
    await t("nav-perfil").click();
    const reference = t("profile-reference-note");
    await reference.waitFor();
    assert.match(await reference.innerText(), /l’índex de tendència no la fa servir/);
    assert.doesNotMatch(await reference.innerText(), /predicció compara/);
  });

  await step("Sense el registre d’avui (13 dies seguits): demana el registre i explica per què no hi ha xifra", async () => {
    const day = (offset) => { const date = new Date(`${today}T12:00:00Z`); date.setUTCDate(date.getUTCDate() - offset); return date.toISOString().slice(0, 10); };
    for (let offset = 13; offset >= 1; offset -= 1) {
      await json("PUT", `/daily/${day(offset)}`, { values: { fatigue: 0 }, usual: true, worsening: false });
    }
    await page.reload();
    const card = t("prediction-card");
    await card.waitFor();
    await t("prediction-needs-checkin").filter({ hasText: "Fes el registre d'avui per actualitzar l'índex." }).waitFor();
    assert.match(await t("prediction-empty").innerText(), /Falta el registre d’avui/);
    assert.match(await t("prediction-index-window").innerText(), /^Calculat el /);
    assert.equal(await t("prediction-gauge").count(), 0);
    clean(await page.locator("main").innerText(), "Avui sense registre");
  });

  await step("Amb el registre d’avui: 0–100 només d’empitjorament, data d’emissió i propera actualització", async () => {
    await json("PUT", `/daily/${today}`, { values: { fatigue: 3 }, usual: false, worsening: true });
    await page.reload();
    await t("prediction-gauge").waitFor();
    assert.match(await t("prediction-gauge-value").innerText(), /\/100$/);
    const window = await t("prediction-index-window").innerText();
    assert.match(window, /^Calculat el .+ · es manté fins al .+, quan es tornarà a calcular amb el diari$/);
    const scale = await t("prediction-index-scale").innerText();
    assert.match(scale, /0 = cap empitjorament detectat respecte dels dies anteriors \(també si has millorat\)/);
    assert.match(scale, /100 = l’empitjorament més gran de l’escala/);
    assert.match(scale, /No és una probabilitat ni un diagnòstic/);
    await page.getByText("Què indica aquest índex?").click();
    assert.match(await t("prediction-what").innerText(), /Es calcula un cop i es manté 24 hores/);
    const reading = page.getByTestId("prediction-uncertainty");
    assert.match(await reading.innerText(), /calculat només amb el teu diari/);
    assert.equal(await t("prediction-needs-checkin").count(), 0, "Amb finestra no cal demanar el registre");
    clean(await page.locator("main").innerText(), "Avui amb índex");
  });
  await context.close();
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-index-texts-"));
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
  console.log(`\n${total("passed")} superats · ${total("failed")} fallats`);
  if (total("failed")) process.exitCode = 1;
}

await main();
