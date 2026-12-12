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

/** GET /diseases una sola vegada per pàgina; si el servidor encara no el té, la llista de reserva. */
export function loadDiseases(): Promise<Disease[]> {
  cache ??= api<Disease[]>("/diseases").then(
    (list) => (Array.isArray(list) && list.length ? list : fallback()),
    () => { cache = null; return fallback(); },
  );
  return cache;
}

export function useDiseases() {
  const [list, setList] = useState<Disease[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadDiseases().then((value) => { if (live) setList(value); });
    return () => { live = false; };
  }, []);
  return list;
}

export function signsFor(id: string | null | undefined, list: Disease[] | null): { id: string; label: string }[] {
  const found = list?.find((item) => item.id === id);
  if (found) return found.signs;
  return id === "ms" || !id ? CRISIS_SIGNS.map(([sign, label]) => ({ id: sign, label })) : [];
}
