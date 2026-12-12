// Vista del metge (/pro/) amb pacients ficticis de les vuit malalties, des del navegador.
// Des de l'arrel: dependències de Python i del frontend, npm --prefix frontend run build i
//   node frontend/tests/doctor-pathologies.mjs
// Aixeca el seu propi backend amb una BD temporal, com pathologies.mjs.
//   DEMA_E2E_PYTHON, CHROMIUM_PATH  Python i Chromium (per defecte python3 i Chrome)
//   DEMA_E2E_STRICT=1               un recorregut pendent d'integració compta com a error
// Pendent d'integració conegut: la malaltia a la relació (backend/community). Es marca amb ○ i no falla sense
// DEMA_E2E_STRICT.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../", import.meta.url));
const python = process.env.DEMA_E2E_PYTHON || "python3";
const strict = process.env.DEMA_E2E_STRICT === "1";
const desktop = { width: 1280, height: 800 };
const password = randomBytes(12).toString("hex"); // només per als comptes d'aquesta execució
const stamp = randomBytes(3).toString("hex");

// Signe propi de cada malaltia (el que espera la prova, no el que diu el servidor).
const DISEASES = {
  ms: "vision_loss", alzheimer: "got_lost", parkinson: "freezing", als: "weak_cough",
  huntington: "involuntary_movements", duchenne: "mobility_change", mg: "droopy_eyelid", sma: "head_drop",
};
const CODES = Object.keys(DISEASES);
// Permisos individuals diferents per pacient: el metge ha de veure exactament els seus.
const PERMISSION_KEYS = ["daily", "episodes", "predictions", "costs", "reports"];
const permissionsFor = (index) => Object.fromEntries(PERMISSION_KEYS.map((key, position) =>
  [key, key === "reports" ? index % 2 === 0 : (index + position) % 3 === 0]));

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

async function run(browser, origin, database) {
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const external = new Set();

  async function newContext() {
    const context = await browser.newContext({ viewport: desktop, locale: "ca-ES", serviceWorkers: "block" });
    await context.route((url) => /^https?:$/.test(url.protocol) && url.origin !== origin, (route) => {
      external.add(new URL(route.request().url()).origin);
      return route.abort();
    });
    return context;
  }

  /** Client HTTP amb la seva pròpia cookie de sessió (pacient o professional). */
  function client(context) {
    const request = (method, path, data) => context.request.fetch(apiUrl(path), { method, data });
    async function json(method, path, data) {
      const response = await request(method, path, data);
      assert(response.ok(), `${method} ${path}: HTTP ${response.status()} ${await response.text()}`);
      return response.status() === 204 ? null : response.json();
    }
    return { request, json };
  }

  async function professional(index) {
    const context = await newContext();
    const http = client(context);
    const alias = `DEMO-MET${index}${stamp}`.toUpperCase(); // DEMO-[A-Z0-9]{4,16}
    const username = `pro_${index}_${stamp}`;
    await http.json("POST", "/auth/register", { alias, password, name: "Professional fictici", username });
    // Des de l'app ningú no es pot fer professional: el compte el crea i el verifica l'administració.
    const selfRequest = await http.request("POST", "/community/professional-request");
    assert.equal(selfRequest.status(), 403, "L’app no hauria de permetre demanar el rol professional");
    assert.equal((await selfRequest.json()).code, "role_change_forbidden");
    await promisify(execFile)(python, ["-m", "backend.community.admin", "verify", alias, "--db", database], { cwd: root });
    await context.close();
    return { alias, username };
  }

  /** Pacient fictici amb dades, informes, contacte, missatge i petició de medicació, vinculat al metge. */
  async function patient(code, index, doctor) {
    const context = await newContext();
    const http = client(context);
    const username = `p_${code}_${stamp}`;
    await http.json("POST", "/auth/register", { alias: `DEMO-P${index}${code.slice(0, 3)}${stamp}`.toUpperCase(), password, name: "Pacient fictici", username });
    const session = await http.json("PUT", "/consents", { health: true, weather: false, research: false });
    await http.json("PUT", "/profile", { complete: true, timezone: "Europe/Madrid", disease: code });
    const today = new Date(`${session.today}T12:00:00Z`);
    const monday = new Date(today);
    monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7) - 7);
    for (const offset of [0, 1, 2]) {
      const day = new Date(monday);
      day.setUTCDate(monday.getUTCDate() + offset);
      await http.json("PUT", `/daily/${day.toISOString().slice(0, 10)}`, { values: { fatigue: 2 }, usual: false, worsening: true });
    }
    const start = new Date(monday);
    start.setUTCDate(monday.getUTCDate() + 2);
    start.setUTCHours(9);
    await http.json("POST", "/episodes", {
      start_at: start.toISOString(), symptoms: [], intensity: 2, impact: 2, classification: "self_reported", notes: "",
      reported_type: code === "ms" ? "relapse" : "other", type_source: "suspected", crisis_signs: [DISEASES[code]],
    });
    return { code, index, username, context, http, marker: `Missatge fictici de ${username}`, medication: `Medicament fictici ${code}`,
      phone: `+34 600 000 ${String(100 + index)}`, permissions: permissionsFor(index) };
  }

  let doctor;
  let other;
  const patients = [];
  let page;
  const t = (id) => page.getByTestId(id);
  const detail = () => t("pro-detail");

  const ready = await step("Preparar dos metges i vuit pacients ficticis vinculats", async () => {
    doctor = await professional(1);
    other = await professional(2);
    const context = await newContext();
    page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const doctorHttp = client(context);
    await doctorHttp.json("POST", "/pro/auth/login", { username: doctor.username, password });
    for (const [index, code] of CODES.entries()) {
      const item = await patient(code, index, doctor);
      const relation = await doctorHttp.json("POST", "/pro/patients", { patient_username: item.username });
      item.relation = relation.id;
      await item.http.json("PUT", `/care/relations/${relation.id}`, { action: "accept" });
      await item.http.json("PUT", `/care/relations/${relation.id}/contact`, { phone: item.phone, preferred: "phone", notes: `Contacte de ${code}` });
      await item.http.json("PUT", `/care/relations/${relation.id}/permissions`, item.permissions);
      await item.http.json("POST", `/care/relations/${relation.id}/messages`, { body: item.marker });
      await item.http.json("POST", `/care/relations/${relation.id}/medication-requests`, { kind: "renewal", medication: item.medication, note: "" });
      item.detail = await doctorHttp.json("GET", `/pro/patients/${relation.id}`);
      patients.push(item);
    }
    await context.clearCookies();
  });
  if (!ready) return;

  await step("Entrar com a metge i veure els vuit pacients actius", async () => {
    await page.goto(`${origin}/pro/`);
    await page.getByLabel("Nom d’usuari", { exact: true }).fill(doctor.username);
    await page.getByLabel("Contrasenya", { exact: true }).fill(password);
    await t("pro-login-submit").click();
    for (const item of patients) await t(`pro-patient-${item.username}`).waitFor();
    assert.equal(await page.getByRole("region", { name: "Actius" }).locator("li").count(), CODES.length);
  });

  for (const item of patients) {
    const at = (name) => `[${item.code}] ${name}`;
    await step(at("Fitxa: xat, contacte, medicació i permisos només d’aquest pacient"), async () => {
      await t(`pro-patient-${item.username}`).click();
      await detail().getByText(item.username, { exact: true }).first().waitFor();
      const sheet = detail();
      await sheet.getByTestId("pro-chat").getByText(item.marker, { exact: true }).waitFor();
      const text = await sheet.innerText();
      for (const otherPatient of patients.filter((entry) => entry !== item)) {
        for (const foreign of [otherPatient.marker, otherPatient.phone, otherPatient.medication, otherPatient.username]) {
          assert(!text.includes(foreign), `La fitxa de ${item.username} mostra dades de ${otherPatient.username}: ${foreign}`);
        }
      }
      assert(text.includes(item.phone), "Falta el telèfon compartit");
      await sheet.getByTestId("pro-requests").getByText(item.medication).waitFor();
      const perms = await sheet.locator(".pro-perms li").allInnerTexts();
      for (const [key, label] of Object.entries({ daily: "Diari", episodes: "Episodis", predictions: "Predicció", costs: "Costos", reports: "Informes" })) {
        assert(perms.includes(`${label}: ${item.permissions[key] ? "autoritzat" : "no autoritzat"}`), `${label}: ${perms.join(" | ")}`);
      }
      const reply = `Resposta del metge a ${item.username}`;
      await sheet.getByTestId("pro-chat-body").fill(reply);
      await sheet.getByTestId("pro-chat-send").click();
      await sheet.getByText(reply, { exact: true }).waitFor();
      const messages = await item.http.json("GET", `/care/relations/${item.relation}/messages`);
      assert(messages.some((message) => message.body === reply && !message.mine), "El pacient no rep la resposta");
    });

    await step(at(item.permissions.reports ? "Informes PDF compartits amb l’etiqueta de la malaltia" : "Informes bloquejats sense permís"), async () => {
      const reports = detail().getByTestId("pro-reports");
      if (!item.permissions.reports) {
        await reports.getByTestId("pro-reports-locked").waitFor();
        assert.equal(await reports.locator("a.report").count(), 0);
        return;
      }
      const crisis = reports.locator("a.report-crisis").first();
      await crisis.waitFor();
      await reports.locator("a.report-weekly").first().waitFor();
      assert.equal((await crisis.locator(".report-kind").innerText()).trim(), item.code === "ms" ? "Brot" : "Episodi");
      if (item.code !== "ms") assert(!/\bbrot\b/i.test(await reports.innerText()), "Informes fora d’EM amb «brot»");
      for (const link of [crisis, reports.locator("a.report-weekly").first()]) {
        const response = await page.request.get(new URL(await link.getAttribute("href"), origin).href);
        assert.equal(response.headers()["content-type"], "application/pdf");
        assert.equal((await response.body()).subarray(0, 4).toString(), "%PDF");
      }
    });

    await step(at("Malaltia visible només amb permís"), async () => {
      if (!("disease" in item.detail)) throw new Pending("backend/community encara no envia la malaltia a la relació");
      const label = item.detail.disease_label;
      const shown = (await detail().innerText()).includes(label);
      assert.equal(shown, Boolean(item.detail.disease), "La fitxa no segueix el permís de la malaltia");
    });
  }

  await step("Canvi de pacient amb dades en pantalla: cap dada de l’anterior", async () => {
    const [first, second] = [patients[0], patients[1]];
    await t(`pro-patient-${first.username}`).click();
    await detail().getByText(first.marker, { exact: true }).waitFor();
    await t(`pro-patient-${second.username}`).click();
    await detail().getByText(second.marker, { exact: true }).waitFor();
    const text = await page.locator(".pro-detail").innerText();
    for (const foreign of [first.marker, first.phone, first.medication]) assert(!text.includes(foreign), `Queda a la fitxa: ${foreign}`);
  });

  const refresh = () => page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));

  await step("Permís d’informes retirat amb la fitxa oberta: es tanquen els informes", async () => {
    const item = patients.find((entry) => entry.permissions.reports);
    await t(`pro-patient-${item.username}`).click();
    await detail().getByTestId("pro-reports").locator("a.report").first().waitFor();
    await item.http.json("PUT", `/care/relations/${item.relation}/permissions`, { ...item.permissions, reports: false });
    await refresh();
    await detail().getByTestId("pro-reports-locked").waitFor();
    assert.equal(await detail().locator("a.report").count(), 0);
  });

  /** Una relació revocada no deixa rastre: ni a cap llista, ni fitxa, ni dades, i tota operació es bloqueja sense informació. */
  async function vanished(item) {
    await detail().waitFor({ state: "detached" });
    await t(`pro-patient-${item.username}`).waitFor({ state: "detached" });
    assert.equal(await page.getByRole("region", { name: "Finalitzats" }).count(), 0, "No hi ha d’haver secció de finalitzats");
    const secrets = [item.username, item.phone, item.marker, item.medication];
    if (item.detail.disease_label) secrets.push(item.detail.disease_label);
    const text = await page.locator("body").innerText();
    for (const secret of secrets) assert(!text.includes(secret), `Encara es veu: ${secret}`);
    const listed = await (await page.request.get(apiUrl("/pro/patients"))).json();
    assert(!listed.some((entry) => entry.id === item.relation), "El professional encara la té a la llista");
    const patientList = await item.http.json("GET", "/care/relations");
    assert(!patientList.some((entry) => entry.id === item.relation), "El pacient encara la té a la llista");
    const path = `/care/relations/${item.relation}`;
    const attempts = [
      ["GET", `/pro/patients/${item.relation}`, undefined, 404],
      ["GET", path, undefined, 404],
      ["PUT", path, { action: "revoke" }, 404],
      ["GET", `${path}/messages`, undefined, 404],
      ["POST", `${path}/messages`, { body: "No hauria d’arribar (fictici)." }, 404],
      ["GET", `${path}/medication-requests`, undefined, 404],
      ["GET", `/pro/patients/${item.relation}/reports`, undefined, null],
    ];
    for (const [method, url, data, expected] of attempts) {
      const response = await page.request.fetch(apiUrl(url), { method, data });
      if (expected) assert.equal(response.status(), expected, `${method} ${url}: HTTP ${response.status()}`);
      else assert(response.status() >= 400, `${method} ${url}: HTTP ${response.status()}`);
      const body = await response.text();
      for (const secret of secrets) assert(!body.includes(secret), `${method} ${url} revela ${secret}`);
    }
    for (const url of [path, `${path}/messages`, `${path}/medication-requests`]) {
      assert.equal((await item.http.request("GET", url)).status(), 404, `El pacient encara llegeix ${url}`);
    }
  }

  await step("Revocació amb la fitxa oberta: desapareix de les dues llistes sense deixar dades", async () => {
    const item = patients[2];
    await t(`pro-patient-${item.username}`).click();
    await detail().getByTestId("pro-contact").getByText(item.phone).waitFor();
    await item.http.json("PUT", `/care/relations/${item.relation}`, { action: "revoke" });
    await refresh();
    await vanished(item);
  });

  await step("Revocació detectada pel xat (sense esperar el refresc de la fitxa)", async () => {
    const item = patients[3];
    await t(`pro-patient-${item.username}`).click();
    await detail().getByTestId("pro-contact").getByText(item.phone).waitFor();
    await item.http.json("PUT", `/care/relations/${item.relation}`, { action: "revoke" });
    const chat = detail().getByTestId("pro-chat");
    await chat.getByTestId("pro-chat-body").fill("No hauria d’arribar (fictici).");
    const path = apiUrl(`/care/relations/${item.relation}/messages`);
    const [sent] = await Promise.all([
      page.waitForResponse((response) => response.request().method() === "POST" && response.url() === path),
      chat.getByTestId("pro-chat-send").click(),
    ]);
    assert.equal(sent.status(), 404, `L’enviament després de revocar ha retornat HTTP ${sent.status()}`);
    assert.equal(await chat.getByRole("listitem").filter({ hasText: "No hauria d’arribar" }).count(), 0, "El missatge rebutjat surt al xat");
    await refresh();
    await vanished(item);
  });

  await step("Canvi de sessió amb una fitxa oberta: l’altre metge no veu res de l’anterior", async () => {
    const item = patients[4];
    await t(`pro-patient-${item.username}`).click();
    await detail().getByText(item.marker, { exact: true }).waitFor();
    await t("pro-logout").click();
    await t("pro-login").waitFor();
    await page.getByLabel("Nom d’usuari", { exact: true }).fill(other.username);
    await page.getByLabel("Contrasenya", { exact: true }).fill(password);
    await t("pro-login-submit").click();
    await t("pro-identity").getByText(other.username, { exact: true }).waitFor();
    await page.getByText("Encara no tens pacients associats.").waitFor();
    const text = await page.locator("body").innerText();
    for (const entry of patients) {
      for (const foreign of [entry.username, entry.marker, entry.phone, entry.medication]) assert(!text.includes(foreign), `Visible després del canvi: ${foreign}`);
    }
    for (const entry of patients) {
      assert.equal((await page.request.get(apiUrl(`/pro/patients/${entry.relation}`))).status(), 404, "Un altre metge accedeix a la relació");
    }
  });

  await step("Cap petició del navegador a serveis externs", async () => {
    assert.deepEqual([...external], []);
  });
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-doctor-"));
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
    await run(browser, origin, database);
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
