// Typed clients for the eight services, one method per route in TASKS.md "HTTP API by
// service". Default token: a controller token. Candidate calls pass { token } explicitly.
// Request and response shapes follow the contract; they move to @ph/contracts DTOs after P0-B2.
import type {
  AssignmentItem, CardItem, CentreInput, ManifestItem, NormalisationVersion, SelfCheck, ScoreItem, SheetItem,
  ShiftId, UnplacedItem, VerifyResponse,
} from "../contract-shapes.js";
import {
  ClockResponseSchema, QueuesResponseSchema, ResetResponseSchema,
  type ClockResponse, type QueuesResponse, type ResetResponse,
} from "@ph/contracts";
import type { ServiceName } from "../config.js";
import { createHttpClient, fetchAllPages } from "./http.js";
import type { HttpClient, RequestOptions } from "./http.js";

type Opts = Pick<RequestOptions, "token" | "headers" | "timeoutMs">;

// Routes every service gets from createApp.
export function opsRoutes(c: HttpClient) {
  return {
    health: () => c.get<unknown>("/health", { token: null }),
    selfChecks: () => c.get<SelfCheck[]>("/ops/invariants"),
    trace: (traceId: string) => c.get<unknown>(`/ops/trace/${encodeURIComponent(traceId)}`),
    // Exact shapes from @ph/contracts (TASKS.md "Clarified at skeleton merge"); anything else is an error.
    queues: async (): Promise<QueuesResponse> => QueuesResponseSchema.parse(await c.get<unknown>("/ops/queues")),
    requeueDlq: (queue: string) => c.post<unknown>(`/ops/dlq/${encodeURIComponent(queue)}/requeue`),
    replayOutbox: () => c.post<unknown>("/ops/outbox/replay"),
    // A reset purges the service's queues, which can take tens of seconds after a large run (platform purge limit 60 s).
    reset: async (): Promise<ResetResponse> => ResetResponseSchema.parse(await c.post<unknown>("/control/reset", undefined, { timeoutMs: 90_000 })),
    clock: async (body: { advanceMs: number } | { setTo: string } | { reset: true }): Promise<ClockResponse> =>
      ClockResponseSchema.parse(await c.post<unknown>("/control/clock", body)),
    setFaults: (faults: Record<string, unknown>) => c.put<unknown>("/control/faults", faults),
    getFaults: () => c.get<Record<string, unknown>>("/control/faults"),
  };
}

function registration(c: HttpClient) {
  return {
    login: (body: { username: string; password: string } | { candidateId: string; dob: string }) =>
      c.post<{ token: string; role: string }>("/auth/login", body, { token: null }),
    apply: (body: Record<string, unknown>, idempotencyKey: string) =>
      c.post<{ candidateId: string; token: string }>("/applications", body, { token: null, headers: { "idempotency-key": idempotencyKey } }),
    myApplication: (o: Opts) => c.get<unknown>("/me/application", o),
    putPhoto: (png: Buffer, contentType: string, o: Opts) =>
      c.request<{ photoVersion: number }>("PUT", "/me/photo", { ...o, rawBody: png, headers: { "content-type": contentType } }),
    bulkApplicants: (body: { count: number; seed: number; groundPercent: number; scribePercent: number; districts: string[]; posts: string[] }) =>
      c.post<unknown>("/control/bulk-applicants", body),
  };
}

function payments(c: HttpClient) {
  return {
    myOrders: (o: Opts) => c.get<unknown>("/me/orders", o),
    order: (orderId: string, o?: Opts) => c.get<unknown>(`/orders/${encodeURIComponent(orderId)}`, o),
    pay: (orderId: string, o?: Opts) => c.post<{ status: "paid" | "pending" | "failed"; attemptId: string }>(`/orders/${encodeURIComponent(orderId)}/pay`, undefined, o),
    discrepancies: () => c.get<unknown>("/admin/discrepancies"),
    summary: () => c.get<unknown>("/admin/summary"),
  };
}

function allocation(c: HttpClient) {
  return {
    putCentres: (centres: CentreInput[]) => c.put<unknown>("/admin/centres", { centres }),
    centres: () => c.get<unknown>("/admin/centres"),
    startRun: (seed?: number) => c.post<{ runId: string }>("/admin/allocation/runs", seed === undefined ? {} : { seed }),
    run: (runId: string) => c.get<Record<string, unknown>>(`/admin/allocation/runs/${encodeURIComponent(runId)}`),
    runs: () => c.get<unknown>("/admin/allocation/runs"),
    verify: () => c.post<{ match: boolean; storedHash: string; recomputedHash: string }>("/admin/allocation/verify"),
    cancelCentre: (centreId: string, reason: string) => c.post<{ runId: string }>(`/admin/centres/${encodeURIComponent(centreId)}/cancel`, { reason }),
    occupancy: () => c.get<unknown>("/admin/allocation/occupancy"),
    mySeat: (o: Opts) => c.get<unknown>("/me/seat", o),
    assignments: (q: { runId?: string; status?: string } = {}) => fetchAllPages<AssignmentItem>(c, "/admin/allocation/assignments", q),
    unplaced: () => fetchAllPages<UnplacedItem>(c, "/admin/allocation/unplaced"),
    syntheticLoad: (body: { applicants: number; centres: number; seed: number; dryRun?: boolean }) => c.post<unknown>("/control/synthetic-load", body),
  };
}

function admitcard(c: HttpClient) {
  return {
    startRun: () => c.post<{ runId: string }>("/admin/admit-cards/runs"),
    run: (runId: string) => c.get<{ total: number; done: number; pending: number; status: string }>(`/admin/admit-cards/runs/${encodeURIComponent(runId)}`),
    runs: () => c.get<unknown>("/admin/admit-cards/runs"),
    cards: () => fetchAllPages<CardItem>(c, "/admin/admit-cards/cards"),
    eventVersions: (versions: Record<string, number[]>) => c.put<unknown>("/control/event-versions", versions),
  };
}

function scanning(c: HttpClient) {
  return {
    batch: (batchId: string, o?: Opts) => c.get<unknown>(`/hub/batches/${encodeURIComponent(batchId)}`, o),
    attendance: (centreId: string, records: unknown[], o?: Opts) => c.post<unknown>(`/centres/${encodeURIComponent(centreId)}/attendance`, { records }, o),
    reviewQueue: (o?: Opts) => c.get<unknown>("/review/queue", o),
    reviewSheet: (sheetId: string, o?: Opts) => c.get<unknown>(`/review/sheets/${encodeURIComponent(sheetId)}`, o),
    resolve: (sheetId: string, body: { answers: string } | { void: true; reason: string }, o?: Opts) =>
      c.post<unknown>(`/review/sheets/${encodeURIComponent(sheetId)}/resolve`, body, o),
    batches: () => c.get<unknown>("/admin/batches"),
    intake: (shiftId: ShiftId) => c.get<unknown>(`/admin/intake/${shiftId}`),
    closeIntake: (shiftId: ShiftId) => c.request<unknown>("POST", `/admin/intake/${shiftId}/close`),
    sheets: (shiftId?: ShiftId) => fetchAllPages<SheetItem>(c, "/admin/sheets", { shiftId }),
    manifest: (batchId: string) => c.get<{ items: ManifestItem[] }>("/admin/manifest", { query: { batchId } }),
  };
}

function scoring(c: HttpClient) {
  return {
    putProvisionalKey: (shiftId: ShiftId, body: { items: { questionNo: number; accepted: string[] }[]; marking?: { correct: string; wrong: string; blank: string } }) =>
      c.put<unknown>(`/admin/keys/${shiftId}/provisional`, body),
    reviseKey: (shiftId: ShiftId, body: { reason: string; final: boolean; changes: { questionNo: number; accepted?: string[]; dropped?: boolean }[] }) =>
      c.post<unknown>(`/admin/keys/${shiftId}/revisions`, body),
    keys: (shiftId: ShiftId) => c.get<unknown>(`/keys/${shiftId}`),
    fileObjection: (body: { questionNo: number; claim: string }, o: Opts) => c.post<{ objectionId: string }>("/objections", body, o),
    myObjections: (o: Opts) => c.get<unknown>("/me/objections", o),
    objectionWindow: (closesAt: string) => c.put<unknown>("/admin/objection-window", { closesAt }),
    pipeline: () => c.get<unknown>("/admin/pipeline"),
    retryPipeline: (id: string) => c.post<unknown>(`/admin/pipeline/${encodeURIComponent(id)}/retry`),
    newNormalisation: (body: { reason: string; overrides?: Record<string, { mean: string; sd: string }> }) => c.post<unknown>("/admin/normalisation/versions", body),
    normalisation: (version: number) => c.get<NormalisationVersion>(`/admin/normalisation/versions/${version}`),
    buildRevision: (body: { kind: string; reason: string }) => c.post<unknown>("/admin/revisions", body),
    revisions: () => c.get<unknown>("/admin/revisions"),
    revision: (no: number) => c.get<unknown>(`/admin/revisions/${no}`),
    approve: (no: number, publishAt: string) => c.request<unknown>("POST", `/admin/revisions/${no}/approve`, { body: { publishAt } }),
    putPosts: (posts: { postCode: string; departmentId: string; vacancies: number }[]) => c.put<unknown>("/admin/posts", { posts }),
    rebuildMerit: (revisionNo: number) => c.post<{ match: boolean; storedHash: string; rebuiltHash: string }>("/admin/merit/rebuild", { revisionNo }),
    deleteMerit: (revisionNo: number) => c.post<unknown>("/control/delete-merit", { revisionNo }),
    candidateMarks: (candidateId: string, o?: Opts) => c.get<unknown>(`/admin/candidates/${encodeURIComponent(candidateId)}/marks`, o),
    scores: (q: { shiftId?: ShiftId; keyVersion?: number } = {}) => fetchAllPages<ScoreItem>(c, "/admin/scores", q),
  };
}

function lookup(c: HttpClient) {
  return {
    lookupResult: (candidateId: string, dob: string) => c.request<unknown>("POST", "/public/results/lookup", { token: null, body: { candidateId, dob } }),
    verify: (token: string) => c.request<VerifyResponse>("GET", `/public/verify/${encodeURIComponent(token)}`, { token: null }),
    myStatus: (o: Opts) => c.get<unknown>("/me/status", o),
    myResults: (o: Opts) => c.get<unknown>("/me/results", o),
    downloadCard: (o: Opts) => c.request<Buffer>("GET", "/me/admit-card/download", o),
    helpdesk: (candidateId: string, o?: Opts) => c.get<unknown>(`/helpdesk/candidates/${encodeURIComponent(candidateId)}`, o),
    selections: (revision: number, o: Opts) => c.get<unknown>("/departments/me/selections", { ...o, query: { revision } }),
    changes: (sinceSeq: number, o: Opts) => c.get<unknown>("/departments/me/changes", { ...o, query: { sinceSeq } }),
    overview: () => c.get<unknown>("/admin/overview"),
    alerts: () => c.get<unknown>("/admin/alerts"),
    rebuild: () => c.post<unknown>("/admin/rebuild"),
    syntheticRevision: (body: { count: number; seed: number; publishAt: string }) => c.post<unknown>("/control/synthetic-revision", body),
  };
}

function notifications(c: HttpClient) {
  return {
    myNotifications: (o: Opts) => c.get<unknown>("/me/notifications", o),
    summary: () => c.get<unknown>("/admin/notifications/summary"),
    unreached: () => c.get<unknown>("/admin/unreached"),
    putDepartments: (departments: { departmentId: string; webhookUrl: string; secret: string }[]) => c.put<unknown>("/admin/departments", { departments }),
    webhooks: () => c.get<unknown>("/admin/webhooks"),
    myWebhookDeliveries: (o: Opts) => c.get<unknown>("/departments/me/webhook-deliveries", o),
  };
}

const BUILDERS = { registration, payments, allocation, admitcard, scanning, scoring, lookup, notifications };

type Built<K extends ServiceName> = ReturnType<(typeof BUILDERS)[K]> & ReturnType<typeof opsRoutes> & { http: HttpClient };
export type ServiceClients = { [K in ServiceName]: Built<K> };

export function createServiceClients(urls: Record<ServiceName, string>, token: string, timeoutMs: number): ServiceClients {
  const out = {} as Record<ServiceName, unknown>;
  for (const name of Object.keys(BUILDERS) as ServiceName[]) {
    const http = createHttpClient(name, urls[name], { token, timeoutMs });
    out[name] = { ...BUILDERS[name](http), ...opsRoutes(http), http };
  }
  return out as ServiceClients;
}
