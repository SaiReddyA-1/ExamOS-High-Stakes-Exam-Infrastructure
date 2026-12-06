const TZ = "Asia/Kolkata";

const dateTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const dateOnly = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" });
const timeOnly = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** "20 Dec 2026, 10:00 IST" */
export function fmtDateTime(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return `${dateTime.format(t)} IST`;
}

/** "10:00 on 20 Dec 2026 (IST)" */
export function fmtPublishAt(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return `${timeOnly.format(t)} on ${dateOnly.format(t)} (IST)`;
}

/** The one placeholder word for a value that does not exist yet. */
export const NOT_YET = "Not yet";

export function fmtMarks(v: string | null | undefined): string {
  return v ?? NOT_YET;
}

/** "7 Mar 2001" */
export function fmtDate(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return dateOnly.format(t);
}

/** "14:05 IST" from epoch milliseconds, 24 hour. */
export function fmtClockIst(ms: number): string {
  return `${timeOnly.format(ms)} IST`;
}

export function fmtInt(n: number): string {
  return new Intl.NumberFormat("en-IN").format(n);
}

/** Only same-origin absolute paths may be used as a redirect target. */
export function safeNext(next: string | null): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  return next;
}
