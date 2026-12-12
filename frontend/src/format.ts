const dateFormat = new Intl.DateTimeFormat("ca-ES", { day: "numeric", month: "short", year: "numeric" });
const shortDate = new Intl.DateTimeFormat("ca-ES", { weekday: "short", day: "numeric", month: "short" });
const dateTimes = new Map<string, Intl.DateTimeFormat>();
const inputTimes = new Map<string, Intl.DateTimeFormat>();
const deviceTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

export const EMPTY = "—";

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

export function formatDateTime(timestamp?: string | null, timeZone = deviceTimeZone) {
  if (!timestamp) return EMPTY;
  let dateTime = dateTimes.get(timeZone);
  if (!dateTime) {
    dateTime = new Intl.DateTimeFormat("ca-ES", { dateStyle: "short", timeStyle: "short", timeZone });
    dateTimes.set(timeZone, dateTime);
  }
  return dateTime.format(new Date(timestamp));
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

export function recentDates(lastDay: string, count: number) {
  const end = Date.parse(lastDay + "T00:00:00Z");
  return Array.from({ length: count }, (_, day) =>
    new Date(end - (count - day - 1) * 86_400_000).toISOString().slice(0, 10),
  );
}

export function localDateTimeInput(date: Date, timeZone: string) {
  let formatter = inputTimes.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("sv-SE", {
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
      hourCycle: "h23", timeZone,
    });
    inputTimes.set(timeZone, formatter);
  }
  return formatter.format(date).replace(" ", "T");
}

export function fromLocalInput(value: string, timeZone: string) {
  const timestamp = Date.parse(value + ":00Z");
  if (!Number.isFinite(timestamp)) return null;
  // Check both offsets around a daylight-saving transition and reject nonexistent local times.
  for (const delta of [-86_400_000, 86_400_000]) {
    const probe = timestamp + delta;
    const offset = Date.parse(localDateTimeInput(new Date(probe), timeZone) + ":00Z") - probe;
    const instant = new Date(timestamp - offset);
    if (localDateTimeInput(instant, timeZone) === value) return instant.toISOString();
  }
  return null;
}
