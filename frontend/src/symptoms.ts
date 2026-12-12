import type { CatalogItem } from "./types";

/** Visual groups for the daily log. Each has its own pastel colour (see styles.css `.cat-*`). */
export type Group = { id: string; label: string; className: string; items: string[] };

export const GROUPS: Group[] = [
  { id: "physical", label: "Benestar físic", className: "cat-physical", items: ["fatigue", "pain"] },
  { id: "sleep", label: "Son i descans", className: "cat-sleep", items: ["sleep_quality"] },
  { id: "emotional", label: "Benestar emocional", className: "cat-emotional", items: ["stress", "mood", "concentration"] },
  { id: "neuro", label: "Símptomes neurològics", className: "cat-neuro", items: ["weakness", "sensory", "vision", "mobility", "spasticity", "urinary"] },
  { id: "activity", label: "Activitat física", className: "cat-activity", items: ["activity"] },
  { id: "environment", label: "Factors ambientals", className: "cat-environment", items: ["infection", "thermal_exposure", "medication_change"] },
];

const GROUPED = new Set(GROUPS.flatMap((group) => group.items));

/** Grups per al catàleg de la malaltia: els ítems que no tenen grup propi van a «Símptomes de la teva malaltia». */
export function groupsFor(catalog: CatalogItem[]): Group[] {
  const extra = catalog.filter((item) => !GROUPED.has(item.id));
  const symptoms = extra.filter((item) => item.category !== "context").map((item) => item.id);
  const context = extra.filter((item) => item.category === "context").map((item) => item.id);
  const groups = GROUPS.map((group) => group.id === "environment" ? { ...group, items: [...group.items, ...context] } : group);
  if (symptoms.length) groups.splice(3, 0, { id: "disease", label: "Símptomes de la teva malaltia", className: "cat-neuro", items: symptoms });
  return groups;
}

export const EMOJI: Record<string, string> = {
  fatigue: "🔋",
  pain: "⚡",
  sleep_quality: "😴",
  activity: "🚶",
  stress: "😣",
  mood: "🙂",
  concentration: "🧠",
  weakness: "🦵",
  sensory: "✋",
  vision: "👁️",
  mobility: "🦯",
  spasticity: "💪",
  urinary: "💧",
  infection: "🤒",
  thermal_exposure: "🌡️",
  medication_change: "💊",
};

/** Short tile names: the full catalogue label stays as the accessible name. */
export const SHORT: Record<string, string> = {
  sleep_quality: "Son",
  mood: "Ànim",
  concentration: "Concentració",
  sensory: "Sensibilitat",
  vision: "Visió",
  mobility: "Mobilitat",
  urinary: "Bufeta",
  infection: "Febre",
  thermal_exposure: "Calor o fred",
  medication_change: "Medicació",
};

export function optionsFor(item: CatalogItem): { value: number; label: string }[] {
  return item.kind === "ternary"
    ? [{ value: 1, label: "Sí" }, { value: 0, label: "No" }]
    : item.options.map((label, value) => ({ value, label }));
}

export function valueLabel(item: CatalogItem, value: number | null | undefined) {
  if (value == null) return null;
  return optionsFor(item).find((option) => option.value === value)?.label ?? String(value);
}
