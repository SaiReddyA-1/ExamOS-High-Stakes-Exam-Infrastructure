import { useQuery } from "@tanstack/react-query";
import type { notificationsApi, paymentsApi, registrationApi, scoringApi, lookupApi } from "@ph/contracts";
import { api, request, type TimelineItem } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDateTime } from "../../lib/format";

export type MyApplication = registrationApi.MyApplication;
export type OrderView = paymentsApi.OrderView;
export type MyResults = lookupApi.RevisionView[];
export type ObjectionView = Infer<typeof scoringApi.ObjectionViewSchema>;
export type KeyVersionView = Infer<typeof scoringApi.KeyVersionViewSchema>;
export type NotificationView = Infer<typeof notificationsApi.NotificationViewSchema>;
type Infer<T extends { _output: unknown }> = T["_output"];

/* ---------- queries ---------- */

export function useMyStatus(poll: (timeline: TimelineItem[]) => boolean = () => false) {
  return useQuery({
    queryKey: ["me", "status"],
    queryFn: ({ signal }) => api.myStatus(signal),
    refetchInterval: (q) => (q.state.data && poll(q.state.data.timeline) ? 5000 : false),
  });
}

export function useMyOrders(poll: (orders: OrderView[]) => boolean = () => false) {
  return useQuery({
    queryKey: ["me", "orders"],
    queryFn: ({ signal }) => request<Infer<typeof paymentsApi.MyOrdersResponseSchema>>("payments", "/me/orders", { signal }),
    select: (d) => d.orders,
    refetchInterval: (q) => (q.state.data && poll(q.state.data.orders) ? 5000 : false),
  });
}

export function useSessionToken(): string | null {
  return useAuth().session?.token ?? null;
}

/* ---------- timeline reading (the status feed is a list of facts; the UI holds no rule) ---------- */

/** Reads a string or number from a summary by trying several key paths such as "centre.name". */
export function pick(summary: Record<string, unknown> | undefined, ...paths: string[]): string | null {
  if (!summary) return null;
  for (const p of paths) {
    let cur: unknown = summary;
    for (const part of p.split(".")) {
      cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[part] : undefined;
    }
    if (typeof cur === "string" && cur) return cur;
    if (typeof cur === "number") return String(cur);
  }
  return null;
}

export interface CardRow {
  version: number;
  status: "ready" | "superseded" | "withdrawn";
  reason: string | null;
  issuedAt: string;
  invalidatedAt: string | null;
  centre: string | null;
  shift: string | null;
  seat: string | null;
}

export interface SeatFact {
  centre: string | null;
  address: string | null;
  shift: string | null;
  date: string | null;
  reporting: string | null;
  seat: string | null;
  at: string;
}

const byTime = (a: TimelineItem, b: TimelineItem) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt);

export function seatFact(timeline: TimelineItem[]): SeatFact | null {
  const s = [...timeline].sort(byTime).reverse().find((t) => t.type === "seat.assigned");
  if (!s) return null;
  return {
    centre: pick(s.summary, "centreName", "centre.name", "centre"),
    address: pick(s.summary, "centre.address", "address"),
    shift: pick(s.summary, "shiftId", "shift.id", "shift"),
    date: pick(s.summary, "shift.date", "date"),
    reporting: pick(s.summary, "shift.reportingTime", "reportingTime"),
    seat: pick(s.summary, "seatNo", "seat"),
    at: s.occurredAt,
  };
}

/** One row per issued card version, newest first, marked replaced when an invalidation event names it. */
export function cardRows(timeline: TimelineItem[]): CardRow[] {
  const sorted = [...timeline].sort(byTime);
  const issued = sorted.filter((t) => t.type === "admitcard.issued");
  const inval = sorted.filter((t) => t.type === "admitcard.invalidated");
  const rows: CardRow[] = issued.map((t, i) => {
    const v = Number(pick(t.summary, "cardVersion", "card.version", "version") ?? i + 1);
    const hit = inval.find((x) => {
      const iv = pick(x.summary, "cardVersion", "card.version", "version");
      return iv !== null ? Number(iv) === v : Date.parse(x.occurredAt) >= Date.parse(t.occurredAt);
    });
    const st = hit ? pick(hit.summary, "status") : null;
    return {
      version: v,
      status: hit ? (st === "withdrawn" ? "withdrawn" : "superseded") : "ready",
      reason: hit ? pick(hit.summary, "reason") : null,
      issuedAt: pick(t.summary, "issuedAt", "card.issuedAt") ?? t.occurredAt,
      invalidatedAt: hit ? (pick(hit.summary, "at") ?? hit.occurredAt) : null,
      centre: pick(t.summary, "centreName", "seat.centreName"),
      shift: pick(t.summary, "shiftId", "seat.shiftId"),
      seat: pick(t.summary, "seatNo", "seat.seatNo"),
    };
  });
  return rows.sort((a, b) => b.version - a.version);
}

export function hasEvent(timeline: TimelineItem[], type: string): boolean {
  return timeline.some((t) => t.type === type);
}

/* ---------- small formats ---------- */

/** "Rs 500.00" */
export function rupees(paise: number): string {
  return `Rs ${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function signedDelta(delta: string): { text: string; words: string; tone: "up" | "down" | "none" } {
  const n = Number(delta);
  if (!Number.isFinite(n) || n === 0) return { text: "0.00", words: "no change", tone: "none" };
  const abs = Math.abs(n).toFixed(2);
  return n > 0 ? { text: `+${abs}`, words: `plus ${abs} marks`, tone: "up" } : { text: `-${abs}`, words: `minus ${abs} marks`, tone: "down" };
}

export function when(iso: string | null | undefined): string {
  return iso ? fmtDateTime(iso) : "Not recorded";
}

export const DISTRICTS = Array.from({ length: 30 }, (_, i) => `District ${String(i + 1).padStart(2, "0")}`);
export const POSTS = Array.from({ length: 8 }, (_, i) => `P${String(i + 1).padStart(2, "0")}`);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "2001-03-07" to "7 Mar 2001". Pure string work, so no time zone can move the day. */
export function fmtDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[1]}`;
}

/** Server reasons arrive in lower case ("centre cancelled"); show them as sentences. */
export function sentence(s: string): string {
  const t = s.trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) + (/[.!?]$/.test(t) ? "" : ".") : t;
}
