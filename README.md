# ExamOS

**High-stakes exam infrastructure, Engineered for proof, not promises.**

ExamOS is my build of the ParikshaHub take-home brief. **Walkthrough video (2:53): [watch on Google Drive](https://drive.google.com/file/d/10H1FHZUTmzd3GqT2vw3a7A1_Sr3wzw3b/view?usp=sharing)**

A government recruitment exam has no second chance: a candidate charged twice, an answer sheet lost between the exam hall and the scanner, or a mark that changes without explanation is a public failure. ExamOS runs the exam lifecycle (registration, fee payment, seat allocation, admit cards, answer sheet scanning, scoring and result revisions) as an event-driven system of independent services, and it proves its guarantees by attacking them: a scenario runner injects gateway timeouts, duplicate callbacks, killed workers and broken uploads, then checks every invariant against evidence the services cannot fake.

> Status: working end to end. Seven services (registration, payments, allocation, admit cards, scanning, scoring, lookup), the platform layer, two full simulators, the scenario runner and the web app (public, candidate, controller, reviewer and a live proof page) are built and integrated. Scenarios 1, 2, 4, 7 and 10 pass against the full Docker stack on seed 1. On seed 2, scenario 1 passes and scenario 2 fails; seed 42 has not been run, so the three-seed gate is not met. Notifications (SMS and WhatsApp with receipts and fallback) is merged and wired into the compose stack; department webhooks, the runner's outside check for INV9 and the three-seed gate are still open. Live deployment: not deployed (the organisers asked for none). Walkthrough video: [Google Drive](https://drive.google.com/file/d/10H1FHZUTmzd3GqT2vw3a7A1_Sr3wzw3b/view?usp=sharing). [Honest status](#honest-status) lists exactly what passes and what is still open.

Contents: [The problem](#the-problem) . [Guarantees](#what-it-guarantees) . [Architecture](#architecture) . [One candidate, step by step](#one-candidate-through-the-system) . [Design principles](#key-design-principles) . [Decisions](#key-decisions) . [Numbers](#numbers-measured) . [Testing](#how-it-is-tested) . [Status](#honest-status) . [Run it](#run-it) . [Repository map](#repository-map) . [Roadmap](#roadmap)

## Documentation

| Read | For |
|---|---|
| [Architecture diagrams](docs/ARCHITECTURE.md) | Services and stores, one candidate's event flow, messaging topology, outbox and inbox |
| [Design principles](docs/DESIGN.md) | 15 system design principles as applied, with the alternative rejected, the cost and the source |
| [Decision records](docs/DECISIONS.md) | Every major choice, why, and what was turned down |
| [Testing](docs/TESTING.md) | Test pyramid, scenario runner rules, invariants and their outside evidence, the run ledger |
| [Operations](docs/operations.md) | Measured load numbers, scaling arithmetic to 9 lakh, deployment design, runbook, rough monthly cost |
| [Event catalogue](docs/events.md) | Every event, producer, consumers and shape |
| [Solution document](docs/solution.md) | Problem, requirements, design and trade-offs in full |
| [Contributing](CONTRIBUTING.md) and [Security](SECURITY.md) | Commands and conventions; security model and known gaps |

All documents, with a reading order and a code map: [docs/README.md](docs/README.md).

## Screenshots

Real data from the running stack (`docker compose up -d --build`, then `docker compose run --rm seed`: 600 candidates, 6 centres, 3 shifts). Click any image to jump to its full-size view further down this page.

<table>
<tr>
<td width="25%" align="center"><a href="#public-result-lookup"><img src="docs/screenshots/public-home.png" alt="Public result lookup" width="100%"></a><br><sub>Public result lookup</sub></td>
<td width="25%" align="center"><a href="#candidate-status-timeline"><img src="docs/screenshots/cand-status.png" alt="Candidate status timeline" width="100%"></a><br><sub>Candidate status timeline</sub></td>
<td width="25%" align="center"><a href="#admit-card-with-qr"><img src="docs/screenshots/cand-admit.png" alt="Admit card with QR" width="100%"></a><br><sub>Admit card with QR</sub></td>
<td width="25%" align="center"><a href="#results-and-revision-history"><img src="docs/screenshots/cand-results.png" alt="Results and revision history" width="100%"></a><br><sub>Results and revision history</sub></td>
</tr>
<tr>
<td width="25%" align="center"><a href="#controller-pipeline-and-publication-gate"><img src="docs/screenshots/ctl-overview.png" alt="Controller pipeline and publication gate" width="100%"></a><br><sub>Controller pipeline and publication gate</sub></td>
<td width="25%" align="center"><a href="#seat-allocation-and-centre-occupancy"><img src="docs/screenshots/ctl-allocation.png" alt="Seat allocation and centre occupancy" width="100%"></a><br><sub>Seat allocation and centre occupancy</sub></td>
<td width="25%" align="center"><a href="#scoring-pipeline-with-retry"><img src="docs/screenshots/ctl-pipeline.png" alt="Scoring pipeline with retry" width="100%"></a><br><sub>Scoring pipeline with retry</sub></td>
<td width="25%" align="center"><a href="#live-proof-page"><img src="docs/screenshots/proof.png" alt="Live proof page" width="100%"></a><br><sub>Live proof page</sub></td>
</tr>
</table>

## The problem

The brief describes a fictional state recruitment board. About 900,000 people (9 lakh) apply for about 3,200 posts. The exam runs in three shifts over two days at 450 centres in 30 districts, on paper answer sheets that are scanned at 30 district hubs and scored afterwards.

Last year went badly: some applicants paid the fee twice, centres were overfilled, a revised answer key was applied to two shifts out of three, the results site was down for three hours, and SMS messages were duplicated or never arrived.

The parties pull in different directions. Finance needs one charge per applicant from a gateway that times out and repeats callbacks. The controller needs an allocation that never overfills, always seats candidates with a disability on the right kind of seat, and gives the same answer when run again. The chairman needs results that are never wrong, go live at one announced minute, and never change without an explanation. Hubs upload over bad networks, so batches break halfway and arrive twice.

The brief turns these failures into ten invariants that must hold "at every moment, under any concurrency, retry, restart or reordering". ExamOS is built around them, and around one rule for evidence: a service saying it is correct is not proof.

## What it guarantees

Each invariant is enforced first by the database where a rule can be a constraint, and second by code. The scenario runner then checks it against outside evidence: the simulators' own ledgers, export endpoints, the object store and an independent recomputation.

| Invariant | Plain words | How it is enforced | State today |
|---|---|---|---|
| INV1 | A candidate pays the exam fee once, even when the gateway times out, declines, or repeats a callback; an upheld objection is refunded once | Unique order per purpose and reference; attempt id as the gateway idempotency key; partial unique indexes allow one `pending` and one `succeeded` attempt per order; HMAC-verified callbacks; one confirm function shared by callback and reconciler; a surplus charge is refunded automatically | Fee path built and passing scenario 1 on the full stack. Refund path built in payments; objections in scoring (the producer of the refund trigger) are not built yet |
| INV2 | No centre and shift ever holds more candidates than seats | A seat is a row; an assignment has a foreign key to the seat and its type; a partial unique index allows one active assignment per seat | Built; scenario 2 PASS on seed 1 |
| INV3 | Every applicant has one active seat or an explicit unplaced row, and the same input gives the same allocation | Partial unique index on the active candidate; a pure allocation function (no clock, no randomness, code-unit sorting); input and result hashes stored per run; verify recomputes in one snapshot | Built; scenario 2 PASS on seed 1 |
| INV4 | Every answer sheet a hub sends reaches scoring once; nothing is lost or scored twice | Manifest per batch; unique sha256 per sheet; content-addressed storage; one scoreable sheet per candidate; unique score per sheet and key version; intake close refuses while any sheet is unaccounted for | Built; two open gaps listed under [Honest status](#honest-status) |
| INV5 | Every published mark traces to its sheet image, key version and normalisation version | Not-null provenance on every entry; normalisation in exact decimal arithmetic in PostgreSQL; marks checked against an independent BigInt oracle | Built; scenario 10 written |
| INV6 | A result is published only when every sheet is scored on the final key, and nobody sees it early | Approval runs a completeness gate and stores its evidence; `publishAt` must be at least 60 s ahead; lookup shows a revision only once its snapshot is loaded and the clock has passed `publishAt`, and its cache keys carry the revision number | Both gates built (scoring and lookup); lookup's own suite shows nothing early for 1,000 candidates; the runner's outside check is not written yet |
| INV7 | A published result never changes silently: every revision is numbered, carries a reason, and explains each changed mark | Revisions diffed against the last approved one; approval only in order and on the latest keys; snapshot hash taken at approval and checked later | Built in scoring and lookup (every revision with its reason and explanations) |
| INV8 | A replaced or withdrawn admit card is invalid everywhere, including its QR code | One valid card per candidate (partial unique index); supersede and the `admitcard.invalidated` event in one transaction; public QR check | Built; scenario 4 PASS on seed 1; lookup's QR status never turns an old card valid again; reissue on photo change and centre cancellation not built yet |
| INV9 | Every candidate is reached on at least one channel, never twice on one channel | Unique delivery per notification and channel, write-ahead send, receipt timeout then the other channel | Notifications service merged and wired into the stack; the runner's outside check against the simulator ledgers is not written yet |
| INV10 | Nobody sees another candidate's details, photo or answer sheet | Every candidate query filters by the token subject and answers 404 for anything else; explicit response fields; logs carry ids only | Built for every existing route; probe passes in scenario 1 |

## Architecture

Four diagrams show how the system is put together. Each one is drawn from the code and the compose file. Process-level detail, what Redis holds and the object-store layout are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### 1. System context and containers

Browsers reach one web container: nginx serves the React app and proxies `/api/<service>/` to the eight services. Services talk to each other only through RabbitMQ events and jobs, never through each other's databases.

```mermaid
flowchart LR
  subgraph People["People"]
    CAND["Candidate"]
    CTRL["Controller"]
    REV["Reviewer"]
    HELP["Helpdesk"]
    DEPT["Department user"]
  end

  subgraph WEBC["Web container (port 8080)"]
    APP["React app: public lookup and verify, candidate area, controller console, reviewer queue, live proof page"]
    NGX["nginx: reverse proxy and per-IP rate limit 10r/s, burst 20, on login and public lookup, answers 429"]
  end

  subgraph SVC["Services: one api process each, plus the workers shown"]
    REG["registration: api"]
    PAY["payments: api with reconciler"]
    ALLOC["allocation: api, worker"]
    ADM["admitcard: api, worker x2"]
    SCAN["scanning: api, ingest worker"]
    SCORE["scoring: api, worker x2"]
    LOOK["lookup: api, projector"]
    NOTIF["notifications: api, sms, whatsapp and webhook workers (merged; department webhook delivery still open)"]
  end

  subgraph STORES["Shared infrastructure"]
    MQ[("RabbitMQ: ph.events, ph.jobs, retry tiers, dead letters")]
    PG[("PostgreSQL 17: one database and one login per service")]
    RD[("Redis: clock offset, login and lookup limiters, lookup cache, in-flight marks, fault plans")]
    S3[("SeaweedFS S3: photos, admit-cards, sheets, snapshots")]
  end

  subgraph SIMS["Simulators"]
    SGW["sim-gateway: payment gateway"]
    SHUB["sim-hub: scanning hub"]
    SSTUB["sim-sms, sim-whatsapp, sim-department: stubs here that answer health and reset"]
  end

  subgraph TOOLS["Tools (compose profile tools)"]
    RUN["scenario runner"]
    SEED["demo seed"]
  end

  CAND & CTRL & REV & HELP & DEPT -->|"browser"| APP
  APP -->|"/api/service/..."| NGX
  NGX -->|"HTTP"| SVC

  SVC -->|"outbox relay publishes, consumers ack after commit"| MQ
  SVC -->|"own database each"| PG
  SVC -->|"counters, cache, marks"| RD

  REG -->|"photos"| S3
  ADM -->|"reads photos, writes admit-cards"| S3
  SCAN -->|"sheets"| S3
  SCORE -->|"writes snapshots"| S3
  LOOK -->|"reads snapshots and admit-cards"| S3

  PAY -->|"charge, status query, refund"| SGW
  SGW -->|"signed callback"| PAY
  SHUB -->|"manifest and sheet upload"| SCAN

  RUN -->|"scenarios, fault switches, Docker kill through the socket"| SVC
  RUN -->|"control and ledgers"| SIMS
  RUN -->|"waits for queues to drain"| MQ
  SEED -->|"same client code as the runner"| SVC
```

### 2. Event flow for one candidate

The events that carry one applicant from application to a published result. Each arrow is an event published through the producer's outbox; the consumers named are the ones registered in the contracts.

```mermaid
sequenceDiagram
  autonumber
  actor Cand as Candidate
  participant Reg as registration
  participant Pay as payments
  participant Alloc as allocation
  participant Card as admitcard
  participant Scan as scanning
  participant Score as scoring
  participant Look as lookup

  Cand->>Reg: POST application with Idempotency-Key
  Reg->>Pay: application.submitted
  Note over Pay: creates the one fee order
  Pay->>Reg: fee.paid (also to lookup)
  Reg->>Alloc: application.confirmed (also admitcard, scoring, lookup, notifications)
  Note over Alloc: controller starts a run, worker computes the seats
  Alloc->>Card: seat.assigned (also to lookup)
  Alloc->>Look: allocation.completed
  Card->>Look: admitcard.issued (also to notifications)
  Note over Scan: exam day, hub uploads sheets, centre posts attendance
  Scan->>Look: sheet.received
  Scan->>Score: sheet.read (also to lookup)
  Note over Score: scores the response at the current key
  Note over Scan: controller closes intake once nothing is open or unread
  Scan->>Score: intake.closed
  Score->>Look: key.published (revised key)
  Score->>Score: rescore.completed (last chunk of the rescore run)
  Note over Score: normalises and builds the revision and its snapshot
  Note over Score: controller approves with publishAt at least 60 s ahead
  Score->>Look: result.revision.approved (also to notifications)
  Look-->>Cand: result shown only once the clock passes publishAt
```

### 3. Messaging topology

Every process asserts the whole topology on connect, so no event can be published to a topic with a consumer queue missing. Events fan out by routing key `<type>.v<n>`; jobs go to exactly one queue named by the routing key. Priority exists only on the four queues marked.

```mermaid
flowchart LR
  OUT["Outbox relays of all services"]

  OUT -->|"events, key type.vN"| EVX{{"ph.events (topic)"}}
  OUT -->|"jobs, key is the queue name"| JBX{{"ph.jobs (direct)"}}

  subgraph EVQ["Event queues, each bound only to the types its service consumes"]
    QR["registration.events"]
    QP["payments.events"]
    QA["allocation.events"]
    QC["admitcard.events"]
    QS["scoring.events"]
    QL["lookup.events"]
    QLC["lookup.critical: result.revision.approved, admitcard.invalidated, centre.cancelled, selection.changed"]
    QN["notifications.events (consumed by the notifications service)"]
  end

  subgraph JQ["Job queues"]
    JA["allocation.jobs"]
    JC["admitcard.generate (priority 0 to 10)"]
    JS["scanning.ingest"]
    JR["scoring.jobs (priority 0 to 10)"]
    JN1["notify.sms (priority 0 to 10)"]
    JN2["notify.whatsapp (priority 0 to 10)"]
    JN3["notify.webhook"]
  end

  EVX --> QR & QP & QA & QC & QS & QL & QLC & QN
  JBX --> JA & JC & JS & JR & JN1 & JN2 & JN3
```

What happens when a handler does not succeed. The same rules apply to every queue above; each one has its own `<queue>.dlq`.

```mermaid
flowchart TB
  Q["any event or job queue"] -->|"deliver, prefetch limited"| H["handler (one transaction)"]
  H -->|"commit, then ack"| OK["done"]

  H -->|"ordinary error, attempt 1"| W5["ph.wait.5s (TTL 5 s)"]
  H -->|"ordinary error, attempt 2"| W30["ph.wait.30s (TTL 30 s)"]
  H -->|"ordinary error, attempt 3 or 4"| W120["ph.wait.120s (TTL 120 s)"]
  W5 -->|"TTL expires, back to the same queue"| Q
  W30 --> Q
  W120 --> Q

  H -->|"infrastructure error: database, Redis, storage or network down"| PAUSE["pause 1 to 5 s, republish to the same queue, attempts unchanged"]
  PAUSE --> Q

  H -->|"worker process dies mid-handler"| RD["redelivery counted, copy marked suspect and run alone, attempts plus 1"]
  RD --> Q

  H -->|"attempt 5, a PermanentError, or a message that fails its schema"| DLQ[("queue.dlq (dead letters)")]
  RD -->|"counted 5 times: poison quarantine"| DLQ
  DLQ -.->|"also writes an ops.alert event"| ALERT["ops.alert"]
```

### 4. Transactional outbox and idempotent inbox

A state change and the message it causes commit together; the relay delivers at least once; the consumer's inbox row and its effect commit together, so a duplicate does nothing.

```mermaid
sequenceDiagram
  autonumber
  participant API as Producer (api or worker)
  participant PDB as Producer database
  participant Relay as Outbox relay
  participant MQ as RabbitMQ
  participant Con as Consumer
  participant CDB as Consumer database

  rect rgb(235, 240, 250)
    Note over API,PDB: one transaction
    API->>PDB: business write
    API->>PDB: insert outbox row (event or job, validated against its schema)
  end
  PDB-->>API: commit

  loop every 100 ms when idle
    rect rgb(235, 245, 235)
      Note over Relay,PDB: one transaction
      Relay->>PDB: lock up to 200 unpublished rows (SKIP LOCKED), highest priority then seq
      Relay->>MQ: publish with publisher confirms
      MQ-->>Relay: confirm
      Relay->>PDB: set published_at on confirmed rows only
    end
  end
  Note over Relay,MQ: a crash before commit leaves rows unpublished, so they are sent again

  MQ->>Con: deliver message
  rect rgb(250, 240, 235)
    Note over Con,CDB: handleOnce, one transaction
    Con->>CDB: insert inbox row (consumer, event id), do nothing on conflict
    alt row inserted
      Con->>CDB: apply the effect (and any new outbox rows)
    else duplicate
      Note over Con: skip the effect
    end
  end
  CDB-->>Con: commit
  Con->>MQ: ack
  Note over Con,MQ: a crash after commit and before ack redelivers, and the inbox row makes it a no-op
```

| Service | Owns | Processes |
|---|---|---|
| registration | applicants, applications, photos, staff logins, candidate login | api |
| payments | orders, attempts, callbacks, refunds, ledger, discrepancies | api with a status-query reconciler |
| allocation | centres, seats, runs, assignments, unplaced list | api (with a stale-run sweeper), worker |
| admitcard | card runs, card jobs, cards and versions, QR tokens | api, worker (with a stale-job sweeper) |
| scanning | batches, manifests, sheets, readings, review queue, attendance, intake | api, ingest worker |
| scoring | answer keys, responses, scores, rescore runs, normalisation versions, revisions, pipeline state | api, worker |
| lookup | read models: candidates, revisions and result entries, cards and card runs, candidate timeline, department selections and changes, alerts, its own event log and the helpdesk access log | api (3 replicas), projector |

Notifications is merged in this tree (api, SMS, WhatsApp and webhook workers); department webhook delivery with sequence numbers is still open.

Every Node process runs from one image (`node:24-slim`, TypeScript through `tsx`) with a different command, capped at a 160 MB heap and a database pool of 5.

- **Database per service.** No service reads another's tables. Facts cross boundaries as versioned events and are kept as small local projections.
- **Transactional outbox.** A state change and the event or job it causes commit in one transaction; a relay publishes with publisher confirms. No "saved but never announced", no "announced but rolled back".
- **Idempotent consumers.** Every event handler runs through an inbox table in the same transaction as its effect; jobs are idempotent by natural keys. At-least-once delivery, exactly-once effects.
- **Retry tiers, dead letters, poison quarantine.** Ordinary errors retry at 5 s, 30 s and 120 s and dead-letter after 5 attempts; infrastructure errors do not burn attempts; a message that kills its worker 5 times is quarantined while its neighbours still succeed.
- **Contracts first.** Events, jobs and API shapes live in one zod package; producers and consumers validate against the same schemas, and an invalid message is dead-lettered at once.
- **Injectable clock.** Business time is read from one clock that tests can move; a lint bans the system clock anywhere else.

## One candidate through the system

What happens to one applicant, with the event at each step. Every event is written to the producer's outbox in the same transaction as the state change, published by the relay, and applied by each consumer exactly once through its inbox. The full catalogue is in [docs/events.md](docs/events.md).

1. **Apply.** `POST /api/registration/applications` with an `Idempotency-Key` (8 to 100 characters). A repeat returns the same candidate; the same key with a different body is refused with 409. Registration stores the application with a default photo and emits `application.submitted`.
2. **Fee order.** Payments consumes `application.submitted` and creates the one fee order for that application (unique on purpose and reference). A fee-waiver applicant gets a waived order and `fee.paid` at once, with no gateway call.
3. **Pay.** The candidate signs in with candidate id and date of birth and calls `POST /orders/:orderId/pay`. Payments creates an attempt whose id is the gateway idempotency key and calls the gateway with a 3 s timeout. A timeout means unknown, not failed: the attempt stays `pending` and a reconciler queries the gateway at 2, 4, 8 minutes and so on (business time, with jitter, capped at 60). A retry after a timeout reuses the pending attempt; a new attempt is allowed only after the status query confirms every earlier one failed.
4. **Confirm.** A callback is accepted only with a valid HMAC over the raw body, deduplicated by its event id, and applied by the same confirm function the reconciler uses. Success is sticky. In one transaction the order becomes `paid`, a ledger row is written and `fee.paid` is emitted. A second success at the gateway becomes `surplus` and is refunded.
5. **Confirmed application.** Registration consumes `fee.paid` and emits `application.confirmed`. Allocation, admitcard and scoring each keep the fields they need in a local table.
6. **Seat.** The controller starts a run (`POST /admin/allocation/runs`). The job goes through the outbox to `allocation.jobs`; the worker computes the pure allocation, writes only the difference, stores the input and result hashes, and writes one `seat.assigned` per new assignment plus `allocation.completed`, all in one transaction. Accessibility goes first (scribe, then ground floor), then preference rounds, application time and candidate id. A final round gives leftover accessible seats to general candidates, so nobody is unplaced while a usable seat is free.
7. **Admit card.** Admitcard projects `seat.assigned` (guarded by the assignment version). A card run writes job rows and enqueues `admitcard.generate` jobs at bulk priority. The worker draws the PDF, stores it in `admit-cards`, and in one transaction inserts the card (one per candidate and version, one valid per candidate), supersedes an older card and emits `admitcard.issued` (and `admitcard.invalidated` for the replaced card). `GET /public/verify/:token` answers validity, card version, candidate id, masked name, centre, shift and seat, nothing more.
8. **Exam day.** The centre posts attendance (latest device time wins). The hub posts a batch manifest (sheet reference, sha256, size), uploads each sheet, and on a break asks which entries are missing and sends only those. Each stored sheet lives at `sheets/<sha256>` and emits `sheet.received`.
9. **Reading.** The ingest worker reads the sheet: readable sheets of present candidates emit `sheet.read`; unreadable ones go to human review (`sheet.review.required`, then `sheet.review.resolved`); corrupt files are quarantined (`sheet.quarantined`) and the queue moves on.
10. **Scoring.** Scoring consumes `sheet.read`, stores the response and scores it at the shift's current key (unique per sheet and key version).
11. **Intake close.** The controller closes intake per shift. Scanning refuses while any batch is open, any stored sheet is unread, any review is open or any sheet waits for attendance, then emits `intake.closed` with the count and a hash of the sheet set.
12. **Revised key.** A new key version emits `key.published` and starts a rescore run in chunks on `scoring.jobs`; the last chunk emits `rescore.completed`. When every shift is scored on its final key and intake is closed, the pipeline normalises in exact decimal arithmetic and builds a revision: marks, ranks, explanations of every change against the last approved revision, and an NDJSON snapshot with its sha256 in `snapshots`.
13. **Approval.** The controller approves with a `publishAt` at least 60 s ahead. Approval refuses an incomplete, out-of-order or stale revision (409 `REVISION_NOT_APPROVABLE` with the blockers) and emits `result.revision.approved`, which carries only the snapshot key, hash and count.
14. **Result day.** Lookup's projector consumes `result.revision.approved` on its critical lane, streams the snapshot and loads it only if its sha256 and count match. Every read compares `publishAt` with the clock before any cache is read, so nothing is visible early and every replica flips at the same instant. The candidate sees the mark, the revision history and an explanation of every change; the helpdesk sees a masked timeline, and every look is logged. Result, status, QR and download routes read only lookup's own database, Redis and the object store, never another service, which is what lets them keep serving with scoring stopped (the proof page's invariant summary is the one route that asks the other services). The result message is sent by notifications, which is merged; its outside check in the runner is not written yet.

## Key design principles

Each one is explained in [docs/DESIGN.md](docs/DESIGN.md) with the files that apply it, the alternative I rejected, the cost I accepted, checklist ids and the verified source behind it.

| Principle | One line |
|---|---|
| [Database per service](docs/DESIGN.md#1-database-per-service) | One owner per table, facts move as events |
| [Transactional outbox and relay](docs/DESIGN.md#2-transactional-outbox-and-relay) | State and its event commit together |
| [Idempotent consumers](docs/DESIGN.md#3-idempotent-consumers-inbox) | Inbox row and effect in one transaction |
| [At-least-once with retry tiers](docs/DESIGN.md#4-at-least-once-delivery-retry-tiers-dead-letters-and-poison-quarantine) | Bounded retries, dead letters, poison quarantine |
| [Contracts first](docs/DESIGN.md#5-contracts-first-with-schema-validation) | One schema package, validated on both ends |
| [Determinism](docs/DESIGN.md#6-determinism-pure-allocation-input-and-result-hashes) | Same input, same allocation, provable by hash |
| [Invariants in the database](docs/DESIGN.md#7-invariants-enforced-in-the-database) | The database refuses what must never happen |
| [Exact decimal arithmetic](docs/DESIGN.md#8-exact-decimal-arithmetic-for-normalisation) | Marks reproducible to the last digit |
| [Immutable snapshots, explained revisions](docs/DESIGN.md#9-immutable-approved-snapshots-and-explained-revisions) | A correction is a new revision, never an edit |
| [Injectable clock](docs/DESIGN.md#10-injectable-clock) | Business time can be moved, technical time cannot |
| [Backpressure and bounded resources](docs/DESIGN.md#11-backpressure-and-bounded-resources) | Prefetch, heap cap, pool size, 503 and 429 |
| [Failure isolation and timeouts](docs/DESIGN.md#12-failure-isolation-and-timeouts) | Every call is bounded, a timeout is "unknown" |
| [Observability and self-checks](docs/DESIGN.md#13-observability-and-self-checks) | Trace ids, one log line per unit of work, `/ops/invariants` |
| [Security](docs/DESIGN.md#14-security) | HMAC callbacks, least data, 404 for others' objects |
| [Testing by fault injection](docs/DESIGN.md#15-testing-by-fault-injection-with-outside-evidence) | Break it on purpose, judge from outside |

## Key decisions

The full records, in first person with what I rejected and the cost I accepted, are in [docs/DECISIONS.md](docs/DECISIONS.md).

| Id | Decision | Main reason |
|---|---|---|
| [D-01](docs/DECISIONS.md#d-01-rabbitmq-as-the-one-broker) | RabbitMQ for events and job queues | Per-message ack, priorities, dead letters and delayed retry are built in |
| [D-02](docs/DECISIONS.md#d-02-transactional-outbox-and-inbox) | Outbox and inbox in every service database | No dual write; duplicates are harmless |
| [D-06](docs/DECISIONS.md#d-06-one-postgresql-instance-a-database-and-login-per-service) | One PostgreSQL instance, a database and login per service, pool of 5 | Real isolation that fits a laptop |
| [D-07](docs/DECISIONS.md#d-07-a-controllable-clock-with-business-and-technical-time-apart) | Controllable clock, business and technical time kept apart | Deadlines testable without waiting |
| [D-09](docs/DECISIONS.md#d-09-payment-attempts-with-the-attempt-id-as-idempotency-key) | Payment attempts, attempt id as idempotency key | A declined card can retry; a timeout cannot charge twice |
| [D-13](docs/DECISIONS.md#d-13-completeness-gate-and-a-status-tracked-revision-pipeline) | Completeness gate and a tracked revision pipeline | A late result is better than a wrong one |
| [D-15](docs/DECISIONS.md#d-15-deterministic-allocation) | Pure, deterministic allocation with hashes | "Run it again, same result" is checkable |
| [D-16](docs/DECISIONS.md#d-16-simulators-with-their-own-ledgers-and-checks-from-outside) | Simulators with ledgers, invariants judged from outside | A service cannot mark its own homework |
| [D-30](docs/DECISIONS.md#d-30-a-final-round-fills-leftover-accessible-seats) | Final round fills leftover accessible seats | Nobody unplaced beside an empty usable seat |
| [D-31](docs/DECISIONS.md#d-31-allocation-fits-the-160-mb-heap-cap) | Compact allocation engine inside a 160 MB heap | 900,000 applicants without a bigger machine |

## Numbers measured

All numbers come from a 16 GB Windows laptop. Where a number was measured on host processes with the compose flags rather than inside containers, it says so.

| What | Result | Where measured |
|---|---|---|
| Seat allocation, 900,000 applicants, 1,500 centres, about 945,000 seats (dry run) | first run 65 s, identical rerun 24.5 s with 0 rows written, verify about 17 s; peak heap 99, 118 and 115 MB under the 160 MB cap | host processes with `--max-old-space-size=160` |
| Seat allocation, 20,000 applicants | first run 1.61 s, identical rerun 0.18 s with 0 rows written | allocation integration suite (measured before the D-30 final round; the suite passes after it) |
| Admit cards, one worker killed at 40% of 1,000 | exactly 1,000 distinct valid cards, 1,000 PDFs, 1,000 `admitcard.issued` events, no duplicates | admitcard integration suite, host processes and containers |
| Outbox and inbox across two broker restarts | 2,000 committed rows applied exactly once; 4 to 8 redelivered duplicates absorbed by the inbox per run | platform integration suite, 3 runs |
| Poison message that kills its consumer | dead-lettered after exactly 5 crashes; 3 messages prefetched beside it applied exactly once | platform integration suite |
| Marks arithmetic, PostgreSQL `numeric` against the BigInt oracle | 300 random populations: means and deviations equal exactly; 5,847 normalised marks equal, 0 mismatches | one-off check on a development database (script not committed); the scoring suite repeats the comparison on every run |
| Scenario 1 on the full compose stack (1 named payer, 200 background payers, seed 1) | PASS in 104.6 s: INV1 and INV10 hold, 8 invariants not exercised | full stack |
| Unit tests | 840 passing in 34 files | `npm run check` |

## How it is tested

Four layers and a ledger, all in [docs/TESTING.md](docs/TESTING.md).

- **Unit tests (873).** Every pure domain function: the payment confirm state machine under every arrival order of callback, duplicate and status query (355 tests in payments), the allocation rule, scoring and explanations, the sheet codec, the clock, the retry classifier, lookup's publish gate and masking, the runner's own judging rules.
- **Property tests.** fast-check runs the allocation rule on 1,000 random worlds per property: capacity, seat types, nobody unplaced while a usable seat is free, determinism under shuffled input, and a differential test that the compact engine gives exactly the result and input hash of the earlier object engine.
- **Integration suites per service** against real PostgreSQL, RabbitMQ, Redis and SeaweedFS: platform 78 (three green runs in a row), registration 11, payments 16, allocation 21, admitcard 11, scanning 14, scoring 32, lookup 18, runner 8. They kill processes mid-transaction, restart the broker, refuse database connections and try to break every constraint.
- **Scenarios with fault injection.** The runner seeds a world from a seed, injects faults (gateway timeouts, duplicate and late callbacks, declines, crash points, `SIGKILL` of a worker container, broken and repeated uploads, clock moves), waits for quiet queues, then judges each invariant as PASS, FAIL, BLOCKED or NA from outside evidence. A check that saw zero rows where rows were expected is a FAIL, never a pass.
- **The run ledger.** Every run, failures included, is appended to a ledger with commit, expected and actual. Highlights: the first platform run found two real bugs (a clock offset written back after a reset, a test that waited on the wrong signal); every scoring fix was written as a test that failed on the old code first; the first full-stack runs of scenarios 1, 2 and 4 failed on integration drift (a 7-character idempotency key, stub simulators without a reset, a quiesce limit of 180 s against a 40 per second drain), each fixed with a test before scenario 1 passed.

## Honest status

| Part | State |
|---|---|
| Platform (outbox, relay, inbox, topology, retries, poison isolation, clock, storage, ops endpoints) | Built; 78 integration tests, three green runs in a row |
| Registration, payments, gateway simulator | Built; integration 11 and 16 passing; scenario 1 PASS on the full stack (seed 1) |
| Allocation | Built; integration 21 passing; 900,000 dry run passing under the 160 MB cap |
| Admit cards | Built; integration 11 passing; scenario 4 PASS on the full stack (seed 1): 3,000 cards with a worker killed at 40%, no gaps or duplicates |
| Scanning and hub simulator | Built; integration 14 passing (includes the scenario 7 flow); scenario 7 PASS on the full stack (seed 1) |
| Scoring and the revision pipeline | Built; integration 32 passing (includes the scenario 10 flow); scenario 10 PASS on the full stack (seed 1) |
| Scenario runner | Built; scenarios 1, 2, 4, 7 and 10 written; 1, 2, 4, 7 and 10 PASS on the full stack (seed 1); on seed 2 scenario 1 PASS and scenario 2 FAIL; seed 42 not run |
| Lookup | Built; unit 20 and integration 18 passing; nothing is visible before the publish minute (checked for 1,000 candidates); load test: p95 6 ms at 250 requests per second, saturates near 500 per second through nginx (fix planned: upstream keepalive and 3 replicas) |
| Web app | Built: public lookup and QR verify, candidate area (8 screens), controller console, reviewer queue, live proof page; axe finds 0 serious or critical issues on 60 states at 1440 and 390; two rounds of independent design review |
| Notifications | Merged and wired into the compose stack (api, SMS, WhatsApp and webhook workers); the runner's outside check for INV9 is not written; department webhooks with sequence numbers and 72 hours of retry are still open |
| Live deployment | Not deployed (the organisers asked for none); the stack runs locally with Docker Compose |

A scenario counts as passing in this project only after three different seeds in a row on a freshly started stack. Scenarios 1, 2, 4, 7 and 10 have passed on seed 1 only. Seed 2 has been run for scenarios 1 (PASS) and 2 (FAIL) only, and seed 42 has not been run, so the three-seed gate is not met and no scenario is claimed as passing by that rule.

Two runner settings narrow the checks on purpose until the next wave lands, and both are printed on every run: `RUNNER_PENDING_ROUTES` (the objection routes in scoring are a printed note instead of a blocker when missing) and `QUIESCE_IDLE_QUEUES` (now empty, so every queue is waited on). Lookup is out of both lists: its routes are probed and its queues must drain.

Known open issues, found by review and not fixed yet:

- Payments `GET /admin/summary` casts the ledger total to `int`, which overflows above about 42,950 paid fees.
- The login limiter reads its counters before it counts a failure, so a parallel burst can get more than 5 guesses at a date of birth. nginx limits each address to 10 requests per second (burst 20) on that route.
- The gateway callback HMAC covers the body but no timestamp, so a captured callback can be replayed. A valid replay is absorbed by the dedupe row; a mismatching one adds a discrepancy row.
- An admit card job that fails for good has no terminal state, so one bad photo can keep a card run open and block later runs.
- A sheet held as absent is not released when attendance is corrected to present, and the intake close runs its checks as separate statements under read committed. Both can leave a sheet unscored.
- A full allocation rerun on changed input can move seated candidates; amendments that move only affected candidates are next wave.

## Run it

Needs Docker with about 8 GB of memory.

```
docker compose up -d --build
docker compose ps
```

Open http://localhost:8080/ for the web app (public result lookup and QR verify, candidate area, controller console, reviewer queue, live proof page); `docker compose run --rm seed` fills it with demo data. Each service answers at `http://localhost:8080/api/<service>/health`. The RabbitMQ management UI is at http://localhost:15672.

Run a scenario with fault injection and a fixed seed:

```
docker compose run --rm runner scenario 1 --seed 42
```

| Component | Host port |
|---|---|
| web (nginx) | 8080 |
| services | 4001 to 4006 and 4008 (lookup runs 3 replicas with no host port; reach it through nginx at `/api/lookup/`) |
| simulators (gateway, sms, whatsapp, hub, department) | 4101 to 4105 |
| RabbitMQ management | 15672 |

Scale a worker: `docker compose up -d --scale admitcard-worker=3`. Stop and keep the data: `docker compose down`.

### Demo credentials

Every password and key in `docker-compose.yml` and `.env.example` is a demo value named `dev-only-...`. They are not secrets. `CONTROL_API=on` and `CLOCK_MODE=controllable` expose test-only endpoints (clock moves, fault plans, reset) and exist only for the demo and the tests.

### Checks

```
npm ci
npm run check
```

`check` runs the type check, a lint that bans the em and en dash characters, a lint that bans direct use of the system clock, and the unit tests.

## Repository map

```
packages/
  contracts/     zod schemas for every event, job and API; queue names, topology, sheet codec, snapshot format
  platform/      outbox, relay, inbox, consume wrapper, retry tiers, poison isolation, clock, storage, HTTP app, ops routes
  testkit/       seeded PRNG, generators, assignment hash, BigInt marks oracle (imports no service code)
services/
  registration/  applications, photos, logins
  payments/      orders, attempts, callbacks, reconciler, refunds, ledger
  allocation/    pure allocation engine, runs, verify, exports, stale-run sweeper
  admitcard/     card runs, PDF worker, QR verify, stale-job sweeper
  scanning/      hub batches, uploads, ingest worker, review queue, attendance, intake close
  scoring/       keys, rescore chunks, normalisation, revision pipeline, approval
  lookup/        read models fed by events and snapshots, read-time publish gate, cache, projector, rebuild, helpdesk and department reads
  notifications/ api, SMS, WhatsApp and webhook workers, deliveries and receipts
simulators/      payment gateway and scanning hub (fault switches and ledgers); SMS, WhatsApp and department stubs
tools/
  runner/        scenario runner: scenarios, outside checks, quiesce, chaos, scoreboard, demo seed
  scripts/       dash lint, clock lint, local stack helper
  loadtest/      k6 scripts for result lookup and card status, with a replicas override
tests/           scenario modules run under vitest
infra/           nginx template, PostgreSQL init (one database and login per service), RabbitMQ and SeaweedFS config
web/             React and Vite app: public lookup and verify, candidate area, controller console, reviewer queue, proof page
docs/            design, decisions, testing, events, solution document
```

## Roadmap

In the order I will build it. None of this is claimed above.

1. Seeds 2 and 42 for every written scenario on a fresh stack (seed 2: scenario 1 passes, scenario 2 failed and is being looked at; seed 42 not run).
2. Fix the open issues above: bigint ledger total, an atomic login limiter (count first, then compare), a signed timestamp on callbacks, a terminal `failed` state for card jobs, release of corrected absent sheets, intake close in one snapshot.
3. Notifications is merged; still open: the runner's outside check for INV9 and signed department webhooks with sequence numbers and 72 hours of retry.
4. Lookup: early 503 with `Retry-After` under load, and the runner's outside check for INV6.
5. Allocation amendments (centre cancellation moves only that centre's candidates) and admit card reissue on photo change at priority 9.
6. Scenarios 3, 5, 9, 11, 12, 13 and 16, a restart chaos scenario, and property tests of invariants 2 to 4 under random action sequences.
7. Metrics for the golden signals, a retention job for outbox and inbox rows, and screens for the helpdesk and departments (their APIs exist in lookup).

## Documents

- [docs/DESIGN.md](docs/DESIGN.md): system design principles as applied, with sources.
- [docs/DECISIONS.md](docs/DECISIONS.md): the calls I made and why.
- [docs/TESTING.md](docs/TESTING.md): test pyramid, scenario runner, invariants, scenarios, run ledger.
- [docs/events.md](docs/events.md): the event, queue and job catalogue.
- [docs/solution.md](docs/solution.md): the design-time solution document (requirements per stakeholder, conflicts, assumptions, scenario designs).

## Stack

TypeScript on Node.js 24 (Express 5), React 19 with Vite, PostgreSQL 17 with Drizzle, Redis 7, RabbitMQ 4, SeaweedFS (S3 API), Docker Compose, Vitest and fast-check.

## Full-size screenshots

### Public result lookup

<img src="docs/screenshots/public-home.png" alt="Public result lookup" width="100%">

[Back to the screenshot grid](#screenshots)

### Candidate status timeline

<img src="docs/screenshots/cand-status.png" alt="Candidate status timeline" width="100%">

[Back to the screenshot grid](#screenshots)

### Admit card with QR

<img src="docs/screenshots/cand-admit.png" alt="Admit card with QR" width="100%">

[Back to the screenshot grid](#screenshots)

### Results and revision history

<img src="docs/screenshots/cand-results.png" alt="Results and revision history" width="100%">

[Back to the screenshot grid](#screenshots)

### Controller pipeline and publication gate

<img src="docs/screenshots/ctl-overview.png" alt="Controller pipeline and publication gate" width="100%">

[Back to the screenshot grid](#screenshots)

### Seat allocation and centre occupancy

<img src="docs/screenshots/ctl-allocation.png" alt="Seat allocation and centre occupancy" width="100%">

[Back to the screenshot grid](#screenshots)

### Scoring pipeline with retry

<img src="docs/screenshots/ctl-pipeline.png" alt="Scoring pipeline with retry" width="100%">

[Back to the screenshot grid](#screenshots)

### Live proof page

<img src="docs/screenshots/proof.png" alt="Live proof page" width="100%">

[Back to the screenshot grid](#screenshots)
