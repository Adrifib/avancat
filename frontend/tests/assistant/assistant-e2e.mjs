// Browser check of the assistant at 390×844 with fictitious text only.
// From the repository root: build the frontend, start the backend with a temporary
// DEMA_DB_PATH (see README) and run: node frontend/tests/assistant/assistant-e2e.mjs
// DEMA_E2E_URL and CHROMIUM_PATH work as in frontend/tests/demo.mjs.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const origin = new URL(process.env.DEMA_E2E_URL || "http://127.0.0.1:8000").origin;
const viewport = { width: 390, height: 844 };
const PHRASE = "Avui estic molt cansada, he dormit malament, em costa concentrar-me i noto una mica de formigueig a les mans. No tinc dolor.";
let browser;
let stepName = "Obrir Chromium";

async function step(name, perform) {
  stepName = name;
  await perform();
  console.log(`✓ ${name}`);
}

/** Fake speech engines, injected before the app loads. No microphone is used. */
const FAKE_DENIED = () => {
  class Denied {
    start() { setTimeout(() => { this.onerror?.({ error: "not-allowed" }); this.onend?.(); }, 10); }
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
  }
  window.SpeechRecognition = Denied;
  window.webkitSpeechRecognition = Denied;
};
const FAKE_DICTATION = () => {
  class Dictation {
    start() {
      setTimeout(() => this.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "Tengo bastante estrés y un poco de visión borrosa" }], { isFinal: true })] }), 10);
    }
    stop() { this.onend?.(); }
    abort() { this.onend?.(); }
  }
  window.SpeechRecognition = Dictation;
  window.webkitSpeechRecognition = Dictation;
};
const NO_SPEECH = () => {
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
};

async function run() {
  browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
  const context = await browser.newContext({ viewport, locale: "ca-ES" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const target = (id) => page.getByTestId(id);
  const apiUrl = (path) => `${origin}/api/v1${path}`;
  const puts = [];
  page.on("request", (request) => { if (request.method() === "PUT" && request.url().includes("/api/v1/daily/")) puts.push(request.url()); });
  const noOverflow = async (where) => {
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert(width <= viewport.width, `${where}: amplada ${width} px`);
  };

  let session;
  await step("Obrir l’assistent des d’Avui amb el teclat", async () => {
    await page.goto(origin);
    const [demo] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "POST" && r.url() === apiUrl("/auth/demo")),
      target("welcome-demo").click(),
    ]);
    session = await demo.json();
    assert(session.today, "La demo ha de retornar la sessió");
    await target("assistant-open").click();
    await page.waitForFunction(() => document.activeElement?.id === "assistant-title");
    await noOverflow("Assistent obert");
  });

  await step("Escriure, revisar i aplicar sense desar", async () => {
    await target("assistant-text").fill(PHRASE);
    await target("assistant-analyze").click();
    await target("assistant-review").waitFor();
    const choice = async (id) => target(`assistant-finding-${id}`).locator("select").inputValue();
    assert.equal(await choice("fatigue"), "3");
    assert.equal(await choice("sleep_quality"), "1");
    assert.equal(await choice("sensory"), "1");
    assert.equal(await choice("pain"), "0");
    assert.equal(await choice("concentration"), "", "Sense intensitat, la persona ha de triar");
    await noOverflow("Revisió");
    assert.equal(puts.length, 0, "Revisar no fa cap PUT");
    await target("assistant-apply").click();
    await target("assistant-applied").filter({ hasText: "4 camps" }).waitFor();
    await target("tile-fatigue").filter({ hasText: "Intens" }).waitFor();
    assert.equal(puts.length, 0, "Aplicar no desa: només ho fa «Desar el registre»");
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.testid), "assistant-open");
  });

  await step("Desar amb el mateix PUT /daily i veure-ho a Diari i a la predicció", async () => {
    const [response] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === "PUT" && r.url() === apiUrl(`/daily/${session.today}`)),
      target("checkin-save").click(),
    ]);
    assert(response.ok());
    const saved = await response.json();
    assert.equal(saved.values.fatigue, 3);
    assert.equal(saved.values.sleep_quality, 1);
    assert.equal(saved.values.sensory, 1);
    assert.equal(saved.values.pain, 0);
    const journal = await (await context.request.get(apiUrl("/daily"))).json();
    assert.equal(journal.entries.find((entry) => entry.date === session.today).values.fatigue, 3);
    const forecast = await (await context.request.get(apiUrl("/predictions"))).json();
    assert.equal(typeof forecast.current.score, "number");
    // Diari és al menú lateral i no ofereix l'assistent: només n'hi ha a Avui.
    await target("nav-menu").click();
    await target("nav-diari").click();
    await target(`diary-entry-${session.today}`).waitFor();
    assert.equal(await target("assistant-open").count(), 0, "L’assistent només ha d’aparèixer a Avui");
    await target("nav-avui").click();
    await target("assistant-open").waitFor();
  });

  await step("Cancel·lar i Escape no canvien el formulari", async () => {
    await target("assistant-open").click();
    await target("assistant-text").fill("No tinc fatiga.");
    await target("assistant-analyze").click();
    await target("assistant-cancel").click();
    await target("tile-fatigue").filter({ hasText: "Intens" }).waitFor();
    await target("assistant-open").click();
    await target("assistant-text").fill("No tinc fatiga.");
    await page.keyboard.press("Escape");
    await target("assistant-open").waitFor();
    await target("tile-fatigue").filter({ hasText: "Intens" }).waitFor();
    assert.equal(puts.length, 1);
  });

  const withSpeech = async (script, perform) => {
    const other = await browser.newContext({ viewport, locale: "ca-ES" });
    await other.addInitScript(script);
    const tab = await other.newPage();
    tab.setDefaultTimeout(10_000);
    await tab.goto(origin);
    await tab.getByTestId("welcome-demo").click();
    await tab.getByTestId("assistant-open").click();
    await perform(tab);
    await other.close();
  };

  await step("Sense suport de veu: es pot escriure igualment", async () => {
    await withSpeech(NO_SPEECH, async (tab) => {
      await tab.getByTestId("assistant-voice-unsupported").waitFor();
      assert.equal(await tab.getByTestId("assistant-dictate").count(), 0);
      await tab.getByTestId("assistant-text").fill("He dormido bien.");
      await tab.getByTestId("assistant-analyze").click();
      await tab.getByTestId("assistant-finding-sleep_quality").waitFor();
    });
  });

  await step("Micròfon denegat: missatge i el text es conserva", async () => {
    await withSpeech(FAKE_DENIED, async (tab) => {
      await tab.getByTestId("assistant-text").fill("Tinc una mica de dolor");
      await tab.getByTestId("assistant-dictate").click();
      await tab.getByRole("checkbox", { name: /servei extern/ }).waitFor();
      assert(await tab.getByTestId("assistant-dictate").isDisabled(), "Cal confirmar abans del dictat remot");
      await tab.getByRole("checkbox", { name: /servei extern/ }).check();
      await tab.getByTestId("assistant-dictate").click();
      await tab.getByTestId("assistant-voice-error").filter({ hasText: "permís" }).waitFor();
      assert.equal(await tab.getByTestId("assistant-text").inputValue(), "Tinc una mica de dolor");
    });
  });

  await step("Dictat simulat en castellà: el text es pot revisar", async () => {
    await withSpeech(FAKE_DICTATION, async (tab) => {
      await tab.getByLabel("Idioma del dictat").selectOption("es-ES");
      await tab.getByTestId("assistant-dictate").click();
      await tab.getByRole("checkbox", { name: /servei extern/ }).check();
      await tab.getByTestId("assistant-dictate").click();
      await tab.waitForFunction(() => document.querySelector("[data-testid=assistant-text]")?.value.includes("estrés"));
      await tab.getByTestId("assistant-stop").click();
      await tab.getByTestId("assistant-analyze").click();
      assert.equal(await tab.getByTestId("assistant-finding-stress").locator("select").inputValue(), "2");
      assert.equal(await tab.getByTestId("assistant-finding-vision").locator("select").inputValue(), "1");
    });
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
