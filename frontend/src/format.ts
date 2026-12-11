export function localDate(date: string, options: Intl.DateTimeFormatOptions = { dateStyle: "long" }) {
  return new Intl.DateTimeFormat("ca-ES", { ...options, timeZone: "UTC" })
    .format(new Date(date.slice(0, 10) + "T12:00:00Z"));
}

export function localTime(iso: string, zone: string) {
  return new Intl.DateTimeFormat("ca-ES", {
    day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: zone,
  }).format(new Date(iso));
}

export function dayOffset(date: string, amount: number) {
  const value = new Date(date + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + amount);
  return value.toISOString().slice(0, 10);
}

function wallTime(instant: Date, zone: string) {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    dateStyle: "short", timeStyle: "short", timeZone: zone, hourCycle: "h23",
  }).formatToParts(instant);
  const get = (kind: string) => parts.find(part => part.type === kind)?.value;
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

export function episodeTimestamp(input: string, zone: string) {
  const target = Date.parse(input + "Z");
  let instant = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    instant += target - Date.parse(wallTime(new Date(instant), zone) + "Z");
  }
  const date = new Date(instant);
  if (wallTime(date, zone) !== input) throw new Error("Aquesta hora no existeix a la zona seleccionada.");
  return date.toISOString();
}

export function episodeInputTime(iso: string | null, zone: string) {
  return iso ? wallTime(new Date(iso), zone) : "";
}
