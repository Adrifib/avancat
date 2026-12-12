// Web de professionals (/pro/) amb dades fictícies.
// Des de l'arrel: build del frontend, backend amb una BD temporal (DEMA_DB_PATH) i:
//   DEMA_DB_PATH=<la mateixa BD> node frontend/tests/pro/pro-e2e.mjs
// DEMA_E2E_URL, CHROMIUM_PATH i DEMA_E2E_PYTHON funcionen com a les altres proves.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

if (!process.env.DEMA_DB_PATH) {
  console.error("Cal DEMA_DB_PATH: la mateixa BD que fa servir el backend (per a la verificació administrativa).");
  process.exit(2);
}
const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const root = fileURLToPath(new URL("../../../", import.meta.url));
const desktop = { width: 1280, height: 800 };
const phone = { width: 390, height: 844 };
const stamp = Date.now() % 1_000_000;
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
  const context = await browser.newContext({ viewport: desktop, locale: "ca-ES" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const target = (id) => page.getByTestId(id);
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const noOverflow = async (where, tab = page, width = desktop.width) => {
    const scroll = await tab.evaluate(() => document.documentElement.scrollWidth);
    assert(scroll <= width, `${where}: amplada ${scroll} px a ${width} px`);
  };

  await step("Entrar a /pro/ sense encuesta: només usuari i contrasenya", async () => {
    await page.goto(`${origin}/pro/`);
    await target("pro-login").waitFor();
    assert.equal(await page.getByLabel("Nom d’usuari", { exact: true }).count(), 1);
    assert.equal(await page.getByLabel("Contrasenya", { exact: true }).count(), 1);
    assert.equal(await page.getByText(/esclerosi|encuesta|enquesta/i).count(), 0);
    await page.getByLabel("Nom d’usuari", { exact: true }).fill("no_existeix");
    await page.getByLabel("Contrasenya", { exact: true }).fill("incorrecta");
    await target("pro-login-submit").click();
    await page.getByText("El nom d’usuari o la contrasenya no són correctes.").waitFor();
  });

  await step("Demo professional fictícia: pacients actius i pendents", async () => {
    await target("pro-demo").click();
    await target("pro-identity").filter({ hasText: "Professional verificat" }).filter({ hasText: "fictici" }).waitFor();
    await target("pro-patient-marina_demo").waitFor();
    await target("pro-patient-jordi_demo").filter({ hasText: "Et demana seguiment" }).waitFor();
    await noOverflow("Pacients");
  });

  await step("Fitxa: xat, petició de medicació i contacte", async () => {
    await target("pro-patient-marina_demo").click();
    await target("pro-chat").getByText("més cansament a la tarda").waitFor();
    await target("pro-chat-body").fill("Missatge fictici de la prova");
    const [sent] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/messages")),
      target("pro-chat-send").click(),
    ]);
    assert.equal(sent.status(), 201);
    await target("pro-chat").getByText("Missatge fictici de la prova").waitFor();
    const requests = target("pro-requests");
    await requests.getByRole("combobox").first().selectOption("needs_visit");
    await requests.getByLabel("Comentari (opcional)").first().fill("Ho parlem a la visita");
    await requests.getByRole("button", { name: "Respon", exact: true }).first().click();
    await requests.getByText("Cal una visita").first().waitFor();
    await target("pro-contact").getByText("600 000 000").waitFor();
    await noOverflow("Fitxa");
  });

  await step("Informes del pacient: historial en PDF i pendents de llegir", async () => {
    const reports = target("pro-reports");
    await reports.getByTestId("pro-reports-unread").waitFor();
    const before = Number((await reports.getByTestId("pro-reports-unread").textContent()).match(/\d+/)[0]);
    assert(before >= 5, "La demo ha de tenir diverses setmanes d’informes i una crisi");
    const crisis = reports.locator('[data-testid^="pro-report-crisis-"]').first();
    await crisis.getByTestId("pro-report-unread").waitFor();
    const response = await page.request.get(new URL(await crisis.getAttribute("href"), origin).href);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()["content-type"], "application/pdf");
    assert((await response.body()).subarray(0, 5).toString() === "%PDF-");
    await page.reload();
    await target("pro-patient-marina_demo").click();
    await target("pro-reports").locator('[data-testid^="pro-report-crisis-"]').first().getByTestId("pro-report-read").waitFor();
    const after = Number((await target("pro-reports-unread").textContent()).match(/\d+/)[0]);
    assert.equal(after, before - 1);
  });

  await step("Acceptar el pacient que ho havia demanat", async () => {
    await target("pro-patient-jordi_demo").click();
    await target("pro-accept").click();
    await target("pro-chat").waitFor();
  });

  await step("Associar un pacient nou pel seu username; el pacient accepta i xategen", async () => {
    const patient = await browser.newContext();
    const username = `pacient_${stamp}`;
    const reg = await patient.request.post(apiUrl("/auth/register"), {
      data: { alias: `DEMO-PAT${stamp}`, password: "contrasenya fictícia", name: "Prova", username } });
    assert(reg.ok(), await reg.text());
    await target("pro-invite").getByRole("textbox").fill(username);
    await target("pro-invite").getByRole("button").click();
    await target("pro-invite").getByText(`Sol·licitud enviada a ${username}`).waitFor();
    await target(`pro-patient-${username}`).filter({ hasText: "Esperant resposta" }).waitFor();
    const [relation] = await (await patient.request.get(apiUrl("/care/relations"))).json();
    assert.equal(relation.can_answer, true);
    assert((await patient.request.put(apiUrl(`/care/relations/${relation.id}`), { data: { action: "accept" } })).ok());
    assert((await patient.request.post(apiUrl(`/care/relations/${relation.id}/messages`), { data: { body: "Hola des de l’app" } })).ok());
    await page.reload();
    await target(`pro-patient-${username}`).click();
    await target("pro-chat").getByText("Hola des de l’app").waitFor();
    // Cap dada privada ni clínica del pacient a la fitxa.
    const text = await target("pro-detail").innerText();
    for (const secret of [`DEMO-PAT${stamp}`, "Prova"]) assert(!text.includes(secret), `La fitxa mostra ${secret}`);
    await patient.close();
  });

  await step("Fòrum: publicar a Informació de professionals", async () => {
    await target("pro-tab-forum").click();
    await page.getByRole("button", { name: "Informació de professionals", exact: true }).click();
    await page.getByLabel("Escriu una publicació", { exact: true }).fill("Informació fictícia per a la prova");
    const [post] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/forum/channels/professionals/posts")),
      page.getByRole("button", { name: "Publica", exact: true }).click(),
    ]);
    assert.equal(post.status(), 201);
    await page.getByRole("article").filter({ hasText: "Informació fictícia per a la prova" }).filter({ hasText: "Professional verificat" }).waitFor();
  });

  await step("Professional real: verificació administrativa i accés amb username", async () => {
    const other = await browser.newContext({ viewport: phone });
    const username = `lluna_${stamp}`;
    const alias = `DEMO-PRO${stamp}`;
    assert((await other.request.post(apiUrl("/auth/register"), {
      data: { alias, password: "contrasenya fictícia", name: "Prova", username } })).ok());
    // Ningú es pot declarar professional des de l'app: el rol el dona l'eina administrativa.
    const promote = await other.request.post(apiUrl("/community/professional-request"));
    assert.equal(promote.status(), 403);
    assert.equal((await promote.json()).code, "role_change_forbidden");
    const tab = await other.newPage();
    tab.setDefaultTimeout(10_000);
    const admin = async (action) => {
      for (let attempt = 1; ; attempt++) {
        try {
          execFileSync(process.env.DEMA_E2E_PYTHON || "python", ["-m", "backend.community.admin", action, alias], {
            cwd: root, env: process.env, stdio: "pipe", encoding: "utf8" });
          return;
        } catch (error) {
          // La BD pot estar bloquejada un instant pel servidor: es reintenta i, si no, es mostra el motiu.
          if (attempt === 3) throw new Error(`L’eina administrativa ha fallat: ${error.stderr || error.message}`);
          await tab.waitForTimeout(1000);
        }
      }
    };
    await admin("pending");
    await tab.goto(`${origin}/pro/`);
    await tab.getByTestId("pro-unverified").waitFor();
    await admin("verify");
    await tab.getByTestId("pro-logout").click();
    await tab.getByLabel("Nom d’usuari", { exact: true }).fill(username.toUpperCase());
    await tab.getByLabel("Contrasenya", { exact: true }).fill("contrasenya fictícia");
    await tab.getByTestId("pro-login-submit").click();
    await tab.getByTestId("pro-identity").filter({ hasText: "Professional verificat" }).waitFor();
    assert.equal(await tab.getByTestId("pro-identity").filter({ hasText: "fictici" }).count(), 0);
    await tab.getByTestId("pro-invite").waitFor();
    await noOverflow("Pacients a 390 px", tab, phone.width);
    await other.close();
  });

  await step("Un pacient no pot entrar a la web professional", async () => {
    const patient = await browser.newContext({ viewport: phone });
    assert((await patient.request.post(apiUrl("/auth/register"), {
      data: { alias: `DEMO-PAX${stamp}`, password: "contrasenya fictícia", name: "Prova", username: `pac_${stamp}` } })).ok());
    const tab = await patient.newPage();
    await tab.goto(`${origin}/pro/`);
    await tab.getByTestId("pro-login").waitFor();
    await tab.getByLabel("Nom d’usuari", { exact: true }).fill(`pac_${stamp}`);
    await tab.getByLabel("Contrasenya", { exact: true }).fill("contrasenya fictícia");
    await tab.getByTestId("pro-login-submit").click();
    await tab.getByText("El nom d’usuari o la contrasenya no són correctes.").waitFor();
    await patient.close();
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
