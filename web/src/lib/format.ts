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

export function fmtMarks(v: string | null | undefined): string {
  return v ?? "None";
}

export function fmtInt(n: number): string {
  return new Intl.NumberFormat("en-IN").format(n);
}

/** Only same-origin absolute paths may be used as a redirect target. */
export function safeNext(next: string | null): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return null;
  return next;
}
