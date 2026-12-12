// node --experimental-strip-types --test frontend/tests/assistant/
// A fake SpeechRecognition stands in for the browser: no microphone, no audio.
import assert from "node:assert/strict";
import { test } from "node:test";
import { errorKind, hasSpeech, startDictation, voiceRoute } from "../../src/features/assistant/voice.ts";

function fakeRecognition({ available, failWith, results = [] } = {}) {
  const instances = [];
  class Recognition {
    constructor() { instances.push(this); this.aborted = false; }
    start() {
      queueMicrotask(() => {
        if (failWith) { this.onerror?.({ error: failWith }); this.onend?.(); return; }
        results.forEach((chunk, index) => this.onresult?.({ resultIndex: index, results: results.map(([text, isFinal]) => Object.assign([{ transcript: text }], { isFinal })) }));
      });
    }
    stop() { this.onend?.(); }
    abort() { this.aborted = true; this.onend?.(); }
  }
  if (available) Recognition.available = async () => available;
  return { Recognition, instances };
}

test("sense API de veu: ruta no disponible i error «unsupported»", async () => {
  assert.equal(hasSpeech({}), false);
  assert.equal(await voiceRoute("ca-ES", {}), "unsupported");
  const errors = [];
  let ended = 0;
  const handle = startDictation({ lang: "ca-ES", route: "remote", host: {}, onText() {}, onError: (e) => errors.push(e), onEnd: () => { ended += 1; } });
  assert.equal(handle, null);
  assert.deepEqual(errors, ["unsupported"]);
  assert.equal(ended, 1);
});

test("reconeixement al dispositiu quan el navegador el declara disponible", async () => {
  const { Recognition, instances } = fakeRecognition({ available: "available" });
  assert.equal(await voiceRoute("ca-ES", { SpeechRecognition: Recognition }), "local");
  startDictation({ lang: "ca-ES", route: "local", host: { SpeechRecognition: Recognition }, onText() {}, onError() {}, onEnd() {} });
  assert.equal(instances[0].processLocally, true);
  assert.equal(instances[0].lang, "ca-ES");
});

test("sense garantia local la ruta és remota (la UI demana confirmació)", async () => {
  const downloadable = fakeRecognition({ available: "downloadable" });
  assert.equal(await voiceRoute("es-ES", { webkitSpeechRecognition: downloadable.Recognition }), "remote");
  const legacy = fakeRecognition({});
  assert.equal(await voiceRoute("es-ES", { webkitSpeechRecognition: legacy.Recognition }), "remote");
  startDictation({ lang: "es-ES", route: "remote", host: { webkitSpeechRecognition: legacy.Recognition }, onText() {}, onError() {}, onEnd() {} });
  assert.equal(legacy.instances[0].processLocally, undefined);
});

test("micròfon denegat: error «denied» i fi una sola vegada", async () => {
  const { Recognition } = fakeRecognition({ failWith: "not-allowed" });
  const errors = [];
  let ended = 0;
  startDictation({ lang: "ca-ES", route: "remote", host: { SpeechRecognition: Recognition }, onText() {}, onError: (e) => errors.push(e), onEnd: () => { ended += 1; } });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(errors, ["denied"]);
  assert.equal(ended, 1);
});

test("text final i provisional; cancel·lar descarta i no torna a escriure", async () => {
  const { Recognition, instances } = fakeRecognition({ results: [["avui estic molt cansada", true], ["i he dormit", false]] });
  const texts = [];
  const handle = startDictation({ lang: "ca-ES", route: "remote", host: { SpeechRecognition: Recognition }, onText: (t) => texts.push(t), onError() {}, onEnd() {} });
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(texts.at(-1), "avui estic molt cansada i he dormit");
  handle.cancel();
  assert.equal(instances[0].aborted, true);
  instances[0].onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "més" }], { isFinal: true })] });
  assert.equal(texts.at(-1), "avui estic molt cansada i he dormit");
});

test("codis d’error del navegador", () => {
  assert.equal(errorKind("service-not-allowed"), "denied");
  assert.equal(errorKind("network"), "network");
  assert.equal(errorKind("language-not-supported"), "language");
  assert.equal(errorKind("audio-capture"), "other");
});

test("dictat Android: consentiment remot, cancel·lació i reintent", async () => {
  const calls = [];
  const port = { onmessage: null, postMessage: (lang) => calls.push(lang) };
  const host = { DemaSpeech: port };
  assert.equal(hasSpeech(host), true);
  assert.equal(await voiceRoute("ca-ES", host), "remote");
  assert.deepEqual(calls, []);
  const start = () => startDictation({
    host, lang: "ca-ES", route: "remote",
    onText: (text) => calls.push(text), onError: (error) => calls.push(error), onEnd: () => calls.push("end"),
  });
  const first = start();
  const late = port.onmessage;
  first.cancel();
  late({ data: "descartat" });
  start();
  port.onmessage({ data: "" });
  start();
  port.onmessage({ data: "  prova  " });
  assert.deepEqual(calls, ["ca-ES", "end", "ca-ES", "no-speech", "end", "ca-ES", "prova", "end"]);
  assert.equal(port.onmessage, null);
});
