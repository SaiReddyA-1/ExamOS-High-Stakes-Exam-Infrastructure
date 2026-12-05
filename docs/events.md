# Events, queues and jobs

Skeleton. The shapes, producers, consumers and retry rules below come from the frozen contracts in `packages/contracts`; if this file and the zod schemas ever disagree, the schemas win and this file is wrong. Sections marked "to fill" are completed by the package that owns the event once it is merged. The HTTP interface is described in `docs/openapi.yaml` and in each service's `openapi.yaml`.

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

Message headers added by the platform: `x-attempts` (number of failed attempts so far), and on a dead letter `x-error`, `x-attempts`, `x-original-queue`. The relay sets the AMQP timestamp so message age can be measured.


## 3. Event catalogue

One row per event. All events are version 1 unless noted. Delivery notes per event (retry behaviour, ordering assumptions, example) are to fill by the producing package.

| Event | Producer | Consumers | Payload (summary) |
|---|---|---|---|
| `application.submitted` | registration | payments | candidateId, feeCategory, appliedAt |
| `application.confirmed` | registration | allocation, admitcard, scoring, notifications, lookup | candidateId, name, dob, phone, whatsappOptIn, districtPrefs, needs, appliedAt, photo, postPrefs |
| `photo.updated` | registration | admitcard, lookup | candidateId, photo {version, objectKey, sha256} |
| `fee.paid` | payments | registration, lookup | candidateId, orderId, amountPaise, method 'gateway' or 'waiver' |
| `objection.fee.paid` | payments | scoring | objectionId, candidateId, orderId |
| `refund.completed` | payments | scoring, lookup | refundId, objectionId, candidateId, amountPaise |
| `allocation.completed` | allocation | lookup | runId, kind, inputHash, resultHash, assigned, unplaced |
| `seat.assigned` | allocation | admitcard, lookup | candidateId, assignmentVersion, centre {id, name, address, district}, shift {id, date, reportingTime}, seatNo, seatType, reason, runId, previous |
| `centre.cancelled` | allocation | lookup | centreId, reason, affected |
| `admitcard.run.started` | admitcard | lookup | runId, total |
| `admitcard.issued` (v1, v2 in scenario 17) | admitcard | lookup, notifications | cardId, candidateId, cardVersion, assignmentVersion, photoVersion, objectKey, qrToken, reason, centreId, shiftId, seatNo, maskedName, issuedAt |
| `admitcard.invalidated` | admitcard | lookup | cardId, candidateId, cardVersion, status 'superseded' or 'withdrawn', reason, at |
| `sheet.received` | scanning | lookup | sheetId, candidateId, shiftId, batchId, hubId, objectKey, sha256 |
| `sheet.read` | scanning | scoring, lookup | sheetId, candidateId, shiftId, answers (150 chars A to D or '-'), source, objectKey, sha256, readVersion |
| `sheet.review.required` | scanning | scoring, lookup | sheetId, candidateId, shiftId, reason |
| `sheet.review.resolved` | scanning | scoring, lookup | sheetId, outcome 'keyed' or 'void', reason |
| `sheet.quarantined` | scanning | scoring, lookup | sheetRef, batchId, hubId, reason |
| `sheet.flagged` | scanning | scoring, lookup | sheetId, candidateId, reason 'marked_absent' or 'conflict' |
| `intake.closed` | scanning | scoring | shiftId, sheetCount, sheetIdsHash |
| `key.published` | scoring | lookup | shiftId, keyVersion, kind, reason, changes [{questionNo, before, after}] |
| `objection.created` | scoring | payments | objectionId, candidateId, amountPaise 10000 |
| `objection.resolved` | scoring | payments, lookup | objectionId, candidateId, outcome 'upheld' or 'rejected', keyVersion |
| `rescore.completed` | scoring | scoring | runId, shiftId, keyVersion, sheets |
| `result.revision.approved` | scoring | lookup, notifications | revisionNo, kind, reason, publishAt, snapshot {objectKey, sha256, count}, keyVersions, normalisationVersion, supersedes, changedCount |
| `selection.changed` | scoring | notifications, lookup | departmentId, seq, revisionNo, reason, publishAt, added, removed |
| `notification.delivered` | notifications | lookup | notificationId, candidateId, kind, channel |
| `ops.alert` | any | lookup | code, severity, message, context |


## 4. Event shapes

TypeScript, as in `@ph/contracts`. The envelope `payload` is the interface of the same name.

Note on `intake.closed`: the shape below is the one decided on 6 Dec after the architecture review (`sheetCount`, `sheetIdsHash` = sha256 of the sorted sheet ids joined by newlines). The first contract draft called the fields `scoreableSheets` and `sheetSetHash`; the contracts package is brought in line when that change is merged, and until then the zod schema is the truth.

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
interface IntakeClosed { shiftId: ShiftId; sheetCount: number; sheetIdsHash: string }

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

Scenario 17 demonstrates this with `admitcard.issued`: v1 is flat, v2 is nested; lookup binds both and upcasts, notifications stay on v1. The control switch is `PUT /control/event-versions { "admitcard.issued": [1] | [1, 2] | [2] }` on the admitcard service.

Grounded in: Young, "Versioning in an Event Sourced System" (Ch 2 "Why Version?", Ch 4 "Basic Type Based Versioning", Ch 5 "Weak Schema"); Kleppmann, DDIA 1st ed. Ch 4 "Encoding and Evolution" (2nd ed. Ch 5). Full citations are in section 13 of `docs/solution.md`.

## 6. Exchanges, queues, retry and dead letters

- Exchange `ph.events`: topic, durable. One durable queue per consuming service, `<service>.events`, bound to the routing keys it handles. A service that is down finds its events waiting.
- Exchange `ph.jobs`: direct, durable. Routing key is the queue name.
- Wait exchanges `ph.wait.5s`, `ph.wait.30s`, `ph.wait.120s` (fanout), each bound to one wait queue with a message TTL whose dead-letter exchange is the default exchange. A failed message is republished to a wait exchange with its original queue name as routing key; when the TTL ends it returns to that one queue only.
- Retry tiers: 5 s, 30 s, 120 s, 120 s, then the dead-letter queue after 5 attempts. One function, `waitTierFor(attempt)`, chooses the tier.
- Dead letters: `<queue>.dlq`, durable, no consumer. Written after 5 attempts or on a permanent error, with headers `x-error`, `x-attempts` and `x-original-queue`. Each dead letter also produces an `ops.alert` event. `GET /ops/queues` shows depths; `POST /ops/dlq/:queue/requeue` moves messages back.
- `RetryableError` for anything that may succeed later (a missing prerequisite, a vendor 5xx); `PermanentError` for input that can never succeed. Infrastructure errors (database or broker connection loss) pause and retry without using an attempt (platform hardening, package P0-H).
- Publisher confirms on every publish; the outbox row is marked published only after the confirm.
- The attempt counter is a message header. A message that kills the process before the wrapper can republish it is redelivered without the counter moving. This is a known limit (see `docs/solution.md`, section 10).

### 6.1 Queues


| Queue | Producer | Consumer | Prefetch | Priority | Retry | Dead letter |
|---|---|---|---|---|---|---|
| `<service>.events` (8) | outbox relays via `ph.events` | the service (api, or lookup-projector) | 20 | none | 5 attempts: 5 s, 30 s, 120 s, 120 s | `<service>.events.dlq` + alert |
| `allocation.jobs` | allocation api | allocation-worker | 1 | none | 3 attempts | `.dlq` + run marked failed |
| `admitcard.generate` | admitcard api | admitcard-worker | 4 | 1 bulk, 9 reissue | 5 attempts | `.dlq` + alert; job row stays pending and is visible |
| `scanning.ingest` | scanning api | ingest-worker | 8 | none | 5 attempts for infrastructure errors; a corrupt file is a result, not a retry | `.dlq` + alert |
| `scoring.jobs` | scoring api and worker | scoring-worker | 2 | 5 pipeline steps, 1 chunks | 5 attempts | `.dlq` + step failed + alert |
| `notify.sms` | notifications api | notify-sms-worker | 20 | 5 or 1 | 5 attempts; limiter waits do not count | `.dlq`; delivery marked failed, fallback planned |
| `notify.whatsapp` | notifications api | notify-whatsapp-worker | 20 | 5 or 1 | 5 attempts | `.dlq`; delivery failed, helpdesk list |
| `notify.webhook` | notifications scheduler | notify-webhook-worker | 5 | none | Not broker retry: a failed attempt reschedules the row (1, 2, 4 ... capped 15 minutes, for 72 hours, by the clock) | row parked + alert |

Sweepers: the database is the source of truth and the queue is only delivery. Admitcard, scoring and notifications re-enqueue work whose row is still pending after 2 minutes of real time (`clock.realNow()`, never business time, so a test that advances the clock does not re-enqueue in-flight work). Priorities: `admitcard.generate` has `x-max-priority: 10` (bulk 1, reissue 9, prefetch 4); `notify.sms` and `notify.whatsapp` use priority 5 for selected candidates and reissue notices and 1 for bulk.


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
  changed: boolean;                            // differs from the previous revision
  explanation: null | {
    previousRevision: number; rawBefore: string; rawAfter: string; normalisedBefore: string | null; normalisedAfter: string | null;
    questions: { questionNo: number; yourAnswer: string; before: string; after: string; delta: string }[];
    normalisationNote: string | null;
  };
}
```


## 9. How a department verifies a notification

Each recruiting department receives a signed webhook for every selection list and every change. The request:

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

Outbox, inbox and event log rows are kept for the exam cycle and purged after the final revision plus the replay horizon. The outbox is the service's event history and the source for `POST /ops/outbox/replay`, so it is never deleted earlier. Dead letters are kept until a person requeues or discards them.
