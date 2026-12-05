import { z } from "zod";

export const RoleSchema = z.enum(["candidate", "controller", "reviewer", "helpdesk", "department"]);
export type Role = z.infer<typeof RoleSchema>;

/** JWT claims (HS256). */
export const AuthClaimsSchema = z.object({
  sub: z.string().min(1),
  role: RoleSchema,
  departmentId: z.string().min(1).optional(),
});
export type AuthClaims = z.infer<typeof AuthClaimsSchema>;

export const ErrorBodySchema = z.object({
  error: z.object({
    code: z.string().min(1),
    message: z.string(),
    traceId: z.string(),
    /** machine-readable reasons on a 409 */
    blockers: z.array(z.unknown()).optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** Query for cursor-paged export routes. `limit` is at most 5,000. */
export const PageQuerySchema = z.object({
  cursor: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(5000).default(1000),
});
export type PageQuery = z.infer<typeof PageQuerySchema>;

export function pageOf<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: z.string().nullable() });
}
export type Page<T> = { items: T[]; nextCursor: string | null };

/** 202 body of every route that starts background work. */
export const AcceptedSchema = z.object({ runId: z.string().min(1) });
export type Accepted = z.infer<typeof AcceptedSchema>;

export const HealthSchema = z.object({ status: z.literal("ok"), service: z.string() });

// ---- invariants (runner and self-checks) ----

export const InvariantIdSchema = z.enum(["INV1", "INV2", "INV3", "INV4", "INV5", "INV6", "INV7", "INV8", "INV9", "INV10"]);
export type InvariantId = z.infer<typeof InvariantIdSchema>;

export const EvidenceSourceSchema = z.enum([
  "simulator-ledger", "public-api", "runner-oracle", "object-store", "service-self-check",
]);
export type EvidenceSource = z.infer<typeof EvidenceSourceSchema>;

/** What a service says about its own database. `checked` is rows examined (0 means nothing to check). */
export const SelfCheckSchema = z.object({
  id: InvariantIdSchema,
  name: z.string(),
  ok: z.boolean(),
  checked: z.number().int().nonnegative(),
  violations: z.number().int().nonnegative(),
  sample: z.array(z.unknown()),
});
export type SelfCheck = z.infer<typeof SelfCheckSchema>;

export const InvariantResultSchema = z.object({
  id: InvariantIdSchema,
  name: z.string(),
  status: z.enum(["PASS", "FAIL", "NA"]),
  evidence: z.array(z.object({
    source: EvidenceSourceSchema,
    check: z.string(),
    checked: z.number().int().nonnegative(),
    violations: z.number().int().nonnegative(),
    sample: z.array(z.unknown()),
  })),
  naReason: z.string().optional(),
});
export type InvariantResult = z.infer<typeof InvariantResultSchema>;

// ---- ops and control routes every service has ----

export const ClockRequestSchema = z.union([
  z.object({ advanceMs: z.number().int() }),
  z.object({ setTo: z.iso.datetime({ offset: true }) }),
  z.object({ reset: z.literal(true) }),
]);
/** `now` is the business time after the change, ISO 8601 with offset; `offsetMs` is 0 after `{ reset: true }`. */
export const ClockResponseSchema = z.object({ offsetMs: z.number().int(), now: z.iso.datetime({ offset: true }) });
export type ClockResponse = z.infer<typeof ClockResponseSchema>;
/** POST /control/reset on a service: queues purged, tables truncated, hooks run, clock offset back to 0. */
export const ResetResponseSchema = z.object({ reset: z.literal(true), tables: z.number().int().nonnegative() });
export type ResetResponse = z.infer<typeof ResetResponseSchema>;

export const QueueDepthSchema = z.object({
  name: z.string(),
  exists: z.boolean(),
  ready: z.number().int().nonnegative(),
  unacked: z.number().int().nonnegative(),
  consumers: z.number().int().nonnegative(),
});
/**
 * Outbox rows of the service not yet confirmed by the broker, and the age of the oldest one in ms
 * (null when there are none). Read from the service's own database, so never stale.
 */
export const OutboxBacklogSchema = z.object({
  unpublished: z.number().int().nonnegative(),
  oldestAgeMs: z.number().int().nonnegative().nullable(),
});
export type OutboxBacklog = z.infer<typeof OutboxBacklogSchema>;
/**
 * GET /ops/queues: each consumed queue then its `.dlq`, depths from the management API (up to 5 s stale),
 * plus the outbox backlog. Every platform service sends `outbox`; it is optional here only so an older
 * service build still parses.
 */
export const QueuesResponseSchema = z.object({ queues: z.array(QueueDepthSchema), outbox: OutboxBacklogSchema.optional() });
export type QueuesResponse = z.infer<typeof QueuesResponseSchema>;
export const RequeueRequestSchema = z.object({ count: z.number().int().min(1).max(10000).optional() });
export const RequeueResponseSchema = z.object({ requeued: z.number().int().nonnegative() });
export const ReplayRequestSchema = z
  .object({
    type: z.string().min(1).optional(),
    fromSeq: z.number().int().nonnegative().optional(),
    toSeq: z.number().int().nonnegative().optional(),
  })
  .refine((v) => v.type !== undefined || v.fromSeq !== undefined || v.toSeq !== undefined, "give type, fromSeq or toSeq");
export const ReplayResponseSchema = z.object({ replayed: z.number().int().nonnegative() });
export const FaultPlanSchema = z
  .object({
    crashPoint: z.string().min(1).optional(),
    afterJobs: z.number().int().nonnegative().optional(),
  })
  .loose();
export type FaultPlan = z.infer<typeof FaultPlanSchema>;
export const TraceResponseSchema = z.object({
  service: z.string(),
  outbox: z.array(
    z.object({
      eventId: z.string(),
      kind: z.string(),
      type: z.string(),
      version: z.number().int(),
      subject: z.string(),
      occurredAt: z.string(),
      routingKey: z.string(),
      publishedAt: z.string().nullable(),
    }),
  ),
  inbox: z.array(z.object({ consumer: z.string(), eventId: z.string(), type: z.string(), receivedAt: z.string() })),
});
export type TraceResponse = z.infer<typeof TraceResponseSchema>;
