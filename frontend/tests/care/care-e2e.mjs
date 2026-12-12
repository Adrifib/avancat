// Lado paciente de la web de profesionales, de punta a punta y con datos ficticios.
// Desde la raíz: dependencias de Python y del frontend, npm --prefix frontend run build y
//   node frontend/tests/care/care-e2e.mjs
// Levanta su propio backend con una BD temporal. DEMA_E2E_PYTHON y CHROMIUM_PATH eligen Python y Chromium.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };

async function step(name, perform) {
  try {
    await perform();
    console.log(`✓ ${name}`);
  } catch (error) {
    console.log(`✗ ${name}`);
    throw error;
  }
}

async function run(browser, origin) {
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const patientContext = await browser.newContext({ viewport: phone, locale: "ca-ES" });
  const proContext = await browser.newContext({ viewport: desktop, locale: "ca-ES" });
  const patient = await patientContext.newPage();
  const pro = await proContext.newPage();
  patient.setDefaultTimeout(10_000);
  pro.setDefaultTimeout(10_000);
  const p = (id) => patient.getByTestId(id);
  const d = (id) => pro.getByTestId(id);
  const sheet = p("care-sheet");
  let patientName;
  let proName;
  let relationId;

  async function noOverflow(where) {
    const width = await patient.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth;
    });
    assert(width <= phone.width, `${where} desborda a ${phone.width}px (${width})`);
    if (await sheet.count()) {
      const box = await sheet.evaluate((node) => ({ width: node.clientWidth, content: node.scrollWidth }));
      assert(box.content <= box.width, `${where}: la fitxa desborda`);
    }
  }

  // Les seccions del menú lateral s'obren sempre passant pel botó de la capçalera.
  async function openPage(id) {
    await p("nav-menu").click();
    await p(`nav-${id}`).click();
    await p("side-menu").waitFor({ state: "detached" });
  }

  async function openRelation() {
    await p("nav-avui").click();
    await openPage("contacte");
    const item = p(`care-relation-${proName}`);
    await item.waitFor();
    return item;
  }

  // Contacte professional amb la llista de relacions ja carregada (la demo sempre hi té serra_neurologia).
  async function openRelationsPage() {
    await p("nav-avui").click();
    await openPage("contacte");
    await p("care-relation-serra_neurologia").waitFor();
  }

  async function openProPatient() {
    await pro.goto(`${origin}/pro/`);
    await d(`pro-patient-${patientName}`).click();
    await d("pro-chat").waitFor();
  }

  await step("Pacient a 390 px i professional fictici a /pro/ amb el seu contacte", async () => {
    await patient.goto(origin);
    const [demo] = await Promise.all([
      patient.waitForResponse((response) => response.url() === apiUrl("/auth/demo")),
      p("welcome-demo").click(),
    ]);
    assert(demo.ok());
    await p("nav-menu").waitFor();
    const me = await (await patientContext.request.get(apiUrl("/community/me"))).json();
    patientName = me.username;
    assert(patientName, "La demo del pacient ha de tenir nom d’usuari");

    await pro.goto(`${origin}/pro/`);
    const [session] = await Promise.all([
      pro.waitForResponse((response) => response.url() === apiUrl("/pro/auth/demo")),
      d("pro-demo").click(),
    ]);
    proName = (await session.json()).username;
    assert(proName, "La demo professional ha de tenir nom d’usuari");
    const contact = await proContext.request.put(apiUrl("/pro/me/contact"), {
      data: { center: "Centre fictici de neurologia", phone: "+34 600 000 000", email: null, hours: "Dimarts de 9 a 13" } });
    assert(contact.ok());
  });

  await step("Demo: Avui mostra l’equip sanitari fictici amb missatges i la invitació pendent", async () => {
    await p("nav-avui").click();
    const card = p("care-card");
    await card.getByText("El teu equip sanitari", { exact: true }).waitFor();
    await p("care-chat-serra_neurologia").getByText("2 missatges nous", { exact: true }).waitFor();
    await p("care-card-invite-roca_infermeria").waitFor();
    await noOverflow("Avui amb l’equip sanitari");
    await p("care-chat-serra_neurologia").click();
    await p("care-chat").getByText("Sóc la teva neuròloga de demo", { exact: false }).waitFor();
    await p("care-pro-contact").getByText("Dimarts i dijous de 9 a 13", { exact: true }).waitFor();
    await p("care-chat-body").fill("Ho apunto al diari, gràcies. (fictici)");
    await p("care-chat-send").click();
    await p("care-chat").getByText("Ho apunto al diari, gràcies. (fictici)", { exact: true }).waitFor();
    await sheet.getByRole("button", { name: "Torna", exact: true }).first().click();
    await p("care-chat-serra_neurologia").getByText("Obre el xat", { exact: true }).waitFor();
    await p("care-card-invite-roca_infermeria").getByRole("button", { name: "Accepta", exact: true }).click();
    await p("care-chat-roca_infermeria").waitFor();
  });

  await step("Avui explica què prediu i permet marcar un brot amb els seus signes", async () => {
    await p("nav-avui").click();
    await p("prediction-what-short").getByText("un brot, un pseudobrot o una fatiga extrema", { exact: false }).waitFor();
    await p("prediction-what").locator("summary").click();
    await p("prediction-what").getByText("Pseudobrot:", { exact: true }).waitFor();
    await p("crisis-open").click();
    await p("episode-crisis").waitFor();
    assert.equal(await p("episode-crisis-yes").getAttribute("aria-pressed"), "true");
    await p("sign-hearing_loss").click();
    await p("sign-double_vision").click();
    await p("episode-crisis-notes").fill("Des d’aquest matí sento poc per l’orella esquerra. (fictici)");
    await noOverflow("Marcar un brot");
    const [saved] = await Promise.all([
      patient.waitForResponse((response) => response.url() === apiUrl("/episodes") && response.request().method() === "POST"),
      patient.getByRole("button", { name: "Desa l’episodi", exact: true }).click(),
    ]);
    assert.equal(saved.status(), 200);
    const episode = await saved.json();
    assert.deepEqual(episode.crisis_signs, ["hearing_loss", "double_vision"]);
    assert.equal(episode.reported_type, "relapse");
    await p(`episode-signs-${episode.id}`).getByText("Pèrdua d’audició, Visió doble", { exact: false }).waitFor();
    // Després de desar: avís opcional a l'equip pel xat, amb els signes i el que explica el pacient.
    await p("brot-notify").getByText("Brot desat", { exact: true }).waitFor();
    await noOverflow("Avisar l’equip");
    const [sent] = await Promise.all([
      patient.waitForResponse((response) => response.url().endsWith("/messages") && response.request().method() === "POST"),
      p("brot-notify-serra_neurologia").click(),
    ]);
    const message = await sent.json();
    assert.match(message.body, /possible brot/);
    assert.match(message.body, /pèrdua d’audició, visió doble/);
    assert.match(message.body, /orella esquerra/);
    await p("brot-notified-serra_neurologia").waitFor();
    await patient.getByRole("button", { name: "Tanca", exact: true }).click();
  });

  await step("Informes: PDF del més recent al més antic, amb el brot nou", async () => {
    await openPage("diari");
    assert.equal(await p("reports").count(), 0, "Els informes ja no són al Diari");
    await openPage("informes");
    const list = p("reports");
    await list.scrollIntoViewIfNeeded();
    await p("reports-sharing").getByText("Els veu: serra_neurologia.", { exact: true }).waitFor();
    const links = list.locator("a.report");
    await links.first().waitFor();
    const ids = await links.evaluateAll((nodes) => nodes.map((node) => node.dataset.testid));
    assert(ids.filter((id) => id.startsWith("report-weekly-")).length >= 3, `Falten informes setmanals: ${ids}`);
    assert.equal(ids.filter((id) => id.startsWith("report-crisis-")).length, 2, `Calen dues crisis: ${ids}`);
    const ends = ids.map((id) => id.slice(-10));
    assert.deepEqual(ends, [...ends].sort().reverse(), "Del més recent al més antic");
    const response = await patient.request.get(new URL(await links.first().getAttribute("href"), origin).href);
    assert.equal(response.headers()["content-type"], "application/pdf");
    await noOverflow("Informes");
  });

  await step("Foto de perfil pujada i fòrum tipus xat amb avatars", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGNwqtmKFTEMLQkAISRcwdF07R4AAAAASUVORK5CYII=", "base64");
    await openPage("perfil");
    await p("avatar-input").setInputFiles({ name: "foto.png", mimeType: "image/png", buffer: png });
    await p("avatar-picker").getByText("Foto de perfil desada.", { exact: true }).waitFor();
    await p("avatar-picker").locator("img.avatar").waitFor();
    await p("nav-comunitat").click();
    // Els canals oberts i el de la pròpia malaltia admeten publicar; la resta de malalties són de lectura.
    const channels = await (await patient.request.get(apiUrl("/forum/channels"))).json();
    const open = ["general", "consells", "experiencies", "fora-de-context"];
    const own = channels.find((channel) => channel.can_post && !open.includes(channel.id));
    assert(own, `La demo del pacient ha de poder publicar al canal de la seva malaltia: ${JSON.stringify(channels)}`);
    for (const id of open) assert.equal(channels.find((channel) => channel.id === id)?.can_post, true, `${id} ha d’admetre pacients`);
    const foreign = channels.find((channel) => !channel.can_post && !channel.professional_only);
    assert(foreign, "Hi ha d’haver algun canal d’una altra malaltia només de lectura");
    await patient.getByRole("button", { name: "General", exact: true }).click();
    const stream = patient.getByRole("list", { name: "Publicacions" });
    await stream.locator(".avatar-generated").first().waitFor();
    await patient.getByLabel("Escriu una publicació", { exact: true }).fill("Hola des de General (fictici)");
    await patient.getByRole("button", { name: "Publica", exact: true }).click();
    await stream.getByRole("article").filter({ hasText: "Hola des de General (fictici)" }).waitFor();
    await patient.getByRole("button", { name: "Torna als canals", exact: true }).click();
    await patient.locator(`button[aria-labelledby="forum-channel-${foreign.id}"]`).click();
    await patient.getByText("Pots llegir aquest canal, però no publicar-hi ni respondre.").waitFor();
    assert.equal(await patient.getByLabel("Escriu una publicació", { exact: true }).count(), 0);
    const denied = await patient.request.post(apiUrl(`/forum/channels/${foreign.id}/posts`), { data: { body: "No permès (fictici)", reply_to: null } });
    assert.equal(denied.status(), 403);
    const promote = await patient.request.post(apiUrl("/community/professional-request"));
    assert.equal(promote.status(), 403, "Un pacient no es pot declarar professional");
    await patient.getByRole("button", { name: "Torna als canals", exact: true }).click();
    await patient.locator(`button[aria-labelledby="forum-channel-${own.id}"]`).click();
    await patient.getByLabel("Escriu una publicació", { exact: true }).fill("Hola a tothom! (missatge fictici)");
    await patient.getByRole("button", { name: "Publica", exact: true }).click();
    const mine = stream.getByRole("article").filter({ hasText: "Hola a tothom! (missatge fictici)" });
    await mine.locator("img.avatar").waitFor();
    await noOverflow("Fòrum tipus xat");
    await patient.getByRole("button", { name: "Torna als canals", exact: true }).click();
  });

  await step("Pestanya Fòrum a la barra inferior, sense desbordar a 360 px", async () => {
    await patient.setViewportSize({ width: 360, height: 780 });
    await p("nav-comunitat").click();
    await patient.getByRole("heading", { name: "Canals", exact: true }).waitFor();
    await patient.getByRole("button", { name: "Informació de professionals", exact: true }).waitFor();
    const nav = await patient.locator(".tabbar").evaluate((node) => ({ width: node.clientWidth, content: node.scrollWidth }));
    assert(nav.content <= nav.width, "La barra inferior desborda a 360 px");
    const width = await patient.evaluate(() => document.documentElement.scrollWidth);
    assert(width <= 360, `Fòrum desborda a 360 px (${width})`);
    await patient.setViewportSize(phone);
  });

  await step("El professional convida el pacient pel seu username des de la web", async () => {
    await pro.reload();
    await d("pro-invite").getByRole("textbox").fill(patientName);
    const [created] = await Promise.all([
      pro.waitForResponse((response) => response.url() === apiUrl("/pro/patients") && response.request().method() === "POST"),
      d("pro-invite").getByRole("button").click(),
    ]);
    assert.equal(created.status(), 201);
    relationId = (await created.json()).id;
    await d(`pro-patient-${patientName}`).filter({ hasText: "Esperant resposta" }).waitFor();
  });

  await step("El pacient veu la invitació a Contacte professional i l’accepta", async () => {
    const item = await openRelation();
    await item.getByTestId("care-invite").filter({ hasText: "No es comparteix cap dada clínica" }).waitFor();
    await noOverflow("Invitació");
    await item.getByTestId("care-accept").click();
    await item.getByText("Activa", { exact: true }).waitFor();
    assert.equal(await item.getByTestId("care-invite").count(), 0);
  });

  await step("Xat en les dues direccions", async () => {
    await p(`care-relation-${proName}`).getByTestId("care-open").click();
    await sheet.waitFor();
    await p("care-reports-locked").waitFor();
    await p("care-chat-body").fill("Hola, aquesta setmana he dormit malament. (missatge fictici)");
    await p("care-chat-send").click();
    await p("care-chat").getByText("aquesta setmana he dormit malament", { exact: false }).waitFor();
    await noOverflow("Fitxa del professional");

    await openProPatient();
    await d("pro-chat").getByText("aquesta setmana he dormit malament", { exact: false }).waitFor();
    // No hi ha botó «Actualitza»: el xat ha d'arribar sol.
    assert.equal(await p("care-chat").getByRole("button", { name: "Actualitza" }).count(), 0);
  });

  await step("Xat en directe: dues sessions obertes reben sense clic en menys de 3 s", async () => {
    const LIMIT = 3_000;
    const once = async (where, text) =>
      assert.equal(await where.getByText(text, { exact: true }).count(), 1, `«${text}» ha d'aparèixer una sola vegada`);
    async function arrives(from, to, text) {
      const started = Date.now();
      await from(text);
      await to.getByText(text, { exact: true }).waitFor({ timeout: LIMIT });
      const elapsed = Date.now() - started;
      assert(elapsed < LIMIT, `«${text}» ha trigat ${elapsed} ms`);
    }

    // El pacient té un esborrany a mig escriure mentre el professional respon.
    const draft = "Esborrany a mig escriure, encara no enviat (fictici)";
    await p("care-chat-body").fill(draft);
    const reply = "Gràcies per avisar. En parlem a la propera visita. (resposta fictícia)";
    await arrives(async (text) => {
      await d("pro-chat-body").fill(text);
      await d("pro-chat-send").click();
    }, p("care-chat"), reply);
    assert.equal(await p("care-chat-body").inputValue(), draft, "L'esborrany del pacient s'ha de conservar");

    // I a la inversa: el professional rep el del pacient sense recarregar.
    const back = "D'acord, fins aleshores. (fictici)";
    await arrives(async (text) => {
      await p("care-chat-body").fill(text);
      await p("care-chat-send").click();
    }, d("pro-chat"), back);

    // Enviaments simultanis: cap es perd ni es duplica a cap de les dues bandes.
    const fromPatient = "Simultani del pacient (fictici)";
    const fromPro = "Simultani del professional (fictici)";
    await p("care-chat-body").fill(fromPatient);
    await d("pro-chat-body").fill(fromPro);
    await Promise.all([p("care-chat-send").click(), d("pro-chat-send").click()]);
    for (const text of [fromPatient, fromPro]) {
      await p("care-chat").getByText(text, { exact: true }).waitFor({ timeout: LIMIT });
      await d("pro-chat").getByText(text, { exact: true }).waitFor({ timeout: LIMIT });
    }

    // Unes quantes lectures més (amb marge enrere del cursor) no han de duplicar res.
    await patient.waitForTimeout(3_500);
    for (const text of [reply, back, fromPatient, fromPro]) {
      await once(p("care-chat"), text);
      await once(d("pro-chat"), text);
    }
    assert.equal(await p("care-chat-body").inputValue(), "");
  });

  await step("Petició de medicació: el pacient la fa i el professional la respon", async () => {
    await sheet.getByText("És una sol·licitud administrativa; l’app no recomana medicació.", { exact: true }).waitFor();
    await sheet.getByLabel("Tipus", { exact: true }).selectOption("renewal");
    await p("care-med-name").fill("Medicament fictici A");
    await sheet.getByLabel("Nota (opcional)", { exact: true }).fill("Se m’acaba la setmana que ve.");
    await p("care-med-send").click();
    await p("care-requests").getByText("Medicament fictici A", { exact: true }).waitFor();
    await p("care-requests").getByTestId("care-request-status").filter({ hasText: "Pendent" }).waitFor();

    await openProPatient();
    const request = d("pro-requests").locator("li").filter({ hasText: "Medicament fictici A" });
    await request.getByLabel("Resposta a Medicament fictici A").selectOption("needs_visit");
    await request.getByLabel("Comentari (opcional)").fill("Ho revisem dimarts a la consulta.");
    await request.getByRole("button", { name: "Respon" }).click();
    await d("pro-requests").getByText("Cal una visita", { exact: true }).waitFor();

    await sheet.getByRole("button", { name: "Torna", exact: true }).first().click();
    await p(`care-relation-${proName}`).getByTestId("care-open").click();
    await p("care-requests").getByTestId("care-request-status").filter({ hasText: "Cal una visita" }).waitFor();
    await p("care-requests").getByText("Resposta: Ho revisem dimarts a la consulta.", { exact: true }).waitFor();
  });

  await step("Contacte: el del professional es veu i el del pacient arriba només a ell", async () => {
    await p("care-pro-contact").getByText("Centre fictici de neurologia", { exact: true }).waitFor();
    await p("care-contact-phone").fill("+34 611 111 111");
    await sheet.getByLabel("Preferència", { exact: true }).selectOption("phone");
    await p("care-contact-save").click();
    await sheet.getByText("Contacte desat.", { exact: true }).waitFor();
    await openProPatient();
    await d("pro-contact").getByText("+34 611 111 111", { exact: true }).waitFor();
    await d("pro-contact").getByText("Telèfon", { exact: true }).first().waitFor();
  });

  await step("Missatges no llegits a la llista del pacient", async () => {
    await sheet.getByRole("button", { name: "Torna", exact: true }).first().click();
    const sent = await proContext.request.post(apiUrl(`/care/relations/${relationId}/messages`), { data: { body: "Recordatori fictici." } });
    assert.equal(sent.status(), 201);
    const item = await openRelation();
    await item.getByLabel("1 missatges nous").waitFor();
    await item.getByTestId("care-open").click();
    await p("care-chat").getByText("Recordatori fictici.", { exact: true }).waitFor();
  });

  await step("Revocar amb confirmació fa desaparèixer la relació per a les dues parts", async () => {
    await p("care-revoke").click();
    await p("care-revoke-confirm").click();
    await sheet.waitFor({ state: "detached" });
    await p(`care-relation-${proName}`).waitFor({ state: "detached" });
    const blocked = await proContext.request.post(apiUrl(`/care/relations/${relationId}/messages`), { data: { body: "No hauria d’arribar." } });
    assert.equal(blocked.status(), 404);
    assert.equal((await proContext.request.get(apiUrl(`/pro/patients/${relationId}`))).status(), 404);
    const list = await (await proContext.request.get(apiUrl("/pro/patients"))).json();
    assert(!list.some((item) => item.id === relationId), "La relació revocada no surt a la llista professional");
    // També després de refrescar, a l'app i a la web.
    await patient.reload();
    await openRelationsPage();
    assert.equal(await p(`care-relation-${proName}`).count(), 0);
    await pro.goto(`${origin}/pro/`);
    await d("pro-overview").waitFor();
    assert.equal(await d(`pro-patient-${patientName}`).count(), 0);
  });

  await step("Tornar a vincular no recupera permisos, contacte ni xat anteriors", async () => {
    await pro.reload();
    await d("pro-invite").getByRole("textbox").fill(patientName);
    const [created] = await Promise.all([
      pro.waitForResponse((response) => response.url() === apiUrl("/pro/patients") && response.request().method() === "POST"),
      d("pro-invite").getByRole("button").click(),
    ]);
    assert.equal(created.status(), 201);
    const item = await openRelation();
    await item.getByTestId("care-accept").click();
    await item.getByText("Activa", { exact: true }).waitFor();
    const detail = await (await proContext.request.get(apiUrl(`/pro/patients/${relationId}`))).json();
    assert.equal(detail.patient_contact, null);
    assert(!Object.values(detail.permissions).some(Boolean), "Els permisos comencen tancats");
    assert.deepEqual(await (await proContext.request.get(apiUrl(`/care/relations/${relationId}/messages`))).json(), []);
    await openProPatient();
    assert.equal(await d("pro-chat").getByText("aquesta setmana he dormit malament", { exact: false }).count(), 0);
    // El professional la finalitza des de la web: desapareix de la fitxa i de la llista del pacient.
    await pro.getByRole("button", { name: "Finalitza la relació", exact: true }).click();
    await d("pro-revoke-confirm").click();
    await d("pro-overview").waitFor();
    await d(`pro-patient-${patientName}`).waitFor({ state: "detached" });
    assert.equal((await proContext.request.get(apiUrl(`/pro/patients/${relationId}`))).status(), 404);
    // Després de recarregar la web tampoc no torna.
    const [listed] = await Promise.all([
      pro.waitForResponse((response) => response.url() === apiUrl("/pro/patients") && response.request().method() === "GET"),
      pro.reload(),
    ]);
    assert(!(await listed.json()).some((item) => item.id === relationId), "La relació finalitzada no surt a la llista professional");
    await d("pro-overview").waitFor();
    assert.equal(await d(`pro-patient-${patientName}`).count(), 0);
    await patient.reload();
    await openRelationsPage();
    assert.equal(await p(`care-relation-${proName}`).count(), 0);
  });

  await patientContext.close();
  await proContext.close();
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-care-"));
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
