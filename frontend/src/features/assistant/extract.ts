/**
 * Local, rule-based extraction of a daily log from free text in Catalan or Spanish.
 *
 * - Runs entirely in the browser: no network, no storage, no model.
 * - Returns proposals for the review step, never a saved entry. Only the person applies them.
 * - Never invents a symptom, an intensity, a diagnosis or a worsening. When the text does not say
 *   how strong something is, the proposal has `value: null` and asks the person to choose.
 * - An explicit absence ("no tinc dolor") is 0. A field the text does not mention is left out.
 * - Clauses about the past ("ahir", "ayer"…) are not applied to the form date.
 *
 * Kept free of runtime imports so it can be reused (e.g. by a future Flutter client via a port of
 * the same rules) and tested with `node --experimental-strip-types --test`.
 */

export type Finding = {
  id: string;
  /** Proposed value on the catalogue scale, or null when the person must choose. */
  value: number | null;
  /** Fragment of the text the proposal comes from. */
  evidence: string;
  /** Why the value is null or worth a second look. */
  note?: string;
};

export type Extraction = {
  findings: Finding[];
  /** Things the person should know that do not change the form (past, not in the catalogue…). */
  notes: string[];
};

type Kind = "severity" | "sleep" | "activity" | "mood" | "binary";
type Lexeme = { id: string; kind: Kind; pattern: RegExp };

// Patterns run on normalised text: lower case, no accents, typographic apostrophes as '.
const LEXICON: Lexeme[] = [
  { id: "fatigue", kind: "severity", pattern: /\b(cansad\w*|cansament|cansancio|fatiga\w*|esgotad\w*|agotad\w*|sense energia|sin energia)\b/g },
  { id: "pain", kind: "severity", pattern: /\b(dolor\w*|mal de (?:cap|cabeza|esquena|espalda|cames|piernas)|em fa mal|me duele\w*|duele\w*)\b/g },
  { id: "stress", kind: "severity", pattern: /\b(estres\w*|estressad\w*|estresad\w*|nervios\w*|ansietat|ansiedad)\b/g },
  { id: "concentration", kind: "severity", pattern: /\b(concentra\w*|boira mental|niebla mental)\b/g },
  { id: "weakness", kind: "severity", pattern: /\b(debilitat|debilidad|feble\w*|debil\w*|sense forca|sin fuerza\w*)\b/g },
  { id: "sensory", kind: "severity", pattern: /\b(formigue\w*|formigues|hormigue\w*|adormid\w*|entumecid\w*|pessigoll\w*)\b/g },
  { id: "vision", kind: "severity", pattern: /\b(visio\w*|vision\w*|vista (?:borros\w*|doble)|veig borros\w*|veo borros\w*)\b/g },
  { id: "mobility", kind: "severity", pattern: /\b((?:costa|cuesta|dificultat per|dificultad para|problemes per|problemas para|no puc|no puedo) caminar|mobilitat|movilidad|equilibri\w*)\b/g },
  { id: "spasticity", kind: "severity", pattern: /\b(espasticitat|espasticidad|rigidesa|rigidez|rigid\w*)\b/g },
  { id: "urinary", kind: "severity", pattern: /\b(orin\w*|pixar|bufeta|vejiga|urinari\w*)\b/g },
  { id: "sleep_quality", kind: "sleep", pattern: /\b(he dormit|he dormido|dormit|dormido|dormir|dormo|duermo|insomni\w*)\b/g },
  { id: "activity", kind: "activity", pattern: /\b(activitat|actividad|exercici|ejercicio|actiu|activa|activo)\b/g },
  { id: "mood", kind: "mood", pattern: /\b(anim|animo|animad\w*|trist\w*|desanimad\w*|content|contenta|contento)\b/g },
  { id: "infection", kind: "binary", pattern: /\b(febre|fiebre|infeccio|infeccion|constipad\w*|resfriad\w*|grip|gripe)\b/g },
  { id: "medication_change", kind: "binary", pattern: /\b(canvi de medicacio|cambio de medicacion|nova medicacio|nueva medicacion|canviat la medicacio|cambiado la medicacion)\b/g },
];

/** Words that are not catalogue fields: mentioned so the person knows they were not lost. */
const OUTSIDE = /\b(mareig|mareo|mareada?|mareat|vertig\w*|nausee?s|nauseas|vomit\w*)\b/;
/** A general statement ("em trobo bé") is not turned into any field. */
const GENERAL = /\b(em trobo|me encuentro|estic|estoy) (be|bien|millor|mejor)\b/;

const PAST = /\b(ahir|ayer|abans d'ahir|anteayer|la setmana passada|la semana pasada|l'altre dia|el otro dia|fa uns dies|hace unos dias)\b/;
const NOW = /\b(avui|hoy|ara|ahora|aquest mati|esta manana|aquesta nit|esta noche)\b/;
const NEGATION = /\b(no|ni|sense|sin|cap|gens|nada|ningun|ninguna)\b/;

const STRONG = /\b(molt|molta|molts|moltes|muy|mucho|mucha|muchos|muchas|moltissim\w*|muchisim\w*|fort|forta|fuerte|intens\w*|fatal|terrible|horrible|tremend\w*)\b/;
const MEDIUM = /\b(bastant|bastante|moderad\w*|moderat|forca)\b/;
const MILD = /\b(una mica|un poc|un poco|poquet|poquito|lleu|lleuger\w*|leve|ligera?|ligero|poc|poca|poco)\b/;

export function normalise(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’`´]/g, "'").replace(/·/g, "");
}

type Clause = { text: string; norm: string; past: boolean };

/** Sentences, then clauses split at commas and at contrast/coordination words. Time carries over
 * inside a sentence until a clause names its own time. */
export function clauses(text: string): Clause[] {
  const out: Clause[] = [];
  for (const sentence of text.split(/[.!?;\n]+/)) {
    let past = false;
    const parts = sentence.split(/,|\s(?:pero|però|aunque|encara que|sino|sinó|mentre que|i|y)\s/i);
    for (const part of parts) {
      const raw = part.trim();
      if (!raw) continue;
      const norm = normalise(raw);
      if (PAST.test(norm)) past = true;
      else if (NOW.test(norm)) past = false;
      out.push({ text: raw, norm, past });
    }
  }
  return out;
}

const MILD_PHRASE = /\b(molt poc\w*|muy poc\w*|una mica|un poc|un poco|poquet|poquito)\b/;

/** 0–3 from intensity words next to the symptom; null if none; "conflict" if they disagree. */
export function severity(segment: string): number | null | "conflict" {
  const levels = new Set<number>();
  let rest = segment;
  if (MILD_PHRASE.test(rest)) { levels.add(1); rest = rest.replace(MILD_PHRASE, " "); }
  if (STRONG.test(rest)) levels.add(3);
  if (MEDIUM.test(rest)) levels.add(2);
  if (MILD.test(rest)) levels.add(1);
  if (levels.size === 0) return null;
  return levels.size > 1 ? "conflict" : [...levels][0];
}

function sleepQuality(segment: string, negated: boolean): { value: number | null; note?: string } {
  if (/\b(fatal|horrible|terrible|molt malament|muy mal|gens|nada|insomni\w*)\b/.test(segment)) return { value: 0 };
  if (/\b(molt be|muy bien|genial|perfectament|perfectamente|de meravella)\b/.test(segment)) return negated ? { value: null, note: "Hi ha una negació: tria com has dormit." } : { value: 3 };
  if (/\b(malament|mal)\b/.test(segment)) return negated ? { value: null, note: "Hi ha una negació: tria com has dormit." } : { value: 1 };
  if (/\b(be|bien)\b/.test(segment)) return negated ? { value: null, note: "«No he dormit bé»: tria si ha estat baixa o molt baixa." } : { value: 2 };
  return { value: null, note: "No dius com has dormit: tria-ho tu." };
}

function activityLevel(segment: string, negated: boolean): { value: number | null; note?: string } {
  if (negated) return { value: 0 };
  if (/\b(molta|mucha|molt actiu|molt activa|muy activ\w*)\b/.test(segment)) return { value: 3 };
  if (/\b(bastant|bastante|moderad\w*)\b/.test(segment)) return { value: 2 };
  if (/\b(poca|poc actiu|poc activa|poco activ\w*)\b/.test(segment)) return { value: 1 };
  return { value: null, note: "No dius quanta activitat: tria-ho tu." };
}

function moodLevel(segment: string, negated: boolean): { value: number | null; note?: string } {
  if (negated) return { value: null, note: "Hi ha una negació: tria el teu estat d’ànim." };
  if (/\b(molt trist\w*|muy trist\w*)\b/.test(segment)) return { value: 0 };
  if (/\b(trist\w*|desanimad\w*|baix d'anim|bajo de animo)\b/.test(segment)) return { value: 1 };
  if (/\b(molt content\w*|muy content\w*|molt bon anim|muy buen animo)\b/.test(segment)) return { value: 3 };
  if (/\b(content\w*|animad\w*|bon anim|buen animo)\b/.test(segment)) return { value: 2 };
  return { value: null, note: "Tria el teu estat d’ànim." };
}

/**
 * @param text free text (typed or dictated), Catalan or Spanish
 * @param known catalogue ids to accept; anything else is dropped
 */
export function extract(text: string, known: Iterable<string>): Extraction {
  const ids = new Set(known);
  const found = new Map<string, Finding>();
  const notes: string[] = [];

  for (const clause of clauses(text)) {
    const hits: { lexeme: Lexeme; index: number; end: number }[] = [];
    for (const lexeme of LEXICON) {
      for (const match of clause.norm.matchAll(lexeme.pattern)) {
        hits.push({ lexeme, index: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
      }
    }
    hits.sort((a, b) => a.index - b.index);

    if (clause.past) {
      if (hits.length || OUTSIDE.test(clause.norm)) notes.push(`No s’aplica perquè parla del passat: «${clause.text}».`);
      continue;
    }
    if (OUTSIDE.test(clause.norm)) notes.push(`«${clause.text}» no correspon a cap camp del registre; no s’ha afegit.`);
    if (GENERAL.test(clause.norm) && hits.length === 0) notes.push(`«${clause.text}» és una valoració general; no omple cap camp.`);

    hits.forEach((hit, position) => {
      const { id, kind } = hit.lexeme;
      if (!ids.has(id)) return;
      if (found.has(id) && found.get(id)!.evidence === clause.text) return; // same word twice in one clause
      const start = position === 0 ? 0 : hits[position - 1].end;
      const end = position === hits.length - 1 ? clause.norm.length : hits[position + 1].index;
      // Words around the symptom, without the symptom itself ("sense força" is not "força").
      const segment = `${clause.norm.slice(start, hit.index)} ${clause.norm.slice(hit.end, end)}`;
      const negated = NEGATION.test(clause.norm.slice(0, hit.index));
      let finding: Finding;
      if (kind === "severity") {
        if (negated) finding = { id, value: 0, evidence: clause.text };
        else {
          const level = severity(segment);
          finding = level === "conflict" || level == null
            ? { id, value: null, evidence: clause.text, note: level == null ? "No dius la intensitat: tria-la tu." : "Hi ha paraules d’intensitat diferents: tria-la tu." }
            : { id, value: level, evidence: clause.text };
        }
      } else if (kind === "binary") {
        finding = { id, value: negated ? 0 : 1, evidence: clause.text };
      } else {
        const result = kind === "sleep" ? sleepQuality(segment, negated) : kind === "activity" ? activityLevel(segment, negated) : moodLevel(segment, negated);
        finding = { id, value: result.value, evidence: clause.text, ...(result.note ? { note: result.note } : {}) };
      }
      const previous = found.get(id);
      if (previous && previous.value !== finding.value) {
        found.set(id, { id, value: null, evidence: `${previous.evidence} / ${finding.evidence}`, note: "El text en dona dues versions: tria la correcta." });
      } else if (!previous) {
        found.set(id, finding);
      }
    });
  }
  return { findings: [...found.values()], notes };
}

/** Sparse patch from reviewed choices: only fields with a chosen value. */
export function toPatch(choices: Record<string, number | null | undefined>): Record<string, number> {
  const patch: Record<string, number> = {};
  for (const [id, value] of Object.entries(choices)) if (typeof value === "number") patch[id] = value;
  return patch;
}
