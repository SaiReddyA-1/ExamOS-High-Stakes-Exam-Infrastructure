# Events, queues and jobs

The shapes, producers, consumers and queues below are read from the contracts in `packages/contracts`: the event schemas and examples in `src/events/` (`EVENT_CATALOGUE` in `src/events/catalogue.ts`), the bindings in `src/topology.ts` (`EVENT_SUBSCRIPTIONS`, `CRITICAL_LANES`, `JOB_CONSUMERS`), queue names and priorities in `src/queues.ts`, jobs in `src/jobs.ts` and the snapshot in `src/snapshot.ts`. If this file and the zod schemas ever disagree, the schemas win and this file is wrong. The HTTP interface of each service is in its `services/<name>/openapi.yaml`.

Notifications: its bindings and queues are declared in the contracts and asserted by every process, but in this tree the notifications service is a stub that consumes nothing. The service (SMS and WhatsApp sending, receipts, timeouts and fallback) is built on a separate branch and not merged yet; department webhooks are not built. Rows below that depend on it say so.

Contents

1. Conventions
2. Envelope
3. Event catalogue
4. Event shapes
5. Versioning rules
6. Exchanges, queues, retry and dead letters
7. Jobs
8. Snapshot file
9. How a department verifies a notification
10. Retention

## 1. Conventions

- Event type: `<noun>.<past tense verb>`, for example `seat.assigned`. Routing key: `<type>.v<version>`, for example `seat.assigned.v1`. Queue: `<service>.<purpose>`.
- JSON in camelCase. Candidate ids are `C` plus 7 digits; every other id is a UUID v4. Money is integer paise. Instants are ISO 8601 with an offset.
- An event is a fact in the past, published by exactly one producer from the same database transaction that changed its state (transactional outbox). Nothing is published directly to the broker by a service.
- Delivery is at least once. Every consumer is idempotent and does not rely on order.

## 2. Envelope

Every event and every job travels in the same envelope.

```ts
export interface Envelope<T = unknown> {
  id: string;          // UUID of the fact; the inbox dedupe key; the same id for every version of one fact
  type: string;        // "seat.assigned"; jobs use "job.<queue>"
  version: number;     // 1, 2, ...
  occurredAt: string;  // ISO 8601, from the injectable business clock
  producer: string;    // "allocation"
  traceId: string;     // carried from the request or job that caused it
  subject: string;     // aggregate id, usually candidateId
  payload: T;
}
```

Message headers added by the platform: `x-trace-id` (set by the relay), `x-attempts` (attempts used so far: failed handler runs plus counted crash redeliveries), `x-infra-retries` (infrastructure retries, which use no attempt), `x-suspect` (on the copy of a message whose handler was running when its process died; that copy runs alone), and on a dead letter `x-error`, `x-attempts`, `x-original-queue`. The relay sets the AMQP timestamp so message age can be measured.

## 3. Event catalogue

One row per event, in the order of `EVENT_CATALOGUE`. All events are version 1 unless noted. Consumers are the services whose row in `EVENT_SUBSCRIPTIONS` binds the event; each consumes it on its `<service>.events` queue, except the four types lookup takes on `lookup.critical` (marked "critical lane"). Scanning consumes no events. Notifications is listed where it is bound, but its consumer is not in this tree yet (see the note at the top).

| Event | Producer | Consumers | Payload (summary) |
|---|---|---|---|
| `application.submitted` | registration | payments | candidateId, feeCategory 'general' or 'waived', appliedAt |
| `application.confirmed` | registration | allocation, admitcard, scoring, lookup, notifications | candidateId, name, dob, phone, whatsappOptIn, districtPrefs, needs, appliedAt, photo, postPrefs |
| `photo.updated` | registration | admitcard, lookup | candidateId, photo {version, objectKey, sha256} |
| `fee.paid` | payments | registration, lookup | candidateId, orderId, attemptId (null for a waiver), amountPaise, method 'gateway' or 'waiver', gatewayTxnId (null for a waiver) |
| `objection.fee.paid` | payments | scoring | objectionId, candidateId, orderId, amountPaise |
| `refund.completed` | payments | scoring, lookup | refundId, objectionId (null for the automatic refund of a surplus charge), candidateId, amountPaise, gatewayRefundId |
| `allocation.completed` | allocation | lookup | runId, kind 'full' or 'amendment', inputHash, resultHash, assigned, unplaced |
| `seat.assigned` | allocation | admitcard, lookup | candidateId, assignmentVersion, centre {id, name, address, district}, shift {id, date, reportingTime}, seatNo, seatType, reason, runId, previous |
| `centre.cancelled` | allocation | lookup (critical lane) | centreId, reason, affected |
| `admitcard.run.started` | admitcard | lookup | runId, total |
| `admitcard.issued` v1 | admitcard | lookup, notifications | cardId, candidateId, cardVersion, assignmentVersion, photoVersion, objectKey, qrToken, reason, centreId, centreName, shiftId, seatNo, maskedName, issuedAt |
| `admitcard.issued` v2 (scenario 17) | admitcard | lookup (binds v1 and v2 and upcasts v1); notifications stays on v1 | card {id, version, objectKey, qrToken, issuedAt}, candidate {id, maskedName}, seat {centreId, centreName, shiftId, seatNo, assignmentVersion}, photoVersion, cause |
| `admitcard.invalidated` | admitcard | lookup (critical lane) | cardId, candidateId, cardVersion, status 'superseded' or 'withdrawn', reason, at |
| `sheet.received` | scanning | lookup | sheetId, candidateId (null until known), shiftId, batchId, hubId, objectKey, sha256 |
| `sheet.read` | scanning | scoring, lookup | sheetId, candidateId, shiftId, answers (150 chars A to D or '-'), source 'machine' or 'manual', objectKey, sha256, readVersion |
| `sheet.review.required` | scanning | scoring, lookup | sheetId, candidateId (nullable), shiftId, reason 'unreadable' or 'conflict' |
| `sheet.review.resolved` | scanning | scoring, lookup | sheetId, outcome 'keyed' or 'void', reason (nullable) |
| `sheet.quarantined` | scanning | scoring, lookup | sheetRef, batchId, hubId, reason 'corrupt' |
| `sheet.flagged` | scanning | scoring, lookup | sheetId, candidateId, reason 'marked_absent' or 'conflict' |
| `intake.closed` | scanning | scoring | shiftId, scoreableSheets, sheetSetHash |
| `key.published` | scoring | lookup | shiftId, keyVersion, kind 'provisional' or 'final', reason, changes [{questionNo, before, after}] |
| `objection.created` | scoring | payments | objectionId, candidateId, amountPaise |
| `objection.resolved` | scoring | payments, lookup | objectionId, candidateId, outcome 'upheld' or 'rejected', keyVersion |
| `rescore.completed` | scoring | scoring | runId, shiftId, keyVersion, sheets |
| `result.revision.approved` | scoring | lookup (critical lane), notifications | revisionNo, kind, reason, publishAt, snapshot {objectKey, sha256, count}, keyVersions, normalisationVersion, supersedes, changedCount |
| `selection.changed` | scoring | lookup (critical lane), notifications | departmentId, seq, revisionNo, reason, publishAt, added, removed |
| `notification.delivered` | notifications | lookup | notificationId, candidateId, kind, channel 'sms' or 'whatsapp' |
| `ops.alert` | any service (the consume wrapper raises one for every dead letter) | lookup | code, severity 'info', 'warning' or 'critical', message, context |

Five events have a schema, an example and bindings but no producer in this tree yet: `centre.cancelled` (allocation amendments are not built), `objection.created`, `objection.resolved` and `selection.changed` (objections and selection are not built in scoring), and `notification.delivered` (notifications is not merged). The lookup and payments handlers for them are already written. `seat.assigned` is written to the outbox by one `INSERT ... SELECT` per allocation run rather than by `emit` (`services/allocation/src/usecases/run-full.ts`).

Scoring is bound to `objection.fee.paid`, `refund.completed`, `sheet.review.required`, `sheet.review.resolved`, `sheet.quarantined` and `sheet.flagged`, and acknowledges them without acting on them until objections and review holds are built in scoring (`services/scoring/src/consumers/index.ts`).

## 4. Event shapes

TypeScript, as in `@ph/contracts`. The envelope `payload` is the interface of the same name.

```ts
export interface Envelope<T = unknown> {
  id: string; type: string; version: number; occurredAt: string;
  producer: string; traceId: string; subject: string; payload: T;
}

type CandidateId = string;            // "C0000123"
type ShiftId = "S1" | "S2" | "S3";
type Iso = string;                    // ISO 8601 with offset
interface PhotoRef { version: number; objectKey: string; sha256: string }

// registration
interface ApplicationSubmitted { candidateId: CandidateId; feeCategory: "general" | "waived"; appliedAt: Iso }
interface ApplicationConfirmed {
  candidateId: CandidateId; name: string; dob: string /* YYYY-MM-DD */; phone: string; whatsappOptIn: boolean;
  districtPrefs: [string, string, string]; needs: { groundFloor: boolean; scribe: boolean };
  appliedAt: Iso; photo: PhotoRef; postPrefs: string[];
}
interface PhotoUpdated { candidateId: CandidateId; photo: PhotoRef }

// payments
interface FeePaid { candidateId: CandidateId; orderId: string; attemptId: string | null; amountPaise: number; method: "gateway" | "waiver"; gatewayTxnId: string | null }
interface ObjectionFeePaid { objectionId: string; candidateId: CandidateId; orderId: string; amountPaise: number }
interface RefundCompleted { refundId: string; objectionId: string | null /* null for the automatic refund of a surplus charge */; candidateId: CandidateId; amountPaise: number; gatewayRefundId: string }

// allocation
interface AllocationCompleted { runId: string; kind: "full" | "amendment"; inputHash: string; resultHash: string; assigned: number; unplaced: number }
interface SeatAssigned {
  candidateId: CandidateId; assignmentVersion: number;
  centre: { id: string; name: string; address: string; district: string };
  shift: { id: ShiftId; date: string; reportingTime: string };
  seatNo: number; seatType: "general" | "ground" | "scribe";
  reason: "initial" | "centre_cancelled"; runId: string;
  previous: { centreId: string; shiftId: ShiftId; seatNo: number } | null;
}
interface CentreCancelled { centreId: string; reason: string; affected: number }

// admitcard
interface AdmitcardRunStarted { runId: string; total: number }
interface AdmitcardIssuedV1 {
  cardId: string; candidateId: CandidateId; cardVersion: number; assignmentVersion: number; photoVersion: number;
  objectKey: string; qrToken: string; reason: "bulk" | "photo_updated" | "reallocated";
  centreId: string; centreName: string; shiftId: ShiftId; seatNo: number; maskedName: string; issuedAt: Iso;
}
interface AdmitcardIssuedV2 {      // scenario 17 only
  card: { id: string; version: number; objectKey: string; qrToken: string; issuedAt: Iso };
  candidate: { id: CandidateId; maskedName: string };
  seat: { centreId: string; centreName: string; shiftId: ShiftId; seatNo: number; assignmentVersion: number };
  photoVersion: number; cause: "bulk" | "photo_updated" | "reallocated";
}
interface AdmitcardInvalidated { cardId: string; candidateId: CandidateId; cardVersion: number; status: "superseded" | "withdrawn"; reason: string; at: Iso }

// scanning
interface SheetReceived { sheetId: string; candidateId: CandidateId | null; shiftId: ShiftId; batchId: string; hubId: string; objectKey: string; sha256: string }
interface SheetRead { sheetId: string; candidateId: CandidateId; shiftId: ShiftId; answers: string /* 150 chars, A B C D or - */; source: "machine" | "manual"; objectKey: string; sha256: string; readVersion: number }
interface SheetReviewRequired { sheetId: string; candidateId: CandidateId | null; shiftId: ShiftId; reason: "unreadable" | "conflict" }
interface SheetReviewResolved { sheetId: string; outcome: "keyed" | "void"; reason: string | null }
interface SheetQuarantined { sheetRef: string; batchId: string; hubId: string; reason: "corrupt" }
interface SheetFlagged { sheetId: string; candidateId: CandidateId; reason: "marked_absent" | "conflict" }
// sheetSetHash = sha256 of the sorted scoreable sheet ids joined by newlines
interface IntakeClosed { shiftId: ShiftId; scoreableSheets: number; sheetSetHash: string }

// scoring
interface KeyChange { questionNo: number; before: { accepted: string[]; dropped: boolean }; after: { accepted: string[]; dropped: boolean } }
interface KeyPublished { shiftId: ShiftId; keyVersion: number; kind: "provisional" | "final"; reason: string; changes: KeyChange[] }
interface ObjectionCreated { objectionId: string; candidateId: CandidateId; amountPaise: number }
interface ObjectionResolved { objectionId: string; candidateId: CandidateId; outcome: "upheld" | "rejected"; keyVersion: number }
interface RescoreCompleted { runId: string; shiftId: ShiftId; keyVersion: number; sheets: number }
interface ResultRevisionApproved {
  revisionNo: number; kind: "provisional" | "final" | "correction"; reason: string; publishAt: Iso;
  snapshot: { objectKey: string; sha256: string; count: number };
  keyVersions: Record<ShiftId, number>; normalisationVersion: number | null; supersedes: number | null; changedCount: number;
}
interface SelectionChanged {
  departmentId: string; seq: number; revisionNo: number; reason: string; publishAt: Iso;
  added: { candidateId: CandidateId; postCode: string; rank: number }[];
  removed: { candidateId: CandidateId; postCode: string }[];
}

// notifications, ops
interface NotificationDelivered { notificationId: string; candidateId: CandidateId; kind: string; channel: "sms" | "whatsapp" }
interface OpsAlert { code: string; severity: "info" | "warning" | "critical"; message: string; context: Record<string, unknown> }
```

## 5. Versioning rules

1. Additive change (a new optional field): same version. Consumers are tolerant readers: unknown fields are ignored and schemas are not strict.
2. Breaking change: a new version number. The routing key carries the version, so a consumer only receives versions it bound to.
3. A new value in an enum is a breaking change, because an old consumer would not know what to do with it. Treat it as a new version.
4. During a migration the producer publishes both versions of the same fact, with the same envelope `id`, from the same transaction. Old consumers bind `.v1`. New consumers bind both versions and dedupe by `id` through the inbox.
5. A consumer bound to two versions must process either version fully: the inbox keeps whichever copy arrives first, so the other copy must never be needed to complete the work. New consumers convert v1 to the current shape with an upcaster in `@ph/contracts`.
6. When no consumer binds `.v1` any more, the producer stops emitting it. Events already stored are never rewritten.
7. A delivery of a type and version the handler did not subscribe to is dead-lettered with an alert, never silently dropped.

Scenario 17 is designed to demonstrate this with `admitcard.issued`: v1 is flat, v2 is nested; lookup binds both and upcasts, notifications stays on v1. What exists today: both schemas, the v1 to v2 upcaster (`packages/contracts/src/events/admitcard.ts`), lookup bound to both versions and tested on a v2 delivery, and notifications bound to v1 only. Admitcard emits v1 only. The switch `PUT /control/event-versions { "admitcard.issued": [1] | [1, 2] | [2] }` is defined in the contracts (`packages/contracts/src/api/admitcard.ts`) but admitcard does not serve it yet, and scenario 17 is not written.

Grounded in: Young, "Versioning in an Event Sourced System" (Ch 2 "Why Version?", Ch 4 "Basic Type Based Versioning", Ch 5 "Weak Schema"); Kleppmann, DDIA 1st ed. Ch 4 "Encoding and Evolution" (2nd ed. Ch 5). Full citations are in section 13 of `docs/solution.md`.

## 6. Exchanges, queues, retry and dead letters

Every process asserts the whole topology (`declaredTopology()` in `packages/contracts/src/topology.ts`) on every connect, before it publishes or consumes, so an event can never reach `ph.events` while a consumer's queue is missing. All exchanges and queues are durable.

- Exchange `ph.events`: topic. One queue per consuming service, `<service>.events`, bound to the routing keys in that service's `EVENT_SUBSCRIPTIONS` row: registration, payments, allocation, admitcard, scoring, lookup and notifications (seven; scanning consumes no events). Lookup has a second queue, `lookup.critical`, which takes `result.revision.approved`, `admitcard.invalidated`, `centre.cancelled` and `selection.changed` instead of `lookup.events`, so they never wait behind a bulk backlog. A service that is down finds its events waiting.
- Exchange `ph.jobs`: direct. Routing key is the queue name. Job queues: `allocation.jobs`, `admitcard.generate`, `scanning.ingest`, `scoring.jobs`, `notify.sms`, `notify.whatsapp`, `notify.webhook`.
- Wait exchanges `ph.wait.5s`, `ph.wait.30s`, `ph.wait.120s` (fanout), each bound to one wait queue of the same name with a message TTL whose dead-letter exchange is the default exchange. A failed message is republished to a wait exchange with its original queue name as routing key; when the TTL ends it returns to that one queue only. A fourth tier, `ph.wait.1s`, is used only by tests (`RETRY_TEST_TIER=1`).
- Retry tiers: after attempt 1 wait 5 s, after attempt 2 wait 30 s, after attempts 3 and 4 wait 120 s; attempt 5 failing sends the message to the dead-letter queue (`DEFAULT_MAX_ATTEMPTS = 5`). One function, `waitTierFor(attempt)`, chooses the tier.
- Dead letters: `<queue>.dlq` for every queue above, no consumer. Written after the last attempt, on a `PermanentError`, or at once on attempt 1 for a message that fails its envelope or payload schema, with headers `x-error`, `x-attempts` and `x-original-queue`. Each dead letter also produces an `ops.alert` event (code `DEAD_LETTER`). `GET /ops/queues` shows depths; `POST /ops/dlq/:queue/requeue` moves messages back.
- `RetryableError` for anything that may succeed later (a missing prerequisite, a vendor 5xx); `PermanentError` for input that can never succeed. Infrastructure errors (PostgreSQL, Redis, object storage or the network unavailable, found anywhere in the error's cause chain; `packages/platform/src/bus/infra-errors.ts`) use no attempt: the wrapper waits a jittered 1 to 5 s, republishes with the attempt count unchanged and acknowledges, with no limit on how often. A long database outage therefore never fills the dead-letter queue.
- A delivery of a type and version the service did not bind is dead-lettered with an alert.
- Publisher confirms on every publish; the outbox row is marked published only after the confirm.
- Crashes are counted too. Before a handler runs, the wrapper sets an in-flight mark in Redis; a redelivered message whose mark is set had a handler running when its process died, so a copy with `x-attempts + 1` and `x-suspect: 1` goes back on the queue and runs alone in its process. At the 5th count it is dead-lettered. If Redis cannot be read the redelivery counts, so a poison message still reaches the dead-letter queue (`packages/platform/src/bus/inflight.ts`, `isolation.ts`).

### 6.1 Queues

Prefetch values are the compose settings. The retry column is the platform rule above unless it says otherwise.

| Queue | Producer | Consumer | Prefetch | Priority | Retry | Dead letter |
|---|---|---|---|---|---|---|
| `<service>.events` (7) | outbox relays via `ph.events` | the service's api process (lookup: the `lookup-projector` container) | 4 (`EVENTS_PREFETCH`); 20 in `lookup-projector` | none | platform rule | `<service>.events.dlq` + alert |
| `lookup.critical` | outbox relays via `ph.events` | `lookup-projector` | 20 | none | platform rule | `lookup.critical.dlq` + alert |
| `allocation.jobs` | allocation api | allocation-worker | 1 | none | 3 run attempts; the queue allows one more delivery so the last one reaches the handler, which fails the run and raises an alert | `.dlq` + alert |
| `admitcard.generate` | admitcard api | admitcard-worker | 4 | max 10: 1 bulk, 9 reissue (reissue not built yet) | platform rule | `.dlq` + alert; the job row stays pending and visible |
| `scanning.ingest` | scanning api | ingest-worker | 8 | none | platform rule; a corrupt or unreadable file is a result, not a retry | `.dlq` + alert |
| `scoring.jobs` | scoring api and worker | scoring-worker | 2 | max 10: 5 pipeline steps, 1 rescore chunks | platform rule | `.dlq` + step failed + alert |
| `notify.sms` | notifications | notify-sms-worker (on the unmerged notifications branch) | | max 10: 5 selected candidates and reissue notices, 1 bulk | | `.dlq` |
| `notify.whatsapp` | notifications | notify-whatsapp-worker (on the unmerged notifications branch) | | max 10: as `notify.sms` | | `.dlq` |
| `notify.webhook` | notifications | none (department webhooks are not built) | | none | | `.dlq` |

Sweepers: the database is the source of truth and the queue is only delivery. Admitcard re-sends a card job only when the queue, the outbox and the job's progress agree it was lost (`services/admitcard/src/sweeper.ts`), and scoring re-enqueues a rescore chunk or step that has been pending too long; both use real time (`clock.realNow()`, default 120 s), never business time, so a test that advances the clock does not re-enqueue in-flight work. Allocation fails a run stuck in `running` past `ALLOCATION_STALE_RUN_SECONDS` (default 1,800 s).

## 7. Jobs

Job payloads (queue name, payload): `allocation.jobs` `{ kind: "full" | "amendment"; runId: string }`; `admitcard.generate` `{ candidateId; cardVersion: number }`; `scanning.ingest` `{ sheetId: string }`; `scoring.jobs` `{ kind: "rescore_chunk"; runId; chunkNo: number } | { kind: "normalise"; pipelineRunId } | { kind: "build_revision"; pipelineRunId; kindOfRevision; reason }`; `notify.sms` and `notify.whatsapp` `{ deliveryId: string }`; `notify.webhook` `{ deliveryId: string }`. Jobs travel in the same envelope with `type` = `job.<queue>`.

## 8. Snapshot file

Snapshot file (object storage, bucket `snapshots`, key `revisions/<revisionNo>.ndjson`): one JSON object per line, sorted by candidateId:

```ts
interface SnapshotEntry {
  candidateId: CandidateId; shiftId: ShiftId; sheetId: string; imageSha256: string;
  keyVersion: number; normalisationVersion: number | null;
  raw: string; normalised: string | null;      // decimal strings, 2 places
  correct: number; wrong: number; blank: number; dropped: number;
  rank: number | null; selectedPost: string | null; departmentId: string | null;
  changed: boolean;                            // differs from the revision it was diffed against (the last approved one)
  explanation: null | {
    previousRevision: number; rawBefore: string | null /* null for a first published mark */; rawAfter: string; normalisedBefore: string | null; normalisedAfter: string | null;
    questions: { questionNo: number; yourAnswer: string; before: string; after: string; delta: string }[];
    normalisationNote: string | null;
  };
}
```

## 9. How a department verifies a notification

Status: the pull endpoints in step 5 are built in lookup (`services/lookup/src/routes/staff.ts`). The signed webhook sender, its retry schedule and the department simulator's checks are design only: department webhooks are not built yet, and `notify.webhook` has no consumer.

Each recruiting department is to receive a signed webhook for every selection list and every change. The request:

`POST <webhookUrl>` with body `{ deliveryId, departmentId, seq, type: "selection.changed", data: SelectionChanged }` and headers `X-PH-Delivery-Id`, `X-PH-Seq` and `X-PH-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + rawBody)>`.

To verify:

1. Read the raw request body bytes before parsing.
2. Read `t` and `v1` from `X-PH-Signature`. Reject if `t` differs from your clock by more than 5 minutes (replay protection).
3. Compute HMAC-SHA256 of the string `t`, a dot, and the raw body, using the department secret. Compare with `v1` using a constant-time comparison.
4. Dedupe by `deliveryId`: a repeat is acknowledged with a success status and not applied again.
5. Use `seq`, which is per department and increases by one, to detect a gap. If you see a gap, or your server was down, pull: `GET /departments/me/changes?sinceSeq=<last seq you applied>` returns everything after it, and `GET /departments/me/selections?revision=<n>` returns a full list.
6. A department sees only candidates selected for its own posts.

Delivery is durable: each delivery is a row with a next-attempt time, retried with growing delays (1, 2, 4 and so on, capped at 15 minutes) for 72 hours of business time, then parked with an alert. "At once" means the first attempt happens within seconds of `publishAt`; durability comes from the retry and from the pull endpoint.

Grounded in: OWASP API Security Top 10 2023, "API10:2023 Unsafe Consumption of APIs", and ASVS 5.0 V2 "Validation and Business Logic" (timestamped signed calls); Brooker, AWS Builders' Library, "Timeouts, retries, and backoff with jitter" (capped back-off); Hohpe and Woolf, EIP, "Message Sequence" (pattern name only was verified).

## 10. Retention

Outbox, inbox and event log rows are kept for the exam cycle and purged after the final revision plus the replay horizon. The outbox is the service's event history and the source for `POST /ops/outbox/replay`, so it is never deleted earlier. Dead letters are kept until a person requeues them (`POST /ops/dlq/:queue/requeue`); there is no discard endpoint. No retention job is built yet.
