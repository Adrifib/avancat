// Recorregut mòbil de les vuit malalties, amb comptes ficticis i sense serveis externs.
// Des de l'arrel: dependències de Python i del frontend, npm --prefix frontend run build i
//   node frontend/tests/pathologies.mjs
// Aixeca el seu propi backend amb una BD temporal. Vegeu docs/pathologies-e2e.md.
//   DEMA_E2E_PYTHON, CHROMIUM_PATH  Python i Chromium (per defecte python3 i Chrome)
//   DEMA_E2E_DISEASES=als,mg        només aquestes malalties
//   DEMA_E2E_STRICT=1               un recorregut pendent d'integració compta com a error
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
const python = process.env.DEMA_E2E_PYTHON || (process.platform === "win32" ? "python" : "python3");
const strict = process.env.DEMA_E2E_STRICT === "1";
const phone = { width: 390, height: 844 };
const desktop = { width: 1280, height: 800 };
const password = randomBytes(12).toString("hex"); // només per als comptes d'aquesta execució
const stamp = randomBytes(3).toString("hex").toUpperCase();

// El que s'espera de cada malaltia s'escriu aquí, i no es llegeix del servidor, perquè la prova el pugui contradir.
// own: símptoma propi; foreign: símptoma que no li pertoca; sign: signe propi d'un empitjorament.
const DISEASES = {
  ms: { label: "Esclerosi múltiple", own: "spasticity", foreign: "ptosis", sign: "vision_loss", event: "Crec que tinc un brot" },
  alzheimer: { label: "Alzheimer", own: "orientation", foreign: "spasticity", sign: "got_lost", event: "Noto un canvi important" },
  parkinson: { label: "Parkinson", own: "off_periods", foreign: "spasticity", sign: "freezing", event: "Tinc un període OFF o un empitjorament" },
  als: { label: "ELA", own: "swallowing", foreign: "spasticity", sign: "weak_cough", event: "Noto un empitjorament" },
  huntington: { label: "Huntington", own: "chorea", foreign: "spasticity", sign: "involuntary_movements", event: "Noto un empitjorament" },
  duchenne: { label: "Duchenne", own: "cough", foreign: "spasticity", sign: "mobility_change", event: "Noto un empitjorament" },
  mg: { label: "Miastènia", own: "ptosis", foreign: "spasticity", sign: "droopy_eyelid", event: "Noto més debilitat" },
  sma: { label: "Atròfia muscular espinal", own: "hand_use", foreign: "spasticity", sign: "head_drop", event: "Noto un empitjorament" },
};
const CODES = Object.keys(DISEASES);
// Canals on escriu qualsevol pacient amb nom d'usuari, a més del de la seva malaltia.
const OPEN_CHANNELS = ["general", "consells", "experiencies", "fora-de-context"];
const TYPES = {
  ms: ["", "relapse", "pseudo", "fatigue", "other"],
  rest: ["", "fatigue", "other"],
};

const selected = (process.env.DEMA_E2E_DISEASES || CODES.join(",")).split(",").map((code) => code.trim()).filter(Boolean);
for (const code of selected) assert(DISEASES[code], `Malaltia desconeguda a DEMA_E2E_DISEASES: ${code}`);

const results = [];
const note = (mark, kind, name, detail = "") => {
  results.push({ kind, name });
  console.log(`${mark} ${name}${detail ? ` — ${detail}` : ""}`);
};

/** Llançat per un recorregut quan el servidor encara no té la part que comprova. */
class Pending extends Error {}

/** Cada recorregut és independent: un error queda anotat i els altres continuen. Retorna si ha passat. */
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
const skip = (name, reason) => note("–", "skipped", name, `omès: ${reason}`);

async function run(browser, origin, database) {
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const external = new Set();

  async function newContext(viewport) {
    const context = await browser.newContext({ viewport, locale: "ca-ES", serviceWorkers: "block" });
    // Cap petició del navegador no surt de l'ordinador.
    await context.route((url) => /^https?:$/.test(url.protocol) && url.origin !== origin, (route) => {
      external.add(new URL(route.request().url()).origin);
      return route.abort();
    });
    return context;
  }

  /** Utilitats d'una pàgina amb la seva pròpia sessió. */
  function actor(context, page) {
    page.setDefaultTimeout(10_000);
    const request = (method, path, data) => context.request.fetch(apiUrl(path), { method, data });
    async function json(method, path, data) {
      const response = await request(method, path, data);
      assert(response.ok(), `${method} ${path}: HTTP ${response.status()}`);
      return response.json();
    }
    async function mutation(method, path, act) {
      const [response] = await Promise.all([
        page.waitForResponse((item) => item.request().method() === method && item.url() === apiUrl(path)),
        act(),
      ]);
      assert(response.ok(), `${method} ${path}: HTTP ${response.status()}`);
      return response.json();
    }
    return {
      context, page, request, json, mutation,
      t: (id) => page.getByTestId(id),
      button: (name) => page.getByRole("button", { name, exact: true }),
      async noOverflow(where) {
        const width = await page.evaluate(() => document.documentElement.scrollWidth);
        const limit = page.viewportSize().width;
        assert(width <= limit, `${where} desborda: ${width} px a ${limit} px`);
      },
    };
  }

  async function professional(index) {
    const context = await newContext(desktop);
    const user = actor(context, await context.newPage());
    const alias = `DEMO-PRO${index}${stamp}`;
    user.username = `pro_${index}_${stamp}`.toLowerCase();
    await user.json("POST", "/auth/register", { alias, password, name: "Professional fictici", username: user.username });
    // Des de l'app ningú no es pot fer professional: el compte el crea i el verifica l'administració.
    const selfRequest = await user.request("POST", "/community/professional-request");
    assert.equal(selfRequest.status(), 403, "L’app no hauria de permetre demanar el rol professional");
    assert.equal((await selfRequest.json()).code, "role_change_forbidden");
    await promisify(execFile)(python, ["-m", "backend.community.admin", "verify", alias, "--db", database], { cwd: root });
    await user.page.goto(`${origin}/pro/`);
    await user.t("pro-invite").waitFor();
    return user;
  }

  let doctor;
  let stranger;
  const professionals = await step("Dos professionals ficticis verificats", async () => {
    doctor = await professional(1);
    stranger = await professional(2);
  });

  for (const code of selected) {
    const spec = DISEASES[code];
    const ms = code === "ms";
    const at = (name) => `[${code}] ${name}`;
    const context = await newContext(phone);
    const patient = actor(context, await context.newPage());
    const { page, t, button, json, request, mutation, noOverflow } = patient;
    const username = `${code}_${stamp}`.toLowerCase();
    let session;

    /** Barra inferior: avui, progress, costs, comunitat. Menú lateral (nav-menu): diari, informes, contacte, perfil. */
    async function nav(tab) {
      if (["diari", "informes", "contacte", "perfil"].includes(tab)) await t("nav-menu").click();
      await t(`nav-${tab}`).click();
    }

    async function go(tab) {
      // En tancar un full, l'app retira la seva entrada de l'historial; carregar al mateix instant ho interromp.
      await page.waitForTimeout(100);
      await page.goto(origin);
      await nav(tab);
    }

    /** Respon un símptoma del formulari obert amb l'opció que porta aquest valor. */
    async function answer(form, item, value) {
      const tile = form.getByTestId(`tile-${item.id}`);
      const more = form.locator("details.more");
      if (!(await tile.isVisible()) && await more.count()) await more.locator("summary").click();
      await tile.click();
      const group = form.locator(`#levels-${item.id}`);
      await group.getByRole("radio", { name: item.options[value], exact: true }).click();
      await tile.filter({ hasText: item.options[value] }).waitFor();
    }

    const ready = await step(at("Registre i selecció obligatòria de la malaltia"), async () => {
      await page.goto(origin);
      await button("Crea un compte fictici").click();
      await page.getByLabel("Identificador", { exact: true }).fill(`DEMO-${code.slice(0, 5).toUpperCase()}${stamp}`);
      await page.getByLabel("Nom o àlies", { exact: true }).fill("Prova");
      await page.getByLabel("Nom d’usuari públic", { exact: true }).fill(username);
      await page.getByLabel("Contrasenya", { exact: true }).fill(password);
      await mutation("POST", "/auth/register", () => button("Crea el compte").click());
      const health = page.getByRole("checkbox", { name: /Dades de salut/ });
      if (!(await health.isChecked())) await health.check();
      const granted = await mutation("PUT", "/consents", () => button("Continua").click());
      assert.deepEqual([granted.consents.health, granted.consents.weather], [true, false]);

      const choice = t("onboarding-disease");
      assert.equal(await choice.getByRole("radio").count(), CODES.length);
      assert.equal(await choice.locator("[aria-checked=true]").count(), 0, "No hi pot haver cap malaltia preseleccionada");
      await noOverflow("Enquesta");
      let sent = 0;
      const count = (item) => { if (item.method() === "PUT" && item.url() === apiUrl("/profile")) sent += 1; };
      page.on("request", count);
      for (const name of ["Desa i comença", "Salta les preguntes"]) {
        await button(name).click();
        await page.getByText("Tria la teva malaltia per continuar", { exact: false }).waitFor();
        await choice.waitFor();
      }
      page.off("request", count);
      assert.equal(sent, 0, "Sense malaltia no s’ha d’enviar el perfil");
      const incomplete = await request("PUT", "/profile", { complete: true, timezone: "Europe/Madrid" });
      assert.equal(incomplete.status(), 422, "El servidor també ha d’exigir la malaltia");

      const option = t(`disease-${code}`);
      await option.filter({ hasText: spec.label }).waitFor();
      await option.click();
      assert.equal(await option.getAttribute("aria-checked"), "true");
      assert.equal(await page.getByLabel("Tipus d’esclerosi múltiple", { exact: true }).count(), ms ? 1 : 0);
      session = await mutation("PUT", "/profile", () => t("onboarding-save").click());
      assert.equal(session.profile.disease, code);
      await t("prediction-card").waitFor();
    });
    if (!ready) {
      skip(at("Resta de recorreguts"), "no s’ha pogut crear el compte");
      await context.close();
      continue;
    }

    const catalog = await json("GET", "/catalog");
    const own = catalog.find((item) => item.id === spec.own);

    await step(at("El perfil conserva la malaltia i no deixa canviar-la"), async () => {
      await go("perfil");
      await t("profile-disease").filter({ hasText: spec.label }).waitFor();
      await noOverflow("Perfil");
      const change = await request("PUT", "/profile", { ...session.profile, disease: ms ? "mg" : "ms" });
      assert.equal(change.status(), 409);
      assert.equal((await json("GET", "/auth/session")).profile.disease, code);
      await t("profile-logout").click();
      await button("Ja tinc compte").click();
      await page.getByLabel("Identificador", { exact: true }).fill(`DEMO-${code.slice(0, 5).toUpperCase()}${stamp}`);
      await page.getByLabel("Contrasenya", { exact: true }).fill(password);
      const back = await mutation("POST", "/auth/login", () => button("Entra").click());
      assert.equal(back.profile.disease, code);
      await nav("perfil");
      await t("profile-disease").filter({ hasText: spec.label }).waitFor();
    });

    const card = t("prediction-card");
    const cardText = async () => (await card.innerText()).replace(/\s+/g, " ");

    await step(at(ms ? "Sense dades: la previsió es presenta com a probabilitat" : "Sense dades: ni xifra ni percentatge a Avui"), async () => {
      await go("avui");
      await card.waitFor();
      const { current } = await json("GET", "/predictions");
      assert.equal(current.data_sufficiency.level, "insufficient");
      if (ms) {
        await card.getByText("La teva previsió per demà", { exact: true }).waitFor();
        assert.match(await cardText(), /%/);
        assert.equal(await t("prediction-trend-notice").count(), 0);
        return;
      }
      await card.getByText("La teva tendència recent", { exact: true }).waitFor();
      await t("prediction-trend-notice").filter({ hasText: "no una probabilitat" }).waitFor();
      await t("prediction-empty").filter({ hasText: "Sense índex." }).waitFor();
      assert.equal(await t("prediction-gauge").count(), 0, "Sense dades no hi pot haver indicador");
      assert.equal(await t("prediction-types").count(), 0);
      assert.doesNotMatch(await cardText(), /%|\/100|\b(brot|pseudobrot)\b/i);
      await noOverflow("Avui sense dades");
    });

    await step(at(`Registrar i editar un símptoma propi (${spec.own})`), async () => {
      assert(own, `El catàleg no té ${spec.own}`);
      assert(!catalog.some((item) => item.id === spec.foreign), `El catàleg no hauria de tenir ${spec.foreign}`);
      await go("avui");
      const today = t("checkin-form");
      await today.waitFor();
      assert.equal(await today.getByTestId(`tile-${spec.foreign}`).count(), 0);
      await answer(today, own, 1);
      const saved = await mutation("PUT", `/daily/${session.today}`, () => today.getByTestId("checkin-save").click());
      assert.equal(saved.values[spec.own], 1);

      await nav("diari");
      const entry = t(`diary-entry-${session.today}`);
      await entry.getByText(own.options[1], { exact: true }).waitFor();
      await entry.getByRole("button", { name: /^Edita el registre/ }).click();
      const sheet = page.getByRole("dialog");
      await answer(sheet.getByTestId("checkin-form"), own, 2);
      await noOverflow("Edició del registre");
      const edited = await mutation("PUT", `/daily/${session.today}`, () => sheet.getByTestId("checkin-save").click());
      assert.equal(edited.values[spec.own], 2);
      await go("diari");
      await t(`diary-entry-${session.today}`).getByText(own.options[2], { exact: true }).waitFor();
      const send = (id) => request("PUT", `/daily/${session.today}`, { values: { [id]: 2 }, usual: false, worsening: null });
      assert.equal((await send(spec.own)).status(), 200);
      assert.equal((await send(spec.foreign)).status(), 422, "El servidor ha de rebutjar un símptoma d’una altra malaltia");
    });

    await step(at("Tipus d’episodi i signes de la malaltia"), async () => {
      await go("avui");
      await t("crisis-open").filter({ hasText: spec.event }).click();
      const sheet = page.getByRole("dialog");
      const types = sheet.getByLabel("Tipus d’episodi", { exact: true });
      const values = await types.locator("option").evaluateAll((nodes) => nodes.map((node) => node.value));
      assert.deepEqual(values, ms ? TYPES.ms : TYPES.rest);
      if (!ms) assert.doesNotMatch(await sheet.innerText(), /\b(brot|pseudobrot)s?\b/i, "Fora de l’EM no es parla de brots");
      await t(`sign-${spec.sign}`).click();
      await noOverflow("Formulari d’episodi");
      const saved = await mutation("POST", "/episodes", () => sheet.getByRole("button", { name: "Desa l’episodi", exact: true }).click());
      assert.equal(saved.reported_type, ms ? "relapse" : "other");
      assert.deepEqual(saved.crisis_signs, [spec.sign]);
      await t(`episode-signs-${saved.id}`).waitFor();
      await t(`episode-type-${saved.id}`).filter({ hasText: ms ? "Brot (recaiguda)" : "Empitjorament o canvi important" }).waitFor();

      // El mateix enviament amb un tipus que sí que pertoca, perquè el rebuig no pugui venir d'un altre camp.
      const episode = (reported_type) => ({
        start_at: saved.start_at, end_at: null, symptoms: [spec.own], intensity: 1, impact: 0, infection: null,
        classification: "self_reported", notes: "", reported_type, type_source: "self_reported",
      });
      assert.equal((await request("POST", "/episodes", episode("other"))).status(), 200);
      for (const type of ["relapse", "pseudo"]) {
        assert.equal((await request("POST", "/episodes", episode(type))).status(), ms ? 200 : 422, `Tipus ${type}`);
      }
    });

    // Cada tipus que ofereix la pantalla s'ha de poder desar.
    await step(at("Desar una fluctuació de cansament des de la pantalla"), async () => {
      await go("avui");
      await t("episodes-open").click();
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: "Registra un episodi", exact: true }).click();
      await sheet.getByLabel("Tipus d’episodi", { exact: true }).selectOption("fatigue");
      await sheet.getByLabel("D’on ve aquest tipus", { exact: true }).selectOption("self_reported");
      const saved = await mutation("POST", "/episodes", () => sheet.getByRole("button", { name: "Desa l’episodi", exact: true }).click());
      assert.equal(saved.reported_type, "fatigue");
      await t(`episode-type-${saved.id}`).waitFor();
    });

    await step(at(ms ? "Amb dades: probabilitat en %" : "Amb dades: índex sobre 100, mai en %"), async () => {
      const day = (age) => new Date(Date.parse(`${session.today}T12:00:00Z`) - age * 86_400_000).toISOString().slice(0, 10);
      for (let age = 20; age > 0; age -= 1) {
        const values = { fatigue: age < 3 ? 2 : 0, [spec.own]: age < 3 ? 2 : 0, sleep_quality: 2 };
        await json("PUT", `/daily/${day(age)}`, { values, usual: age >= 3, worsening: false });
      }
      await go("avui");
      const gauge = t("prediction-gauge");
      await gauge.waitFor();
      const label = await gauge.locator("svg[role=img]").getAttribute("aria-label");
      if (ms) {
        assert.match(label, /Probabilitat estimada/);
        assert.match(await gauge.innerText(), /%/);
        await t("prediction-types").waitFor();
        return;
      }
      assert.match(label, /^Índex experimental de tendència.*No és una probabilitat/);
      const text = await cardText();
      assert.match(text, /\/100/);
      assert.doesNotMatch(text, /%|per cent|pròximes 24/i);
      assert.equal(await t("prediction-types").count(), 0);
      await noOverflow("Avui amb l’índex");
    });

    if (!ms) {
      await step(at("Servidor: l’índex propi de la malaltia, sense xifra quan falten dades"), async () => {
        const { current } = await json("GET", "/predictions");
        if (current.score_kind === undefined) throw new Pending("backend/forecast encara serveix el model d’EM");
        assert.equal(current.score_kind, "index");
        assert.equal(typeof current.score, "number");
        assert.deepEqual(current.episode_types ?? [], []);
        const fresh = await newContext(phone);
        try {
          const empty = actor(fresh, await fresh.newPage());
          await empty.json("POST", "/auth/register", { alias: `DEMO-E${code.slice(0, 4).toUpperCase()}${stamp}`, password, name: "Prova" });
          await empty.json("PUT", "/consents", { health: true, weather: false, research: false });
          await empty.json("PUT", "/profile", { complete: true, timezone: "Europe/Madrid", disease: code });
          const { current: none } = await empty.json("GET", "/predictions");
          assert.equal(none.data_sufficiency.level, "insufficient");
          assert.equal(none.score, null, "Sense dades el servidor no ha d’enviar cap xifra");
        } finally {
          await fresh.close();
        }
      });
    }

    await step(at("Fòrum: llegir tots els canals i escriure només als oberts i al propi"), async () => {
      const channels = await json("GET", "/forum/channels");
      const missing = CODES.filter((id) => !channels.some((channel) => channel.id === id));
      if (missing.length === CODES.length) throw new Pending("backend/community encara no té canals per malaltia");
      assert.deepEqual(missing, [], "Falten canals");
      const absent = OPEN_CHANNELS.filter((id) => !channels.some((channel) => channel.id === id));
      assert.deepEqual(absent, [], "Falten canals oberts");
      // Escrits a mà: els quatre oberts i el de la pròpia malaltia; cap altre (ni malalties alienes ni professionals).
      const writable = [...OPEN_CHANNELS, code];
      assert.deepEqual(channels.filter((channel) => channel.can_post).map((channel) => channel.id).sort(), [...writable].sort());
      assert(channels.some((channel) => !channel.can_post), "Hi ha d’haver canals de només lectura");
      await go("comunitat");
      await noOverflow("Canals");
      for (const channel of channels) {
        const path = `/forum/channels/${channel.id}/posts`;
        const body = `Missatge fictici de prova [${code}-${stamp}] de ${username} a [${channel.id}]`;
        const [read] = await Promise.all([
          page.waitForResponse((item) => item.request().method() === "GET" && item.url() === apiUrl(path)),
          page.locator(`button[aria-labelledby="forum-channel-${channel.id}"]`).click(),
        ]);
        assert.equal(read.status(), 200, `No es pot llegir ${channel.id}`);
        await page.getByRole("list", { name: "Publicacions", exact: true }).waitFor();
        const composer = page.locator("#forum-body");
        if (writable.includes(channel.id)) {
          assert.equal(await page.locator(".forum-locked").count(), 0, `${channel.id} es mostra bloquejat`);
          await composer.fill(body);
          const created = await mutation("POST", path, () => button("Publica").click());
          assert.equal(created.channel_id, channel.id);
          assert.equal(created.body, body);
          assert.equal(created.author.username, username);
          const published = page.getByRole("article", { name: `Publicació de ${username}`, exact: true })
            .filter({ has: page.locator(".forum-post-body").getByText(body, { exact: true }) });
          await published.waitFor();
          assert.equal(await published.count(), 1, `${channel.id}: la publicació de ${username} no és única`);
          await noOverflow(`Canal ${channel.id}`);
        } else {
          await page.locator(".forum-locked").waitFor();
          assert.equal(await composer.count(), 0, `${channel.id} no hauria de tenir redactor`);
          assert.equal(await page.getByRole("button", { name: "Respon", exact: true }).count(), 0);
          assert.equal((await request("POST", path, { body })).status(), 403, `${channel.id} ha acceptat una publicació`);
        }
        await button("Torna als canals").click();
      }
    });

    const care = at("Professional: permisos del pacient i revocació");
    const shown = at("Professional: veu la malaltia només amb permís");
    if (!professionals) {
      skip(care, "no hi ha professionals");
    } else {
      let permitted;
      const passed = await step(care, async () => {
        await doctor.page.goto(`${origin}/pro/`);
        const invite = doctor.t("pro-invite");
        await invite.getByRole("textbox").fill(username);
        const invitation = await doctor.mutation("POST", "/pro/patients", () => invite.getByRole("button").click());
        const detailPath = `/pro/patients/${invitation.id}`;
        const item = doctor.t(`pro-patient-${username}`);

        /** Estat que veu el professional, per l'API i a la pantalla. */
        async function look() {
          const detail = await doctor.json("GET", detailPath);
          await doctor.page.goto(`${origin}/pro/`);
          await item.click();
          const sheet = doctor.t("pro-detail");
          await sheet.waitFor();
          return { detail, text: `${await item.innerText()} ${await sheet.innerText()}`, sheet };
        }
        const label = (await json("GET", "/diseases")).find((entry) => entry.id === code).label;
        const hidden = (view, when) => {
          assert(!view.detail.disease && !view.detail.disease_label, `${when}: l’API mostra la malaltia`);
          assert(!view.text.includes(label), `${when}: la pantalla mostra la malaltia`);
        };
        const locked = async (view, when) => {
          assert.equal(view.detail.reports.shared, false, `${when}: els informes consten com a compartits`);
          const response = await doctor.request("GET", `${detailPath}/reports`);
          assert(response.status() >= 400, `${when}: els informes es poden llegir`);
        };

        hidden(await look(), "Invitació pendent");

        // Vincles i permisos viuen a Contacte (menú lateral), ja no a Perfil.
        await go("contacte");
        const relation = t(`care-relation-${doctor.username}`);
        const relationPath = `/care/relations/${invitation.id}`;
        await mutation("PUT", relationPath, () => relation.getByTestId("care-accept").click());
        await relation.getByText("Activa", { exact: true }).waitFor();
        const linked = await look();
        assert.deepEqual(Object.values(linked.detail.permissions).filter(Boolean), [], "Acceptar no ha de donar cap permís");
        hidden(linked, "Sense permisos");
        await locked(linked, "Sense permisos");
        await linked.sheet.getByTestId("pro-reports-locked").waitFor();

        const reports = relation.getByRole("checkbox", { name: "Informes", exact: true });
        const savePermissions = () => mutation("PUT", `${relationPath}/permissions`,
          () => relation.getByRole("button", { name: "Desa els permisos", exact: true }).click());
        await reports.check();
        const granted = await savePermissions();
        assert.deepEqual(Object.entries(granted.permissions).filter(([, on]) => on).map(([key]) => key), ["reports"]);
        await noOverflow("Permisos");
        permitted = { ...(await look()), label };
        assert.equal(permitted.detail.reports.shared, true);
        assert.equal((await doctor.request("GET", `${detailPath}/reports`)).status(), 200);
        assert.equal(await permitted.sheet.getByTestId("pro-reports-locked").count(), 0);

        for (const path of [detailPath, `${detailPath}/reports`, `${relationPath}/messages`]) {
          assert.equal((await stranger.request("GET", path)).status(), 404, `Un altre professional ha accedit a ${path}`);
        }

        await reports.uncheck();
        await savePermissions();
        const withdrawn = await look();
        hidden(withdrawn, "Permís retirat");
        await locked(withdrawn, "Permís retirat");

        await reports.check();
        await savePermissions();
        await relation.getByRole("button", { name: "Revoca", exact: true }).click();
        const closed = await mutation("PUT", relationPath, () => relation.getByRole("button", { name: "Confirma la revocació", exact: true }).click());
        assert.equal(closed.status, "revoked");
        // Una relació revocada desapareix de les dues llistes i no queda cap rastre ni operació possible.
        await relation.waitFor({ state: "detached" });
        assert(!(await json("GET", "/care/relations")).some((entry) => entry.id === invitation.id), "El pacient encara la té a la llista");
        assert.equal((await request("GET", relationPath)).status(), 404, "El pacient encara pot obrir la relació");
        assert(!(await doctor.json("GET", "/pro/patients")).some((entry) => entry.id === invitation.id), "El professional encara la té a la llista");
        await doctor.page.goto(`${origin}/pro/`);
        await doctor.t("pro-invite").waitFor();
        assert.equal(await item.count(), 0, "El pacient revocat encara surt a la llista del professional");
        assert.equal(await doctor.page.getByRole("region", { name: "Finalitzats" }).count(), 0, "No hi ha d’haver secció de finalitzats");
        const secrets = [username, label, spec.label];
        const blocked = async (response, what) => {
          assert(response.status() >= 400, `${what}: HTTP ${response.status()}`);
          const text = await response.text();
          for (const secret of secrets) assert(!text.includes(secret), `${what}: la resposta revela ${secret}`);
        };
        const gone = await doctor.request("GET", detailPath);
        assert.equal(gone.status(), 404, "La fitxa revocada encara existeix");
        await blocked(gone, "Fitxa revocada");
        await blocked(await doctor.request("GET", `${detailPath}/reports`), "Informes revocats");
        for (const [method, path, data] of [
          ["GET", relationPath],
          ["GET", `${relationPath}/messages`],
          ["POST", `${relationPath}/messages`, { body: "No hauria d’arribar (fictici)." }],
          ["GET", `${relationPath}/medication-requests`],
          ["PUT", relationPath, { action: "revoke" }],
        ]) {
          const response = await doctor.request(method, path, data);
          assert.equal(response.status(), 404, `${method} ${path} després de revocar: HTTP ${response.status()}`);
          await blocked(response, `${method} ${path}`);
        }
        for (const path of [`${relationPath}/messages`, `${relationPath}/medication-requests`]) {
          assert.equal((await request("GET", path)).status(), 404, `El pacient encara llegeix ${path}`);
        }
      });
      if (permitted) {
        await step(shown, async () => {
          if (!("disease" in permitted.detail)) throw new Pending("backend/community encara no envia la malaltia a la relació");
          assert.deepEqual([permitted.detail.disease, permitted.detail.disease_label], [code, permitted.label]);
          assert(permitted.text.includes(permitted.label), "La pantalla professional no mostra la malaltia autoritzada");
        });
      } else if (!passed) skip(shown, "el recorregut de permisos no hi ha arribat");
    }
    await context.close();
  }

  await step("Cap petició del navegador a serveis externs", async () => {
    assert.deepEqual([...external], []);
  });
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-pathologies-"));
  const database = join(directory, "test.sqlite");
  // No s'hereta cap DEMA_*: ni la base real, ni claus, ni el reconeixement de veu.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("DEMA_")));
  const server = spawn(python, ["-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", "0"], {
    cwd: root,
    env: {
      ...env,
      DEMA_DB_PATH: database,
      DEMA_FRONTEND_PATH: join(root, "frontend", "dist"),
      DEMA_SECURE_COOKIES: "0",
      DEMA_WEATHER_MODE: "synthetic",
      DEMA_REMINDERS_SCHEDULER: "0",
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
  console.log(`\n${total("passed")} superats · ${total("failed")} fallats · ${total("pending")} pendents d’integració · ${total("skipped")} omesos`);
  if (total("pending")) console.log("Els pendents no s’han comprovat: cal repetir la prova amb DEMA_E2E_STRICT=1 un cop integrat el backend.");
  if (total("failed") || total("skipped") || (strict && total("pending"))) process.exitCode = 1;
}

await main();
