import { ApiError, request, type Service } from "../../lib/api";

/* Local view types. Shapes follow the contracts in @ph/contracts (allocationApi, admitcardApi, scoringApi,
   scanningApi, lookupApi) and the common ops routes every service has. */

/** The scanning service is routed by the gateway like the others; the foundation `Service` union has not listed it yet. */
const SCANNING = "scanning" as Service;

export const OPS_SERVICES = [
  "registration",
  "payments",
  "allocation",
  "admitcard",
  "scanning",
  "scoring",
  "lookup",
  "notifications",
] as const;
export type OpsService = (typeof OPS_SERVICES)[number];
const svc = (s: OpsService): Service => (s === "scanning" ? SCANNING : (s as Service));

export const SHIFTS = ["S1", "S2", "S3"] as const;

/* ---------- allocation ---------- */

export interface AllocationRun {
  runId: string;
  kind: "full" | "amendment";
  status: "queued" | "running" | "completed" | "failed";
  seed: number | null;
  inputHash: string | null;
  resultHash: string | null;
  assigned: number;
  unplaced: number;
}
export interface OccupancyItem {
  centreId: string;
  shiftId: string;
  seatType: "general" | "ground" | "scribe";
  capacity: number;
  assigned: number;
}
export interface CentreInfo {
  centreId: string;
  name: string;
  address: string;
  district: string;
}
export interface VerifyResult {
  match: boolean;
  storedHash: string;
  recomputedHash: string;
}
export interface UnplacedItem {
  candidateId: string;
  reason: string;
  runId: string;
}

export const allocation = {
  runs: (signal?: AbortSignal) => request<{ items: AllocationRun[] }>("allocation", "/admin/allocation/runs", { signal }),
  occupancy: (signal?: AbortSignal) => request<{ items: OccupancyItem[] }>("allocation", "/admin/allocation/occupancy", { signal }),
  centres: (signal?: AbortSignal) => request<{ centres: CentreInfo[] }>("allocation", "/admin/centres", { signal }),
  unplaced: (signal?: AbortSignal) =>
    request<{ items: UnplacedItem[]; nextCursor: string | null }>("allocation", "/admin/allocation/unplaced?limit=50", { signal }),
  start: (seed?: number) =>
    request<{ runId: string }>("allocation", "/admin/allocation/runs", { method: "POST", body: seed === undefined ? {} : { seed } }),
  verify: () => request<VerifyResult>("allocation", "/admin/allocation/verify", { method: "POST", body: {} }),
};

/* ---------- admit cards ---------- */

export interface CardRun {
  runId: string;
  total: number;
  done: number;
  pending: number;
  status: "running" | "completed";
}
export const admitcards = {
  runs: (signal?: AbortSignal) => request<{ items: CardRun[] }>("admitcard", "/admin/admit-cards/runs", { signal }),
  start: () => request<{ runId: string; total: number }>("admitcard", "/admin/admit-cards/runs", { method: "POST", body: {} }),
};

/* ---------- queues, invariants, alerts ---------- */

export interface QueueDepth {
  name: string;
  exists: boolean;
  ready: number;
  unacked: number;
  consumers: number;
}
export interface QueuesResponse {
  queues: QueueDepth[];
  outbox?: { unpublished: number; oldestAgeMs: number | null };
}
export interface SelfCheck {
  id: string;
  name: string;
  ok: boolean;
  checked: number;
  violations: number;
  sample: unknown[];
}
export interface AlertView {
  eventId: string;
  code: string;
  severity: "info" | "warning" | "critical";
  message: string;
  context: Record<string, unknown>;
  occurredAt: string;
  acknowledged: boolean;
}

export const ops = {
  queues: (s: OpsService, signal?: AbortSignal) => request<QueuesResponse>(svc(s), "/ops/queues", { signal }),
  invariants: (s: OpsService, signal?: AbortSignal) => request<SelfCheck[]>(svc(s), "/ops/invariants", { signal }),
  requeue: (s: OpsService, queue: string, count?: number) =>
    request<{ requeued: number }>(svc(s), `/ops/dlq/${encodeURIComponent(queue)}/requeue`, {
      method: "POST",
      body: count === undefined ? {} : { count },
    }),
};
export const lookup = {
  alerts: (signal?: AbortSignal) => request<{ items: AlertView[] }>("lookup", "/admin/alerts", { signal }),
  overview: (signal?: AbortSignal) => request<{ counts: Record<string, number> }>("lookup", "/admin/overview", { signal }),
};

export interface ServiceResult<T> {
  service: OpsService;
  data: T | null;
  error: ApiError | null;
}

/** Calls one route on several services. A service that is down becomes an error row, never a failed page. */
export async function settleAll<T>(
  services: readonly OpsService[],
  call: (s: OpsService) => Promise<T>,
): Promise<ServiceResult<T>[]> {
  const out = await Promise.allSettled(services.map((s) => call(s)));
  return out.map((r, i) => ({
    service: services[i]!,
    data: r.status === "fulfilled" ? r.value : null,
    error: r.status === "rejected" ? (r.reason instanceof ApiError ? r.reason : new ApiError(0, "NETWORK", "", "")) : null,
  }));
}

/* ---------- scoring ---------- */

export interface PipelineStep {
  step: string;
  status: "pending" | "running" | "done" | "failed";
  error: string | null;
  attempts: number;
}
export interface PipelineRun {
  id: string;
  trigger: string;
  status: "running" | "completed" | "failed";
  steps: PipelineStep[];
}
export interface RevisionSummary {
  revisionNo: number;
  kind: "provisional" | "final" | "correction";
  reason: string;
  status: "draft" | "approved";
  publishAt: string | null;
  entryCount: number;
  supersedes: number | null;
}
export interface RevisionDetail extends RevisionSummary {
  changedCount?: number;
  keyVersions?: Record<string, number>;
  normalisationVersion?: number | null;
  snapshot?: { objectKey: string | null; sha256: string | null };
  gateEvidence?: unknown;
}
export interface GateBlocker {
  gate: string;
  detail: string;
}

export const scoring = {
  pipeline: (signal?: AbortSignal) => request<{ items: PipelineRun[] }>("scoring", "/admin/pipeline", { signal }),
  retry: (id: string) => request<unknown>("scoring", `/admin/pipeline/${encodeURIComponent(id)}/retry`, { method: "POST", body: {} }),
  revisions: (signal?: AbortSignal) => request<{ items: RevisionSummary[] }>("scoring", "/admin/revisions", { signal }),
  revision: (no: number, signal?: AbortSignal) => request<RevisionDetail>("scoring", `/admin/revisions/${no}`, { signal }),
};

/**
 * Approve a revision. The shared client drops `error.blockers` from a 409, and this screen must show them, so the
 * call is made here and returns the blockers next to the status.
 */
export type ApproveOutcome =
  | { ok: true; revision: RevisionDetail }
  | { ok: false; status: number; code: string; message: string; traceId: string; blockers: GateBlocker[] };

export async function approveRevision(token: string | null, no: number, publishAt: string): Promise<ApproveOutcome> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json" };
  if (token) headers["authorization"] = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`/api/scoring/admin/revisions/${no}/approve`, { method: "POST", headers, body: JSON.stringify({ publishAt }) });
  } catch {
    return { ok: false, status: 0, code: "NETWORK", message: "", traceId: "", blockers: [] };
  }
  const text = await res.text();
  let json: unknown;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  if (res.ok) return { ok: true, revision: json as RevisionDetail };
  const env = (json as { error?: { code?: string; message?: string; traceId?: string; blockers?: unknown } } | undefined)?.error;
  const blockers = Array.isArray(env?.blockers)
    ? (env.blockers as unknown[]).flatMap((b) => {
        const o = b as Partial<GateBlocker>;
        return typeof o?.detail === "string" ? [{ gate: String(o.gate ?? "gate"), detail: o.detail }] : [];
      })
    : [];
  return {
    ok: false,
    status: res.status,
    code: env?.code ?? "ERROR",
    message: env?.message ?? "",
    traceId: env?.traceId ?? res.headers.get("x-trace-id") ?? "",
    blockers,
  };
}

/* ---------- scanning ---------- */

export interface ReviewItem {
  sheetId: string;
  candidateId: string | null;
  shiftId: string;
  reason: "unreadable" | "conflict";
  status: "open" | "resolved";
}
export interface ReviewSheet extends ReviewItem {
  partial: string | null;
  lowConfidence: number[];
  imagePath: string;
}
export interface IntakeView {
  shiftId: string;
  status: "open" | "closed";
  scoreable: number;
  sheetSetHash: string | null;
  openReviews: number;
  incompleteBatches: number;
  awaitingAttendance: number;
}
export const scanning = {
  queue: (signal?: AbortSignal) => request<{ items: ReviewItem[] }>(SCANNING, "/review/queue", { signal }),
  sheet: (id: string, signal?: AbortSignal) => request<ReviewSheet>(SCANNING, `/review/sheets/${encodeURIComponent(id)}`, { signal }),
  resolve: (id: string, body: { answers: string } | { void: true; reason: string }) =>
    request<{ outcome: "keyed" | "void" }>(SCANNING, `/review/sheets/${encodeURIComponent(id)}/resolve`, { method: "POST", body }),
  intake: (shift: string, signal?: AbortSignal) => request<IntakeView>(SCANNING, `/admin/intake/${shift}`, { signal }),
};
