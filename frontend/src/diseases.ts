import { useEffect, useState } from "react";
import { api } from "./api";
import type { CatalogItem, PatientProfile } from "./types";
import { CRISIS_SIGNS } from "./types";

/** Malalties de La Marató 2026 que cobreix el pilot (contracte de dema-patologies-03). */
export type DiseaseId = "ms" | "alzheimer" | "parkinson" | "als" | "huntington" | "duchenne" | "mg" | "sma";
export type Disease = { id: string; label: string; signs: { id: string; label: string }[]; catalog: CatalogItem[]; event?: string };

export const DISEASE_IDS: DiseaseId[] = ["ms", "alzheimer", "parkinson", "als", "huntington", "duchenne", "mg", "sma"];

/** Noms catalans de reserva mentre GET /diseases no respon. */
export const DISEASE_LABELS: Record<DiseaseId, string> = {
  ms: "Esclerosi múltiple",
  alzheimer: "Alzheimer",
  parkinson: "Parkinson",
  als: "ELA (esclerosi lateral amiotròfica)",
  huntington: "Huntington",
  duchenne: "Distròfia muscular de Duchenne",
  mg: "Miastènia gravis",
  sma: "Atròfia muscular espinal (AME)",
};

/** Com es diu un empitjorament en cada malaltia. «Brot» només en esclerosi múltiple (docs/patologies-evidencia.md). */
export type EventWords = { name: string; button: string; question: string; hint: string };
export const DISEASE_EVENT: Record<DiseaseId, EventWords> = {
  ms: {
    name: "brot", button: "Crec que tinc un brot", question: "Creus que és un brot?",
    hint: "Si notes alguna cosa nova o molt més forta que dura més de 24 hores (visió, força, equilibri, formigueig…), marca-ho com a possible brot.",
  },
  alzheimer: {
    name: "canvi de memòria o de conducta", button: "Noto un canvi important", question: "Notes un canvi important respecte del dia a dia?",
    hint: "Si notes més desorientació, canvis de conducta o més necessitat d’ajuda que de costum, anota-ho. Una confusió d’inici sobtat necessita valoració urgent.",
  },
  parkinson: {
    name: "període OFF o empitjorament", button: "Tinc un període OFF o un empitjorament", question: "És un període OFF o un empitjorament?",
    hint: "Si notes més lentitud, rigidesa, tremolor o moviments involuntaris que limiten l’activitat, anota-ho amb l’hora d’inici.",
  },
  als: {
    name: "empitjorament de la parla, la deglució o la respiració", button: "Noto un empitjorament", question: "Notes un empitjorament?",
    hint: "Si notes canvis en la parla, en empassar, en la respiració o en l’autonomia, anota-ho. Una dificultat greu per respirar és urgent: truca al 112.",
  },
  huntington: {
    name: "empitjorament motor, cognitiu o de conducta", button: "Noto un empitjorament", question: "Notes un empitjorament?",
    hint: "Si notes més moviments involuntaris, més inestabilitat o canvis de conducta o d’atenció, anota-ho separant què ha canviat.",
  },
  duchenne: {
    name: "empitjorament de la força o la respiració", button: "Noto un empitjorament", question: "Notes un empitjorament?",
    hint: "Si notes menys força, més cansament, més dificultat per tossir o respirar, anota-ho. Una dificultat respiratòria aguda és urgent.",
  },
  mg: {
    name: "empitjorament miastènic", button: "Noto més debilitat", question: "Notes més debilitat que de costum?",
    hint: "Si notes parpelles més caigudes, visió doble, veu més feble o més fatigabilitat, anota-ho. Dificultat greu per respirar o empassar pot ser una crisi: truca al 112.",
  },
  sma: {
    name: "empitjorament de la força, la deglució o la respiració", button: "Noto un empitjorament", question: "Notes un empitjorament?",
    hint: "Si notes menys força o més dificultat per empassar, tossir o respirar que de costum, anota-ho. Un problema respiratori pot requerir valoració ràpida.",
  },
};

export function isDiseaseId(value: unknown): value is DiseaseId {
  return typeof value === "string" && (DISEASE_IDS as string[]).includes(value);
}

/** Perfils antics complets sense camp «disease» són d'esclerosi múltiple (migració en lectura). */
export function diseaseOf(profile: PatientProfile): DiseaseId | null {
  if (isDiseaseId(profile.disease)) return profile.disease;
  return profile.complete ? "ms" : null;
}

export function diseaseLabel(id: string | null | undefined, list?: Disease[] | null) {
  if (!id) return null;
  return list?.find((item) => item.id === id)?.label ?? (isDiseaseId(id) ? DISEASE_LABELS[id] : id);
}

export function eventWords(id: string | null | undefined): EventWords {
  return isDiseaseId(id) ? DISEASE_EVENT[id] : DISEASE_EVENT.ms;
}

/** Llista de reserva: només hi ha signes coneguts d'EM fins que el servidor doni els de cada malaltia. */
function fallback(): Disease[] {
  return DISEASE_IDS.map((id) => ({
    id, label: DISEASE_LABELS[id], catalog: [],
    signs: id === "ms" ? CRISIS_SIGNS.map(([sign, label]) => ({ id: sign, label })) : [],
  }));
}

let cache: Promise<Disease[]> | null = null;
const TIMEOUT_MS = 8000;

/** GET /diseases una sola vegada per pàgina. Només es desa una resposta bona: un error o un temps
 * d'espera esgotat es poden tornar a provar. */
export function fetchDiseases(): Promise<Disease[]> {
  cache ??= (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const list = await api<Disease[]>("/diseases", { signal: controller.signal });
      if (!Array.isArray(list) || !list.length) throw new Error("Llista de malalties buida");
      return list;
    } finally {
      clearTimeout(timer);
    }
  })();
  cache.catch(() => { cache = null; });
  return cache;
}

/** Compatibilitat: si el servidor falla, la llista de reserva (només noms i signes d'EM). */
export function loadDiseases(): Promise<Disease[]> {
  return fetchDiseases().catch(() => fallback());
}

export function useDiseases() {
  return useDiseaseList().list ?? null;
}

export type DiseaseList = { list: Disease[] | null; loading: boolean; failed: boolean; retry: () => void };

/** Estat complet de GET /diseases: permet ensenyar «carregant» o «error» amb un botó per reintentar. */
export function useDiseaseList(): DiseaseList {
  const [state, setState] = useState<{ status: "loading" | "ok" | "failed"; list: Disease[] | null }>({ status: "loading", list: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    setState((current) => ({ ...current, status: "loading" }));
    fetchDiseases().then(
      (list) => { if (live) setState({ status: "ok", list }); },
      () => { if (live) setState({ status: "failed", list: fallback() }); },
    );
    return () => { live = false; };
  }, [attempt]);
  return {
    list: state.status === "loading" ? null : state.list,
    loading: state.status === "loading",
    failed: state.status === "failed",
    retry: () => setAttempt((value) => value + 1),
  };
}

/** Signes propis d'una malaltia, o null si encara no se saben (cal esperar o reintentar).
 * En EM hi ha sempre els signes coneguts de reserva. */
export function knownSigns(id: string | null | undefined, state: DiseaseList): { id: string; label: string }[] | null {
  if (id === "ms" || !id) return signsFor("ms", state.failed ? null : state.list);
  if (state.loading || state.failed) return null;
  return signsFor(id, state.list);
}

export function signsFor(id: string | null | undefined, list: Disease[] | null): { id: string; label: string }[] {
  const found = list?.find((item) => item.id === id);
  if (found) return found.signs;
  return id === "ms" || !id ? CRISIS_SIGNS.map(([sign, label]) => ({ id: sign, label })) : [];
}
