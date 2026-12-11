// Conversió d'imports sense coma flotant: l'API treballa en cèntims enters.

const euros = new Intl.NumberFormat("ca-ES", { style: "currency", currency: "EUR" });

export function formatCents(cents: number): string {
  return euros.format(cents / 100);
}

/** "125,50" | "125.5" | "1.234,56" | "1234" -> cèntims. null si no és vàlid. */
export function parseEuros(text: string): number | null {
  const clean = text.trim().replace(/[\s€]/g, "");
  if (!clean) return null;
  const normalized = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(clean)
    ? clean.replace(/\./g, "").replace(",", ".")
    : clean.replace(",", ".");
  const match = /^(\d{1,7})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
}

export function centsToInput(cents: number | null | undefined): string {
  if (cents == null) return "";
  const whole = Math.trunc(cents / 100);
  const rest = String(cents % 100).padStart(2, "0");
  return `${whole},${rest}`;
}

const dateFormat = new Intl.DateTimeFormat("ca-ES", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const monthFormat = new Intl.DateTimeFormat("ca-ES", { month: "long", year: "numeric", timeZone: "UTC" });

export function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? value : dateFormat.format(parsed);
}

export function formatMonth(value: string): string {
  const parsed = new Date(`${value}-01T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? value : monthFormat.format(parsed);
}

export function formatDays(days: number | null | undefined): string {
  if (days == null) return "—";
  return days === 1 ? "1 dia" : `${days} dies`;
}
