// Des de frontend: node tests/mobile/permissions.mjs
import assert from "node:assert/strict";
import { build } from "esbuild";
import { chromium } from "playwright-core";

const bundle = await build({
  stdin: { contents: 'export { startDictation, voiceRoute } from "./src/features/assistant/voice"; export { approximateLocation } from "./src/location"; export { savePdf } from "./src/features/reports/savePdf";', resolveDir: process.cwd() },
  bundle: true, write: false, format: "iife", globalName: "mobile",
});
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : { channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("https://example.test/", (route) => route.fulfill({ contentType: "text/html", body: "<main></main>" }));
  await page.goto("https://example.test/");
  await page.evaluate(() => {
    window.androidBridge = {};
    window.sent = [];
    window.Capacitor = {
      PluginHeaders: [{ name: "ReportFiles", methods: [{ name: "present", rtype: "promise" }] }],
      nativePromise: async (plugin, method, input) => {
        window.sent.push({ plugin, method, ...input });
        if (window.cancelSave && input.action === "save") {
          window.cancelSave = false;
          return { status: "cancelled" };
        }
        return { status: input.action === "open" ? "opened" : "saved" };
      },
    };
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(async () => {
    let tries = 0;
    navigator.geolocation.getCurrentPosition = (ok, fail, options) => {
      if (options.enableHighAccuracy) throw new Error("precisió excessiva");
      if (!tries++) fail({ code: 1 });
      else ok({ coords: { latitude: 41.3925, longitude: 2.162 } });
    };
    const denied = await mobile.approximateLocation().catch((error) => error.message);
    const location = await mobile.approximateLocation();
    const name = "informe-setmanal-2026-12-12.pdf";
    const pdf = new Blob(["%PDF-prova"], { type: "application/pdf" });
    const invalid = await mobile.savePdf(new Blob(["HTML"], { type: "application/pdf" }), name).catch((error) => error.message);
    await mobile.savePdf(pdf, name, "open");
    window.cancelSave = true;
    await mobile.savePdf(pdf, name, "save");
    await mobile.savePdf(pdf, name, "save");
    return { denied, location, invalid, sent: window.sent };
  });
  assert.match(result.denied, /denegat/);
  assert.deepEqual(result.location, { mode: "gps", latitude: 41.4, longitude: 2.2 });
  assert.equal(result.invalid, "not-pdf");
  assert.deepEqual(result.sent, ["open", "save", "save"].map((action) => ({
    action, name: "informe-setmanal-2026-12-12.pdf", data: btoa("%PDF-prova"), plugin: "ReportFiles", method: "present",
  })));
  const voice = await page.evaluate(async () => {
    const events = [];
    let denied = true;
    class Recognition {
      start() {
        if (denied) this.onerror({ error: "not-allowed" });
        else this.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: "prova" }], { isFinal: true })] });
        this.onend();
      }
    }
    const host = { SpeechRecognition: Recognition };
    const route = await mobile.voiceRoute("ca-ES", host);
    const start = () => mobile.startDictation({
      host, lang: "ca-ES", route,
      onError: (code) => events.push(code), onText: (text) => events.push(text), onEnd: () => events.push("end"),
    });
    start();
    denied = false;
    start();
    return events;
  });
  assert.deepEqual(voice, ["denied", "end", "prova", "end"]);
  console.log("✓ Micròfon denegat i reintent, cancel·lació i nou desament de PDF simulats");
  console.log("✓ Ubicació denegada i reintent, precisió reduïda, PDF invàlid i pont Android simulat");
} finally {
  await browser.close();
}
