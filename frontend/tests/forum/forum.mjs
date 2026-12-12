// From the repository root, install the Python and frontend dependencies and
// run npm --prefix frontend run build, then node frontend/tests/forum/forum.mjs.
// DEMA_E2E_PYTHON and CHROMIUM_PATH can select the Python and Chromium binaries.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const viewport = { width: 390, height: 844 };
const password = "contrasenya-ficticia-de-prova";
const username = "lluna_e2e";
const privateAlias = "DEMO-FORUM1";
const privateName = "Identitat privada de prova";
const generalPosts = "/forum/channels/general/posts";
// General és de lectura: els pacients publiquen i responen al canal de la seva malaltia (EM).
const ownChannel = "Esclerosi múltiple";
const ownPosts = "/forum/channels/ms/posts";
const foreignChannel = "Esclerosi lateral amiotròfica (ELA)";
const foreignPosts = "/forum/channels/als/posts";

async function step(name, perform) {
  try {
    await perform();
    console.log(`✓ ${name}`);
  } catch (error) {
    throw new Error(name, { cause: error });
  }
}

async function run(browser, origin) {
  const context = await browser.newContext({ viewport, locale: "ca-ES" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const button = (name) => page.getByRole("button", { name, exact: true });

  function request(method, path, act) {
    const response = page.waitForResponse((response) =>
      response.request().method() === method && response.url() === apiUrl(path));
    return Promise.all([response, act()]).then(([result]) => result);
  }

  async function typeUsername(name, expected) {
    const field = page.getByLabel("Nom d’usuari públic", { exact: true });
    const availability = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return url.pathname === "/api/v1/community/username-check" && url.searchParams.get("username") === name;
    });
    await field.fill(name);
    const response = await availability;
    assert.equal(response.status(), 200);
    const check = await response.json();
    assert.equal(check.code, expected);
    assert.equal(check.available, expected === null);
  }

  async function beginRegistration(alias, name) {
    await page.goto(origin);
    await button("Crea un compte fictici").click();
    await page.getByLabel("Identificador", { exact: true }).fill(alias);
    await page.getByLabel("Nom o àlies", { exact: true }).fill(name);
    await page.getByLabel("Contrasenya", { exact: true }).fill(password);
  }

  async function noOverflow(where) {
    const width = await page.evaluate(async () => {
      await document.fonts.ready;
      return document.documentElement.scrollWidth;
    });
    assert(width <= viewport.width, `${where} desborda a ${viewport.width}px`);
  }

  let published;
  const body = "Una publicació fictícia <img src=x alt=HTML-de-prova>";
  const forum = page.getByRole("region", { name: "Fòrum de la comunitat" });
  await step("Crear un compte amb nom públic i publicar a General a 390 × 844", async () => {
    await beginRegistration(privateAlias, privateName);
    await typeUsername(username, null);
    await page.getByRole("status").filter({ hasText: "Nom d’usuari disponible." }).waitFor();
    const result = await request("POST", "/auth/register", () => button("Crea el compte").click());
    assert(result.ok());
    assert.equal(result.request().postDataJSON().username, username);
    await page.getByText("Dades de salut", { exact: true }).click();
    await button("Continua").click();
    await page.getByTestId("disease-ms").click();
    await button("Salta les preguntes").click();
    await page.getByTestId("nav-comunitat").click();
    await forum.getByRole("heading", { name: "Canals", exact: true }).waitFor();
    await noOverflow("Canals");
    // General admet pacients: hi publiquen i hi responen.
    const posts = await request("GET", generalPosts, () => forum.getByRole("button", { name: "General", exact: true }).click());
    assert.equal(posts.status(), 200);
    await forum.getByLabel("Escriu una publicació", { exact: true }).fill("Hola a General (fictici)");
    const opened = await request("POST", generalPosts, () => button("Publica").click());
    assert.equal(opened.status(), 201);
    const general = await opened.json();
    const answer = await context.request.post(apiUrl(generalPosts), { data: { body: "Resposta a General (fictici)", reply_to: general.id } });
    assert.equal(answer.status(), 201);
    await button("Torna als canals").click();
    // El canal d'una altra malaltia és de lectura.
    const foreign = await request("GET", foreignPosts, () => forum.getByRole("button", { name: foreignChannel, exact: true }).click());
    assert.equal(foreign.status(), 200);
    await forum.getByText("Pots llegir aquest canal, però no publicar-hi ni respondre.").waitFor();
    assert.equal(await forum.getByRole("textbox").count(), 0);
    assert.equal(await button("Publica").count(), 0);
    assert.equal(await button("Respon").count(), 0);
    const denied = await context.request.post(apiUrl(foreignPosts), { data: { body: "No permès (fictici)", reply_to: null } });
    assert.equal(denied.status(), 403);
    assert.equal((await denied.json()).code, "disease_channel_only");
    const professionals = await context.request.post(apiUrl("/forum/channels/professionals/posts"), { data: { body: "No permès (fictici)", reply_to: null } });
    assert.equal((await professionals.json()).code, "professional_only");
    await button("Torna als canals").click();
    const own = await request("GET", ownPosts, () => forum.getByRole("button", { name: ownChannel, exact: true }).click());
    assert.equal(own.status(), 200);
  });

  await step("Publicar text pla i respondre al canal propi", async () => {
    const message = forum.getByLabel("Escriu una publicació", { exact: true });
    await message.fill("  ");
    assert(await button("Publica").isDisabled());
    await message.fill("x".repeat(2001));
    assert(await button("Publica").isDisabled());
    await message.fill(body);
    const response = await request("POST", ownPosts, () => button("Publica").click());
    assert.equal(response.status(), 201);
    published = await response.json();
    assert.equal(published.author.username, username);
    await forum.getByRole("status").filter({ hasText: "Publicació enviada." }).waitFor();
    const article = forum.getByRole("article").filter({ hasText: body });
    assert.equal(await article.locator("img").count(), 0);
    await article.getByRole("button", { name: "Respon", exact: true }).click();
    await forum.getByLabel("Escriu una resposta", { exact: true }).fill("Una resposta al canal propi");
    const reply = await request("POST", ownPosts, () => button("Envia la resposta").click());
    assert.equal(reply.status(), 201);
    assert.equal((await reply.json()).reply_to, published.id);
    await forum.getByText("Una resposta al canal propi", { exact: true }).waitFor();
    await noOverflow("Publicacions");
  });

  await step("Mostrar només la identitat pública a una altra persona", async () => {
    const reader = await browser.newContext({ viewport, locale: "ca-ES" });
    try {
      const readerPage = await reader.newPage();
      readerPage.setDefaultTimeout(10_000);
      await readerPage.goto(origin);
      await readerPage.getByTestId("welcome-demo").click();
      await readerPage.getByTestId("nav-comunitat").click();
      const readerForum = readerPage.getByRole("region", { name: "Fòrum de la comunitat" });
      await readerForum.getByRole("button", { name: ownChannel, exact: true }).click();
      const article = readerForum.getByRole("article").filter({ hasText: body });
      await article.getByText(username, { exact: true }).waitFor();
      assert.equal(await readerForum.getByText(privateAlias, { exact: true }).count(), 0);
      assert.equal(await readerForum.getByText(privateName, { exact: true }).count(), 0);
      assert.equal(await article.getByRole("button", { name: "Suprimeix", exact: true }).count(), 0);
      const response = await reader.request.get(apiUrl(ownPosts));
      assert.equal(response.status(), 200);
      const { posts } = await response.json();
      const post = posts.find(({ id }) => id === published.id);
      assert.deepEqual(Object.keys(post.author).sort(), ["avatar", "badge", "fictitious", "username"]);
      assert.equal(post.author.avatar, null);
      assert.equal(post.mine, false);
      assert(!JSON.stringify(post).includes(privateAlias) && !JSON.stringify(post).includes(privateName));
    } finally {
      await reader.close();
    }
  });

  await step("Denegar la publicació d’un pacient a Informació de professionals", async () => {
    await button("Torna als canals").click();
    await button("Informació de professionals").click();
    await forum.getByText("Només hi poden publicar professionals verificats.").waitFor();
    assert.equal(await forum.getByRole("textbox").count(), 0);
    assert.equal(await forum.getByRole("button", { name: "Publica", exact: true }).count(), 0);
    const blocked = await context.request.post(apiUrl("/forum/channels/professionals/posts"), {
      data: { body: "Publicació no permesa", reply_to: null },
    });
    assert.equal(blocked.status(), 403);
    assert.equal((await blocked.json()).code, "professional_only");
  });

  await step("Confirmar la supressió d’una publicació pròpia", async () => {
    await button("Torna als canals").click();
    await button(ownChannel).click();
    const article = forum.getByRole("article").filter({ hasText: body });
    await article.getByRole("button", { name: "Suprimeix", exact: true }).click();
    await article.getByRole("button", { name: "Cancel·la", exact: true }).click();
    await article.waitFor();
    await article.getByRole("button", { name: "Suprimeix", exact: true }).click();
    const removed = await request("DELETE", `/forum/posts/${published.id}`,
      () => article.getByRole("button", { name: "Suprimeix la publicació", exact: true }).click());
    assert.equal(removed.status(), 204);
    await article.waitFor({ state: "hidden" });
    await forum.getByRole("status").filter({ hasText: "Publicació suprimida." }).waitFor();
  });

  await step("Rebutjar un nom ocupat i un de reservat sense perdre el formulari", async () => {
    // Perfil és al menú lateral; la barra inferior no el mostra.
    await page.getByTestId("nav-menu").click();
    await page.getByTestId("nav-perfil").click();
    await page.getByTestId("profile-logout").click();
    await page.getByTestId("welcome-demo").waitFor();
    const alias = "DEMO-FORUM2";
    const name = "Segona identitat fictícia";
    await beginRegistration(alias, name);

    for (const [value, code, status, message] of [
      [username, "taken", 409, "Aquest nom d’usuari ja està en ús."],
      ["admin_e2e", "reserved", 422, "Aquest nom d’usuari està reservat."],
    ]) {
      await typeUsername(value, code);
      await page.getByRole("status").filter({ hasText: message }).waitFor();
      const result = await request("POST", "/auth/register", () => button("Crea el compte").click());
      assert.equal(result.status(), status);
      assert.equal((await result.json()).code, code);
      await page.getByRole("alert").filter({ hasText: message }).waitFor();
      assert.equal(await page.getByLabel("Identificador", { exact: true }).inputValue(), alias);
      assert.equal(await page.getByLabel("Nom o àlies", { exact: true }).inputValue(), name);
      assert.equal(await page.getByLabel("Contrasenya", { exact: true }).inputValue(), password);
      assert.equal(await page.getByLabel("Nom d’usuari públic", { exact: true }).inputValue(), value);
    }
  });
}

async function main() {
  const directory = await mkdtemp(join(tmpdir(), "dema-forum-"));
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
    console.error(log);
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
