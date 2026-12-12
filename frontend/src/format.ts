const dateFormat = new Intl.DateTimeFormat("ca-ES", { day: "numeric", month: "short", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("ca-ES", { weekday: "short", day: "numeric", month: "short" });
const longDate = new Intl.DateTimeFormat("ca-ES", { weekday: "long", day: "numeric", month: "long" });
const timeFormat = new Intl.DateTimeFormat("ca-ES", { hour: "2-digit", minute: "2-digit" });
const dateTime = new Intl.DateTimeFormat("ca-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export const EMPTY = "—";

export function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`;
}

function parseLocal(date: string) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function formatDate(date?: string | null) {
  return date ? dateFormat.format(parseLocal(date)) : EMPTY;
}

export function formatShortDate(date?: string | null) {
  return date ? shortDate.format(parseLocal(date)) : EMPTY;
}

export function formatTime(timestamp?: string | null) {
  return timestamp ? timeFormat.format(new Date(timestamp)) : EMPTY;
}

export function formatDateTime(timestamp?: string | null) {
  return timestamp ? dateTime.format(new Date(timestamp)) : EMPTY;
}

export function formatNumber(value?: number | null, unit = "", digits = 1) {
  if (value == null || Number.isNaN(value)) return EMPTY;
  const text = value.toLocaleString("ca-ES", { maximumFractionDigits: digits });
  return unit ? `${text} ${unit}` : text;
}

export function formatSigned(value?: number | null, unit = "", digits = 1) {
  if (value == null) return EMPTY;
  const text = formatNumber(Math.abs(value), unit, digits);
  return `${value > 0 ? "+" : value < 0 ? "−" : ""}${text}`;
}

export function localDateTimeInput(date = new Date()) {
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

export function fromLocalInput(value: string) {
  return value ? new Date(value).toISOString() : null;
}

export function formatLongDate(date?: string | null) {
  if (!date) return EMPTY;
  const text = longDate.format(parseLocal(date));
  return text.charAt(0).toUpperCase() + text.slice(1);
}
