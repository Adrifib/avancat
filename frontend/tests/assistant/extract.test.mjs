// Run from the repository root:
//   node --experimental-strip-types --test frontend/tests/assistant/
// Only fictitious text. No network, no browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clauses, extract, severity, toPatch } from "../../src/features/assistant/extract.ts";

const CATALOG = ["fatigue", "pain", "sleep_quality", "activity", "stress", "mood", "concentration", "weakness", "sensory",
  "vision", "mobility", "spasticity", "urinary", "infection", "thermal_exposure", "medication_change"];

const values = (text) => Object.fromEntries(extract(text, CATALOG).findings.map((finding) => [finding.id, finding.value]));

test("frase llarga en català: intensitats, negació i camp ambigu", () => {
  const result = values("Avui estic molt cansada, he dormit malament, em costa concentrar-me i noto una mica de formigueig a les mans. No tinc dolor.");
  assert.deepEqual(result, { fatigue: 3, sleep_quality: 1, concentration: null, sensory: 1, pain: 0 });
});

test("«he dormit fatal» és la qualitat més baixa", () => {
  assert.deepEqual(values("Avui estic molt cansada i he dormit fatal."), { fatigue: 3, sleep_quality: 0 });
});

test("la negació només afecta la seva clàusula", () => {
  const { findings } = extract("No tinc dolor, però em costa caminar.", CATALOG);
  assert.deepEqual(findings.map(({ id, value }) => [id, value]), [["pain", 0], ["mobility", null]]);
  assert.match(findings[1].note, /intensitat/);
});

test("el passat no s’aplica i una valoració general no omple cap camp", () => {
  const result = extract("Ahir tenia mareig, però avui em trobo bé.", CATALOG);
  assert.deepEqual(result.findings, []);
  assert.equal(result.notes.length, 2);
  assert.match(result.notes[0], /passat/);
  assert.match(result.notes[1], /general/);
});

test("castellà: dues intensitats diferents en dues clàusules", () => {
  assert.deepEqual(values("Tengo bastante estrés y un poco de visión borrosa."), { stress: 2, vision: 1 });
});

test("castellà: «aunque» separa son i fatiga", () => {
  assert.deepEqual(values("He dormido bien, aunque sigo teniendo mucha fatiga."), { sleep_quality: 2, fatigue: 3 });
});

test("«ni» estén la negació a tots dos símptomes", () => {
  assert.deepEqual(values("No tengo hormigueo ni dolor."), { sensory: 0, pain: 0 });
});

test("sense intensitat no s’inventa cap valor", () => {
  assert.deepEqual(values("Estic cansada."), { fatigue: null });
  assert.deepEqual(values("Estic sense força a les cames."), { weakness: null });
});

test("dues versions del mateix camp queden per revisar", () => {
  const [finding] = extract("Tinc molta fatiga. Bé, una mica de fatiga.", CATALOG).findings;
  assert.equal(finding.id, "fatigue");
  assert.equal(finding.value, null);
  assert.match(finding.note, /dues versions/);
});

test("paraules d’intensitat contradictòries a la mateixa clàusula", () => {
  assert.equal(severity("molt una mica"), "conflict");
  assert.equal(severity("molt poc"), 1);
  assert.equal(severity("res"), null);
});

test("el temps es manté dins la frase fins que una clàusula en diu un altre", () => {
  assert.deepEqual(clauses("Ahir vaig dormir malament i tenia dolor, però avui estic bé").map((clause) => clause.past), [true, true, false]);
});

test("només es proposen camps del catàleg rebut", () => {
  assert.deepEqual(values("Tinc molta fatiga"), { fatigue: 3 });
  assert.deepEqual(extract("Tinc molta fatiga", ["pain"]).findings, []);
});

test("cap diagnòstic ni empitjorament: només camps del registre", () => {
  const ids = extract("Crec que és un brot, estic pitjor i molt cansada", CATALOG).findings.map((finding) => finding.id);
  assert.deepEqual(ids, ["fatigue"]);
});

test("el patch només porta valors triats; buit o «no ho apliquis» no toquen res", () => {
  assert.deepEqual(toPatch({ fatigue: 3, pain: 0, mobility: null, stress: undefined }), { fatigue: 3, pain: 0 });
});
