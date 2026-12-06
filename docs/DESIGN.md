# System design principles, as applied in ExamOS

This document explains the principles behind ExamOS one by one. For each I give the principle in plain words, where it is applied (file paths), the alternative I considered and why I rejected it, the cost I accepted, the design checklist items it answers, and the published source I took it from.

Rules I kept while writing it:

- Every "where" is code that exists today. Where a principle is only half applied, the section says which half, and the rest is marked as roadmap.
- Checklist ids (for example B3) refer to my 84-item design checklist (A1 to N5), grouped as A data ownership, B consistency, C messaging, D idempotency, E retries and timeouts, F back-pressure, G priorities, H read models, I versioning, J time, K observability, L security, M testing, N capacity.
- Sources are cited only where I checked the title on the source page or contents page. Principles are summarised in my own words, not quoted. Designing Data-Intensive Applications (DDIA) is cited by 1st edition (2017) chapter; the 2nd edition (2026) numbers differ and are listed under [Sources](#sources). Enterprise Integration Patterns (EIP) and Release It! are cited by pattern or section name, because their pages give no chapter numbers.
- Where a rule is my own and no published source covers it, I say so instead of borrowing an authority.

Contents

1. [Database per service](#1-database-per-service)
2. [Transactional outbox and relay](#2-transactional-outbox-and-relay)
3. [Idempotent consumers (inbox)](#3-idempotent-consumers-inbox)
4. [At-least-once delivery, retry tiers, dead letters and poison quarantine](#4-at-least-once-delivery-retry-tiers-dead-letters-and-poison-quarantine)
5. [Contracts first with schema validation](#5-contracts-first-with-schema-validation)
6. [Determinism: pure allocation, input and result hashes](#6-determinism-pure-allocation-input-and-result-hashes)
7. [Invariants enforced in the database](#7-invariants-enforced-in-the-database)
8. [Exact decimal arithmetic for normalisation](#8-exact-decimal-arithmetic-for-normalisation)
9. [Immutable approved snapshots and explained revisions](#9-immutable-approved-snapshots-and-explained-revisions)
10. [Injectable clock](#10-injectable-clock)
11. [Backpressure and bounded resources](#11-backpressure-and-bounded-resources)
12. [Failure isolation and timeouts](#12-failure-isolation-and-timeouts)
13. [Observability and self-checks](#13-observability-and-self-checks)
14. [Security](#14-security)
15. [Testing by fault injection with outside evidence](#15-testing-by-fault-injection-with-outside-evidence)
16. [Gaps against the checklist, ranked](#gaps-against-the-checklist-ranked)
17. [Sources](#sources)

---

## 1. Database per service

**Principle.** Each piece of data has exactly one owning service. Other services never read its tables; they learn facts from events and keep the few fields they need in a local projection.

**Where in ExamOS.**
- `infra/postgres/init.sql` creates one database and one login per service, and the login has rights on its own database only.
- Each service's schema is in `services/<service>/src/db/schema.ts`. Ownership: registration (applicants, applications, photos, staff), payments (orders, attempts, callbacks, refunds, ledger, discrepancies), allocation (centres, seats, runs, assignments, unplaced), admitcard (card runs, jobs, cards), scanning (batches, manifests, sheets, reviews, attendance, intake), scoring (keys, responses, scores, runs, normalisation, revisions, pipeline).
- Projections fed by events: allocation's `applicants` table from `application.confirmed` (`services/allocation/src/consumers/application-confirmed.ts`); admitcard's `candidates` and `seats` tables from `application.confirmed`, `photo.updated` and `seat.assigned` (`services/admitcard/src/consumers/projections.ts`), each update guarded by a version so a late, older event cannot overwrite a newer one.
- Files follow the same rule by bucket: registration writes `photos`, admitcard `admit-cards`, scanning `sheets`, scoring `snapshots`. Others receive the key and hash in an event.

**Alternative considered.** One shared schema that every service reads, which is simpler to query. I rejected it because it hides coupling: a column change in one service breaks another at run time, and nobody can say which service is the source of truth for a seat or a mark. A separate database server per service is the right production shape; I did not build it because eight PostgreSQL servers do not fit an 8 GB Docker budget, and logical isolation already enforces the ownership rule.

**Cost accepted.** Data is copied: `application.confirmed` carries name, date of birth and phone, so copies exist in projections, outbox and inbox rows and dead letters. Consistency between services is eventual, so a consumer can see `seat.assigned` before `application.confirmed`; it throws a retryable "prerequisite" error and waits in the retry tiers. One PostgreSQL instance is still a shared failure domain.

**Checklist.** A1, A2, A3, A5.

**Sources.**
- Richardson, microservices.io, "Pattern: Database per service". I took the rule that a service's data is private and reachable only through its API or its events, which is what the per-service login enforces.
- Helland, "Life beyond Distributed Transactions: an Apostate's Opinion" (CIDR 2007, ACM Queue 2016). I took the idea that scalable systems use small entities with local transactions and messages between them; every command in ExamOS commits in one service's database and talks to others only by message.

## 2. Transactional outbox and relay

**Principle.** A service must never save a state change without announcing it, or announce a change that was rolled back. So the event is written to an outbox table in the same transaction as the state, and a separate relay publishes committed rows.

**Where in ExamOS.**
- `packages/platform/src/outbox.ts`: `emit` (events) and `enqueue` (jobs) insert into the service's `outbox` table inside the caller's transaction. Jobs go through the outbox too, so state and queued work cannot disagree either.
- `packages/platform/src/relay.ts`: one batch per transaction. It locks up to 200 unpublished rows with `FOR UPDATE SKIP LOCKED` (so several relays of one service share the work), publishes them, waits for the broker's publisher confirms, and marks only the confirmed rows. A crash before the commit leaves every row unpublished, so it is sent again: at least once, never zero times.
- Relay order: `coalesce(priority, 5) DESC, seq` on a partial index of unpublished rows, so an urgent job (priority 9) goes before events and events go before bulk jobs (priority 1). An event such as `admitcard.invalidated` never waits behind a bulk run of card jobs.
- Bulk producers write outbox rows in SQL: an allocation run writes one `seat.assigned` row per new assignment with a single `INSERT ... SELECT` in the run's transaction (`services/allocation/src/usecases/run-full.ts`), then parses one of them against the contract.
- `GET /ops/queues` reports unpublished outbox rows and the oldest age; `POST /ops/outbox/replay` republishes a range (`packages/platform/src/http/ops.ts`).

**Alternative considered.** Publishing to the broker right after the commit. I rejected it because it is a dual write: a crash between commit and publish loses the event, and a publish before commit announces state that may roll back. Change data capture (reading the PostgreSQL log) is the stronger relay at large volume, and I list it as the growth path; I chose polling because it is ordinary SQL, runs in every service process with no extra component, and is easy to test by killing the process mid-batch.

**Cost accepted.** Polling adds latency (an idle relay polls every 100 ms) and load on each database. With several relays there is no global order, so every consumer must tolerate reordering. The outbox grows: rows are kept for the exam cycle as the service's event history and replay source, and the retention job that would purge them is not built yet.

**Checklist.** B3, C1, C2, G1, N3 (open).

**Sources.**
- Richardson, microservices.io, "Pattern: Transactional outbox". I took the core rule: write the state and the message in one local transaction and publish afterwards.
- Richardson, microservices.io, "Pattern: Polling publisher" and "Pattern: Transaction log tailing". These are the two ways to move outbox rows to the broker; I run the first and name the second as the growth path.
- Kleppmann, DDIA, Ch 9 "Consistency and Consensus": two-phase commit across a database and a broker blocks and is fragile, which is why I use an outbox instead of a distributed transaction. Ch 11 "Stream Processing": dual writes race, so the event must come from the same transaction as the state.

## 3. Idempotent consumers (inbox)

**Principle.** The broker delivers at least once, so every effect must be safe to apply twice. A consumer records that it processed a message in the same transaction as the effect, and acknowledges only after the commit.

**Where in ExamOS.**
- `packages/platform/src/inbox.ts`: `handleOnce(db, consumer, envelope, fn)` inserts `inbox(consumer, event_id)` with `ON CONFLICT DO NOTHING`. If no row was inserted the message is a duplicate and is acknowledged with no effect; otherwise the effect and any outbox rows commit with the inbox row. The consume wrapper (`packages/platform/src/consume.ts`) acknowledges after the handler's transaction commits.
- Jobs are idempotent by natural key instead: one card per (candidate, version) and one valid card per candidate (`services/admitcard/src/db/schema.ts`), one score per (sheet, key version) (`services/scoring/src/db/schema.ts`), chunk compare-and-set before scoring.
- External side effects carry a unique token: the payment attempt id is the gateway idempotency key and a refund id is the refund key (`services/payments/src/gateway-client.ts`, `services/payments/src/usecases/`). Gateway callbacks are deduplicated by their event id in a `callbacks` table inside the confirm transaction (`services/payments/src/usecases/receive-callback.ts`).
- Client requests: `POST /applications` needs an `Idempotency-Key`; a repeat returns the same candidate, and the same key with a different body is refused with 409 `IDEMPOTENCY_KEY_REUSED` (`services/registration/src/usecases/submit-application.ts`).

**Alternative considered.** Trusting the broker for exactly-once delivery, or deduplicating in Redis with a time-to-live. I rejected the first because no broker can make a database effect and an acknowledgement atomic. I rejected Redis because the dedupe record and the effect would live in two stores, so a crash between them either repeats the effect or loses it.

**Cost accepted.** Every handler runs in a transaction and writes one extra row. Inbox tables grow with the outbox and need the same retention rule (not built). The dedupe record must outlive the redelivery and replay window; since nothing is purged during the exam cycle, that holds today by construction.

**Checklist.** C1, C2, D1, D2, D3, D4, D5, D6, M2.

**Measured.** Two broker restarts while 2,000 committed rows were being published: every row applied exactly once, with 4 to 8 redelivered duplicates absorbed by the inbox in each of three runs (`packages/platform/test/bus/broker-restart.int.test.ts`).

**Sources.**
- Richardson, microservices.io, "Pattern: Idempotent Consumer": record processed message ids so a redelivery does not repeat the effect.
- Hohpe and Woolf, EIP, "Idempotent Receiver": a receiver must tolerate duplicates safely.
- Helland, "Idempotence Is Not a Medical Condition" (ACM Queue, 2012): retries are a fact of life, a system must remember enough to detect a repeat, and the end of the chain decides. That is why the dedupe sits at the final handler, not at the transport.
- Featonby, AWS Builders' Library, "Making retries safe with idempotent APIs": a client-supplied request id lets a retry repeat without repeating the effect, which is the role of the attempt id and the `Idempotency-Key`.
- Kleppmann, DDIA, Ch 11 "Stream Processing": exactly-once effects come from at-least-once delivery plus idempotent processing.

## 4. At-least-once delivery, retry tiers, dead letters and poison quarantine

**Principle.** A failing message must neither be lost nor block its queue. It is retried a bounded number of times with growing waits, then parked in a dead-letter queue with its reason, where a person can read it and requeue it. An outage of a dependency is not the message's fault and should not use up its attempts. A message that crashes its worker must be found and isolated without dragging its neighbours down with it.

**Where in ExamOS.**
- Topology in `packages/contracts/src/queues.ts` and `packages/contracts/src/topology.ts`: durable queues, persistent messages, wait exchanges `ph.wait.5s`, `ph.wait.30s`, `ph.wait.120s` whose TTL queues dead-letter back to the default exchange, which routes by queue name to the original queue only (other consumers of the same event are not affected). `DEFAULT_MAX_ATTEMPTS = 5`; `waitTierFor(attempt)` picks the tier. Each queue has a `<queue>.dlq`.
- `packages/platform/src/consume.ts`: a thrown error is republished to the wait tier with `x-attempts + 1`; after the 5th attempt or on a `PermanentError` the message goes to the dead-letter queue with `x-error`, `x-attempts` and `x-original-queue`, and an `ops.alert` event is raised. The failure reason never carries query parameters (Drizzle puts names and dates of birth in its error text, so that tail is cut).
- `packages/platform/src/bus/infra-errors.ts`: database connection errors, refused or reset sockets, S3 5xx, pool timeouts and similar, found anywhere in the error's cause chain, do not use an attempt. The wrapper waits a jittered 1 to 5 s while holding its prefetch slot (which slows the consumer while the dependency is away), republishes with the attempt count unchanged, then acknowledges.
- `packages/platform/src/bus/inflight.ts`: a crash is counted. Before a handler runs, an in-flight mark is set in Redis; when the broker redelivers a message whose mark is set, the handler had started, so a copy with `x-attempts + 1` and `x-suspect: 1` goes back on the queue. At the 5th count it is dead-lettered. If the mark cannot be read, the redelivery counts, so a poison message still reaches the dead-letter queue.
- `packages/platform/src/bus/isolation.ts`: a suspect copy runs alone in its process. Every running handler finishes first and none starts until it is done, so a neighbour that was merely prefetched beside the poison message is counted once and then succeeds.
- Workers that die by themselves are restarted by compose (`restart: on-failure` on the four worker services in `docker-compose.yml`); a manual `docker kill` leaves the copy dead, so the "other copy finishes the job" demonstration still works.
- `POST /ops/dlq/:queue/requeue` moves dead letters back; this is safe because consumers are idempotent.

**Alternative considered.** Negative acknowledgement with requeue. I rejected it for ordinary errors because it retries at once in a hot loop and a poison message spins at the head of the queue. I also rejected it for infrastructure errors: a nacked message comes back marked redelivered, which my crash counter would read as a crash. Unlimited retries were rejected because a message that can never succeed would retry forever with nobody told.

**Cost accepted.** The ordinary retry tiers are fixed (5 s, 30 s, 120 s) with no jitter, so many messages failing together retry together. Infrastructure errors retry without a limit, so a long outage holds consumers in a slow loop instead of filling the dead-letter queue (by design, but it must be watched). The crash counter depends on Redis for its mark and fails towards dead-lettering when Redis is unreachable. Dead letters need a person: there is a requeue endpoint and an alert, but no automatic replay.

**Checklist.** C1, C5, C6, C7, E2, E3 (partly: jitter only on infrastructure waits), E5, M3.

**Measured.** A message that kills its consumer process is dead-lettered after exactly 5 crashes, and the three messages prefetched beside it are applied exactly once (`packages/platform/test/bus/poison-crash.int.test.ts`). Six refused database connections followed by success give outcomes `infra-retry` six times, then `applied`, with the attempt count still 1 and an empty dead-letter queue (`infra-retry.int.test.ts`). When a broker policy makes the dead-letter queue refuse publishes, the message is nacked and redelivered, never lost, and exactly one dead-letter copy exists after the policy is removed (`failure-path.int.test.ts`).

**Sources.**
- Hohpe and Woolf, EIP, "Dead Letter Channel": messages that cannot be processed go to a separate channel for inspection and replay. That is the `.dlq` with its failure headers and the requeue endpoint.
- Hohpe and Woolf, EIP, "Guaranteed Delivery": persist messages so a broker or node failure loses nothing; queues are durable, messages persistent, publishes confirmed.
- Brooker, AWS Builders' Library, "Timeouts, retries, and backoff with jitter": retry with growing, capped waits. I applied growth and a cap everywhere and jitter only on infrastructure waits, which is listed as a gap.
- Nygard, Release It! 2nd ed., Stability Patterns, "Let It Crash": a process that hits an impossible state dies and is restarted clean, with state kept outside it. Workers keep no state of their own; the broker and database hold it.

## 5. Contracts first with schema validation

**Principle.** Every message and API shape is defined once, in code, before the services that use it, and both ends check it. A message that does not match is invalid and is separated at once from messages that are valid but failed.

**Where in ExamOS.**
- `packages/contracts/`: zod schemas for every event (`src/events/`), every job (`src/jobs.ts`), every API (`src/api/`), the envelope (`src/envelope.ts`), queue names and topology (`src/queues.ts`, `src/topology.ts`), the sheet file codec (`src/sheet-codec.ts`) and the snapshot format (`src/snapshot.ts`). A registry maps each event type and version to its schema (`src/registry.ts`).
- Producer side: `emit` checks the payload against the registered schema and `enqueue` checks it against `JOB_SCHEMAS[queue]`, throwing `PermanentError` on a mismatch (`packages/platform/src/outbox.ts`).
- Consumer side: `parseMessage` checks the envelope, then the payload against the job contract or the event schema; anything that fails is dead-lettered at once on attempt 1 and the handler never sees it (`packages/platform/src/bus/parse.ts`).
- Versioning: the version is in the envelope and in the routing key (`seat.assigned.v1`). Schemas are not strict, so consumers ignore unknown fields and an additive change needs no new version. An upcaster for `admitcard.issued` v1 to v2 is registered in `packages/contracts/src/events/admitcard.ts`.
- The runner parses simulator ledgers with the same contract schemas (`tools/runner/src/invariants/ledgers.ts`).

**Alternative considered.** Each service owning its own copy of the message types. I rejected it because copies drift silently. A schema registry service would also work, but it is one more thing to run for eight services in one repository. Strict schemas that reject unknown fields were rejected because they turn every additive change into a breaking one.

**Cost accepted.** One shared package couples the services' builds: a contract change touches every consumer, and the services must be released together when it does. Validation costs CPU on every publish and every delivery. Dual publishing of two versions during a migration is designed but not built yet (scenario 17 is roadmap).

**Checklist.** C4, C7, I1, I2, I3 (partly), I5, I6.

**What it caught.** Reading the ledgers through the contract schemas found that the runner counted refunds with status `succeeded` while the gateway contract says `completed`, so every real refund would have been ignored. The first full-stack run found that the runner sent a 7-character idempotency key where registration requires 8 to 100. A contract audit of every runner route against the built services found no other drift.

**Sources.**
- Hohpe and Woolf, EIP, "Canonical Data Model": one shared message model so each party maps to it once instead of to every other party.
- Young, "Versioning in an Event Sourced System", Ch 5 "Weak Schema" (tolerant readers make additive changes free), Ch 4 "Basic Type Based Versioning" (a breaking change is a new type, which here is a new version in the routing key) and Ch 3 "Why can't I update an event?" (stored events are never rewritten). Upcasting appears in that book only as a section of Ch 12, "Upcasting State", so I cite the idea, not a chapter.
- Kleppmann, DDIA, Ch 4 "Encoding and Evolution": old and new code run side by side, so encodings must stay compatible in both directions.
- OWASP ASVS 5.0, V2 "Validation and Business Logic": validate input at the trusted service layer by type and allow-list.

## 6. Determinism: pure allocation, input and result hashes

**Principle.** The controller must be able to run the allocation again and get the same result, and prove it. So allocation is a pure function of its input, and every run stores a hash of its input and a hash of its result.

**Where in ExamOS.**
- `services/allocation/src/domain/allocate.ts`: one pure function. Scribe candidates first, then ground floor, then everyone else; inside each group, rounds by preference, then application time, then candidate id; the preferred shift is a seeded hash of the candidate id; a final round gives leftover ground and scribe seats to unplaced general candidates (D-30). Text is compared by code unit, never by locale, and nothing reads the clock or `Math.random`. Input order does not matter because everything is sorted inside.
- `services/allocation/src/domain/compact.ts` and `hash.ts`: the same rule on typed arrays for 900,000 applicants, with the input and result hashes streamed (D-31).
- `services/allocation/src/usecases/run-full.ts`: a run stores `input_hash` and `result_hash`. A determinism guard fails the run with a critical alert if an earlier completed run with the same input hash produced a different result.
- `services/allocation/src/usecases/verify.ts`: recomputes in one `REPEATABLE READ` read-only transaction and answers `match` only when the hashes agree, the input hash equals the stored one, and the recomputed unplaced list equals the table.
- Elsewhere: the testkit PRNG (`packages/testkit/src/prng.ts`, mulberry32, choices seeded by what they are about rather than call order); simulators decide a random fault by a hash of the seed and the message reference; scanning and scoring compute the same sheet set hash with the same code-unit sort.

**Alternative considered.** An optimiser or solver that maximises preference satisfaction. I rejected it because its output is hard to explain to a candidate and hard to reproduce exactly. Iterating in database order was rejected because row order and collation are not stable across machines. A random tie-break was rejected because it defeats the rerun.

**Cost accepted.** The rule is greedy and mechanical, not globally optimal; a published rule anyone can follow matters more here than a slightly better total. Because the rule is a function of the whole input, a full rerun after new applicants arrive can move candidates who already have a seat; amendments that move only the affected candidates are roadmap.

**Checklist.** B1, A4, M2.

**Measured.** fast-check runs 1,000 random worlds per property, including shuffled input giving the same result and a differential test that the compact engine matches the earlier object engine's result and input hash exactly (`services/allocation/test/allocate.property.test.ts`). 900,000 applicants: identical rerun writes 0 rows and verify answers `match`.

**Sources.** The determinism rule and the hashes are my own design; I claim no published source for them. The check that derived output can be recomputed from its inputs and compared follows Kleppmann, DDIA, Ch 10 "Batch Processing" (derived data should be rebuildable from the record).

## 7. Invariants enforced in the database

**Principle.** Where a rule can be a constraint, it is one. Application code is the second guard, never the only one. A check-then-act in code can be beaten by two concurrent requests; a unique index cannot.

**Where in ExamOS.** The constraints, by service and invariant:

| Invariant | Constraint | File |
|---|---|---|
| INV1 | `uq_orders_purpose_ref`; `uq_attempts_one_pending` and `uq_attempts_one_succeeded` (partial unique per order); `uq_attempts_gateway_txn`; `uq_refunds_objection`; `uq_ledger_charge_attempt`, `uq_ledger_refund`; amount `>= 0` | `services/payments/src/db/schema.ts` |
| INV2 | `fk_assignments_seat` (the seat exists and is of the type the row claims); `uq_assignments_active_seat` (one active candidate per seat) | `services/allocation/src/db/schema.ts` |
| INV3 | `uq_assignments_active_candidate` (one active seat per candidate); `uq_assignments_candidate_version` | same |
| INV4 | `uq_sheets_sha256`; `uq_sheets_candidate_scoreable` (one scoreable sheet per candidate); `uq_batches_hub_ref`; scores keyed by sheet and key version with foreign keys to the response and the key; `ck_scores_counts` (correct + wrong + blank + dropped = 150) | `services/scanning/src/db/schema.ts`, `services/scoring/src/db/schema.ts` |
| INV4, INV5 | `uq_responses_active_candidate` (one active response per candidate); answers must match `^[A-D-]{150}$`; key items reference their key version; normalised marks reference the score they came from | `services/scoring/src/db/schema.ts` |
| INV8 | `uq_admit_cards_one_valid` (one valid card per candidate); `uq_admit_cards_candidate_version`; `uq_admit_cards_qr_token`; `uq_card_runs_one_running` | `services/admitcard/src/db/schema.ts` |

Status columns carry check constraints everywhere, so an impossible state cannot be written. Integration tests insert rows that break each constraint and expect the database to refuse (for example `services/scoring/test/constraints.int.test.ts`; the admitcard suite expects a second valid card and a duplicate version to be refused). Concurrent writers that must not interleave use row locks or advisory locks: the payment confirm path locks the order then the attempt; allocation runs and centre changes share one advisory lock; scanning takes a per-candidate advisory lock across ingest, attendance and review.

**Alternative considered.** Checks in application code alone ("count active seats, insert if below capacity"). I rejected it because it is exactly the race that overfilled centres last year.

**Cost accepted.** Every index is paid on every insert. On the 900,000-row allocation insert I kept only the seat foreign key and dropped the applicant and run foreign keys, which are bookkeeping that the self-check covers; that trade is written next to the constraint. A constraint error surfaces as a 500 or a retry unless the code maps it, so each expected conflict needs explicit handling.

**Checklist.** B1, B2, D3.

**Sources.**
- Kleppmann, DDIA, Ch 7 "Transactions": for check-then-act logic use a unique constraint or an explicit lock, not a read in application code, because snapshot isolation still allows write skew.
- Kleppmann, DDIA, Ch 12 "The Future of Data Systems": prefer constraints enforced at write time and still audit asynchronously. The constraints are the first half; the runner's outside checks (section 15) are the second.

## 8. Exact decimal arithmetic for normalisation

**Principle.** A published mark must be reproducible to the last digit by anyone with the inputs. Floating point cannot promise that, so marks are computed in exact decimals, with rounding rules written down once.

**Where in ExamOS.**
- `services/scoring/src/jobs/normalise.ts`: shift and overall means and standard deviations are computed in PostgreSQL `numeric`, rounded half away from zero to 6 places and stored as data (`numeric(12,6)`). The normalised mark is computed from the stored parameters only, with the numerator widened to `numeric(48,24)` first, one division, then one rounding to 2 places. A shift deviation of 0 gives the overall mean.
- In TypeScript a raw mark is an integer number of hundredths; there is no float on the path.
- The frozen recipe is shared in `packages/contracts/src/normalisation.ts`. The independent oracle in `packages/testkit/src/oracle.ts` and `decimal.ts` recomputes everything with BigInt (integer square root with guard digits, round-half-away-from-zero division) and imports no service code.
- A build reads its scores in one repeatable-read snapshot and fails with `SCORES_CHANGED` if a score drifted from the normalised marks (`services/scoring/src/usecases/entries.ts`).

**Alternative considered.** JavaScript numbers, or double precision in SQL. I rejected both because the same formula can round differently on two machines or after a refactor, and a one-hundredth difference changes a rank.

**Cost accepted.** Parameters are stored rounded to 6 places and marks are derived from the stored values, so a mark is reproducible rather than "infinitely precise"; the oracle accepts a difference of at most one unit in the 6th place for the parameters and requires the normalised mark to match exactly. The arithmetic lives in SQL, which is harder to read than code.

**Checklist.** B1, A4.

**Measured.** A one-off check on a development database compared 300 random populations: PostgreSQL's rounded mean and deviation equalled the BigInt oracle exactly in all 300, and 5,847 normalised marks matched with 0 mismatches. That script is not committed; the scoring integration suite repeats the comparison on every run (`services/scoring/test/pipeline.int.test.ts`).

**Sources.** The arithmetic rule is my own; no published source is claimed for it. The decision to check it with an independent recomputation follows Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect corrupt or wrong data early, by validation, before it reaches users. Making that validation an independent recomputation is my own choice.

## 9. Immutable approved snapshots and explained revisions

**Principle.** Once a result is approved it never changes. A correction is a new numbered revision with a reason, and every changed mark carries an explanation against the last approved revision.

**Where in ExamOS.**
- Revision build and approval: `services/scoring/src/usecases/revisions.ts` and `entries.ts`. A draft is diffed against the newest approved revision (stored as `base_revision`), not against the previous number. Approval answers 409 `REVISION_NOT_APPROVABLE` with blockers unless the revision is the next live draft, was diffed against the current last approved revision, and is on the latest key of every shift.
- A candidate new in a revision gets an explanation too ("first published mark"), so no entry is ever `changed` without one. A build that fails for good marks its revision `failed`, so it never blocks the next one.
- The approved revision is written once as an NDJSON snapshot, sorted by candidate id, to the `snapshots` bucket with its sha256 and count; `result.revision.approved` carries only the key, hash and count.
- The multi-step flow (rescore, normalise, build, approve) is tracked in `pipeline_runs` and `pipeline_steps`; a failed step retries, then shows as failed with an alert, and `POST /admin/pipeline/:id/retry` re-runs it. Every step is idempotent and nothing is public before approval, so no compensation is needed.
- Scoring's self-check (`services/scoring/src/invariants.ts`) requires consecutive numbers and an explanation for every changed entry. The runner keeps the hash of each snapshot at approval and checks later that it was not rewritten (`tools/runner/src/invariants/inv07.ts`, `snapshots.ts`).

**Alternative considered.** Updating marks in place with an audit log. I rejected it because the audit log becomes the only truth and the "current" table can be read half way through an update. Diffing each draft against revision N-1 was the first implementation; review showed that when N-1 was never approved, public history could show a changed mark with no explanation, so the base is now the last approved revision.

**Cost accepted.** A failed build keeps its number, so public revision numbers can have a gap after a failure (rare, and visible). A draft built before another approval must be rebuilt. Every revision's snapshot is kept in object storage.

**Checklist.** A4, A5, B4, B5, C9, H1.

**Sources.**
- Helland, "Data on the Outside versus Data on the Inside" (CIDR 2005; title verified through search): data shared outwards is immutable and versioned. An approved snapshot is outside data.
- Hohpe and Woolf, EIP, "Claim Check": put the large payload in a store and pass a reference; 900,000 result lines do not belong in an event.
- Hohpe and Woolf, EIP, "Process Manager" and Richardson, microservices.io, "Pattern: Saga": a multi-step flow keeps its state in one place and has a defined answer when a step fails. Mine needs no compensating steps because nothing is visible before approval.

## 10. Injectable clock

**Principle.** The publication minute, objection deadlines and payment reconciliation must be testable without waiting, on a running multi-process system. So business time comes from one clock that tests can move, and technical time (timeouts, sweepers, poll intervals) comes from a clock that never moves.

**Where in ExamOS.**
- `packages/platform/src/clock.ts`: `clock.now()` is the system time plus an offset. In controllable mode the offset is read from Redis every 250 ms and kept in memory if Redis is down; in system mode it is always 0. `clock.realNow()` never moves.
- `POST /control/clock` advances or sets the offset on any service, only when `CONTROL_API=on` (`packages/platform/src/http/control.ts`).
- Business time drives due rows polled against `clock.now()` (for example the payment reconciler's next check). Technical time drives the stale-job sweepers, poll intervals, HTTP and database timeouts. A sweeper on business time would re-enqueue every in-flight job the moment a test advanced the clock by an hour.
- `tools/scripts/check-clock.mjs`, run by `npm run check`, fails the build on any direct `Date.now()` or `new Date()` outside the clock module.

**Alternative considered.** Fake timers inside unit tests only. I rejected them because they cannot drive eight services and a broker. `setTimeout` for business delays was rejected because a restart loses it.

**Cost accepted.** In controllable mode two replicas can differ by up to about 250 ms right after a test moves the clock. The control API is a powerful test door and must be off in production. One race was real: a poll that read Redis before a reset could write the old offset back; it was found by the first platform integration run and fixed with a write counter (`clock.ts`, test `packages/platform/test/base/clock.test.ts`).

**Checklist.** J1, J2, E6 (technical deadlines stay real), M3.

**Sources.**
- Kleppmann, DDIA, Ch 8 "The Trouble with Distributed Systems": clocks drift and jump, so they must not order events across machines. The publish gate compares against one stored instant rather than a timer on each machine.
- Gabrielson, AWS Builders' Library, "Challenges with distributed systems": there is no shared clock and latency is unbounded, so every call must be designed as if it may be late.

## 11. Backpressure and bounded resources

**Principle.** Every queue, buffer, pool and heap has a limit, and what happens at the limit is decided in advance: wait on disk, refuse early with a signal to slow down, or fail one request. Nothing grows until the process dies.

**Where in ExamOS.**
- Prefetch per consumer: events 4 by default (`EVENTS_PREFETCH`, `packages/platform/src/config.ts`), admit card worker 4, ingest worker 8, scoring jobs 2, allocation jobs 1 (`docker-compose.yml`). Unconsumed messages wait on disk in durable queues.
- Priorities: `admitcard.generate` and `scoring.jobs` are declared with `x-max-priority: 10` (`packages/contracts/src/queues.ts`); bulk card jobs use 1, so an urgent job waits behind at most the prefetched ones. The relay publishes urgent rows first (section 2).
- Memory: every Node process runs with `--max-old-space-size=160`. The allocation engine reads applicants in key-ordered batches of 10,000 into typed arrays and streams its hashes, diff and inserts, so 900,000 applicants fit with a peak of 118 MB (D-31).
- Connections: one pool of at most 5 per process (`DB_POOL_MAX`), about 115 connections against PostgreSQL's 300.
- Request size: JSON bodies 1 MB by default (8 MB for hub manifests), sheet files at most 8 MiB (`MAX_SHEET_BYTES`), photos capped in registration.
- Upload shedding: when more than `INGEST_BACKLOG_LIMIT` (5,000) stored sheets wait to be read, the upload route answers 503 `INGEST_BUSY` with `Retry-After` (`services/scanning/src/usecases/upload-sheet.ts`, `routes/hub.ts`); the hub simulator honours it and logs a `retry` line.
- Edge limits: nginx limits login and public lookup to 10 requests per second per address with a burst of 20, answering 429 `RATE_LIMITED` with `Retry-After: 1` (`infra/nginx/default.conf.template`). Registration counts failed logins per id (5 in 15 minutes) and per address (30).
- A critical lane `lookup.critical` is declared for `result.revision.approved`, `admitcard.invalidated`, `centre.cancelled` and `selection.changed`, so those never queue behind bulk projection work (`packages/contracts/src/topology.ts`); the lookup projector consumes both queues (`services/lookup/src/projector.ts`, prefetch 20), in its own container so projection never competes with reads.

**Alternative considered.** A bigger heap for allocation (for example 1.5 GB). I rejected it because it would only hide the problem on a reviewer's machine if that machine had the memory, and the earlier object engine ran out of heap at 900,000 and crash-looped until the job was dead-lettered. Unlimited prefetch was rejected because a killed worker would take hundreds of in-flight messages with it and a slow consumer would hold memory instead of the broker holding disk.

**Cost accepted.** The compact allocation engine is harder to read than the object version, which I keep as a reference and test against. Low prefetch caps throughput per worker; scaling is by `--scale`, not by bigger batches. A per-address limit punishes many users behind one address. Lookup is built but does not refuse excess work early with its own 503 and `Retry-After`; the nginx per-address limit is the only shed in front of it. The shared SMS rate limiter is built on the notifications branch, which is not merged yet.

**Checklist.** F1, F2 (uploads and edge only), F5, G1, G3, G4, L3, N1.

**Sources.**
- Nygard, Release It! 2nd ed., Stability Patterns, "Create Back Pressure" and "Shed Load": slow or refuse producers when consumers are saturated; "Steady State": a long-running process must not accumulate memory without bound.
- Yanacek, AWS Builders' Library, "Using load shedding to avoid overload": refuse excess work early so the accepted work still finishes. "Avoiding insurmountable queue backlogs": bound and prioritise queues so a backlog can drain.
- Google, Site Reliability Engineering, Ch 21 "Handling Overload" (per-client limits and criticality) and Ch 22 "Addressing Cascading Failures", section "Queue Management".
- OWASP API Security Top 10 2023, "API4:2023 Unrestricted Resource Consumption": limit rate, size and concurrency per caller.

## 12. Failure isolation and timeouts

**Principle.** A slow or dead dependency must not take its caller down. Every outbound call has a timeout, a timeout means "unknown" rather than "failed", and work is split so one failing part cannot stop the rest.

**Where in ExamOS.**
- Database: connect timeout 5 s, statement timeout 30 s, idle-in-transaction timeout 60 s on every pool (`packages/platform/src/config.ts`, `db.ts`). A bulk job that legitimately runs longer sets `SET LOCAL statement_timeout` in its own transaction.
- Object storage: connect timeout 3 s and a 30 s socket idle limit, so a long upload that keeps moving is not cut (`packages/platform/src/storage.ts`).
- Payment gateway: every call is bounded by `AbortSignal.timeout` (3 s by default), and a timeout, network error or 5xx is the outcome `unknown`, never `failed` (`services/payments/src/gateway-client.ts`). The attempt stays pending and the reconciler asks the gateway with jittered back-off.
- Processes: APIs and workers are separate compose services, so a crashing worker does not take the API down, and each worker kind scales on its own. Each service has its own database login, so one service's runaway query is bounded by its own pool.
- Stale work is recovered on real time: the admit card sweeper resends a job only when queue, outbox and progress agree it was lost (`services/admitcard/src/sweeper.ts`); the allocation sweeper fails a run stuck in `running` longer than twice the transaction limit, and only if its row can be locked with `SKIP LOCKED`, so a live run is never swept (`services/allocation/src/usecases/sweep-runs.ts`); scoring fails a chunk swept more than 5 times and a step that waits too long, each with an alert (`services/scoring/src/jobs/sweeper.ts`).
- Poison isolation runs a suspect message alone (section 4).

**Alternative considered.** Library defaults, which for most HTTP and database clients mean no timeout at all. A circuit breaker library on every dependency was considered and deferred: for the gateway, the timeout plus the reconciler already turns a dead gateway into pending attempts that settle later, and a breaker's value is highest on the SMS and WhatsApp vendor calls (the unmerged notifications branch pauses a worker after repeated vendor failures).

**Cost accepted.** There is no circuit breaker yet, so a dead gateway is still called on every new payment (each call bounded by 3 s). One PostgreSQL instance and one broker are shared failure domains; the design isolates logically, not physically. Deadlines are not propagated from caller to callee.

**Checklist.** E1, E7 (open), G3, N4, B5.

**Sources.**
- Nygard, Release It! 2nd ed., Stability Patterns, "Timeouts" (bound every wait, so a hung dependency cannot hold the caller), "Bulkheads" (separate pools and processes so one failure stays contained) and "Circuit Breaker" (the deferred part).
- Brooker, AWS Builders' Library, "Timeouts, retries, and backoff with jitter": bound each call with a timeout and retry with capped, jittered back-off, which is the reconciler's schedule. Reading a timed-out payment as "unknown" rather than "failed" is my own rule (R-FI3 in [solution.md](solution.md)).
- Kleppmann, DDIA, Ch 8 "The Trouble with Distributed Systems": a node cannot tell a slow peer from a dead one, only suspect it, so timeouts are unavoidable.

## 13. Observability and self-checks

**Principle.** When something goes wrong I must be able to follow one cause through every service, see where work is piling up, and ask each service whether its own invariants hold, without a debugger.

**Where in ExamOS.**
- Correlation: an HTTP request gets `x-trace-id` (generated if absent), kept in `AsyncLocalStorage` (`packages/platform/src/trace.ts`). Logs, outbox rows, published envelopes and jobs carry it; a consumer restores it from the envelope. `GET /ops/trace/:traceId` returns a service's outbox and inbox rows for that id, and `runner trace <id>` merges them into one timeline (`tools/runner/src/trace.ts`).
- Logs (pino JSON to stdout, `packages/platform/src/logger.ts`): one line per HTTP request with route pattern, status and duration (never the path, query or body, because paths can carry QR tokens), and one line per delivered message with queue, type, event id, outcome (`applied`, `duplicate`, `retry`, `infra-retry`, `redelivered`, `dead-letter`, `requeued`), attempt and duration. Log lines carry ids only.
- Backlog: `GET /ops/queues` returns queue depths and the service's unpublished outbox count and oldest age. The relay sets the AMQP timestamp so message age can be measured.
- Self-checks: every service exposes `GET /ops/invariants`, computed with SQL on its own database, returning `{ id, name, ok, checked, violations, sample }` (`packages/platform/src/invariants.ts` and `services/<service>/src/invariants.ts`). Dead letters and stuck steps raise `ops.alert` events.
- All `/ops` routes require the controller role.

**Alternative considered.** A tracing backend (OpenTelemetry with a collector and a viewer). I rejected it for this version because the outbox and inbox already record every hop with its trace id, and an extra stack would be one more thing to run on an 8 GB budget.

**Cost accepted.** There are no metrics or dashboards yet: latency, traffic, errors and saturation exist only as log lines and queue depths, and there are no SLO-based alerts. The lookup projector stores every `ops.alert` event and the controller console lists them (`GET /admin/alerts` in lookup), but nothing pages a person. A self-check is the service marking its own homework, so the runner never accepts it as proof on its own (section 15).

**Checklist.** C10, K3, K4, F4 (partly), K1 and K2 (open).

**Sources.**
- Hohpe and Woolf, EIP, "Correlation Identifier": carry an id so retries, replies and traces can be matched to the cause.
- Google, Site Reliability Engineering, Ch 6 "Monitoring Distributed Systems", section "The Four Golden Signals": latency, traffic, errors and saturation. The request and message log lines and the queue depths cover them in raw form; metrics are the gap.
- The Twelve-Factor App, XI "Logs": logs are an event stream to standard output and the platform routes them.

## 14. Security

**Principle.** Deny by default, enforce on the server, return as little as possible, and treat everything that arrives from outside (callbacks, uploads, tokens) as untrusted until proven otherwise.

**Where in ExamOS.**
- Object-level authorisation: every candidate query filters by the token's subject, and an object that is not the caller's answers 404, never 403, so existence is not leaked. Example: `GET /orders/:orderId` adds `candidate_id = token.sub` to the query for the candidate role (`services/payments/src/routes/orders.ts`).
- Function-level authorisation: routes mount `requireRole(...)` or `requireApiKey(...)` (`packages/platform/src/http/auth.ts`); the few deliberately public routes are health, login, the application form, the HMAC-authenticated gateway callback, the QR check, the public result lookup (candidate id and date of birth, limited to 5 failures per id) and lookup's invariant summary (counts and verdicts only, `GET /public/invariants`). `/ops` needs the controller role, and `/control` exists only with `CONTROL_API=on`.
- Callbacks: the gateway callback is verified with HMAC-SHA256 over the exact raw bytes (kept as `req.rawBody` by `packages/platform/src/http/app.ts`) and compared with `timingSafeEqual` (`services/payments/src/routes/gateway.ts`). Amount and order are checked again in the confirm function; a mismatch becomes a discrepancy record, not a payment.
- Least data: responses are built from explicit field lists (for example `viewsFor` in `services/payments/src/routes/orders.ts`). The public QR check returns validity, card version, candidate id, a masked name, centre, shift and seat, and nothing else (`services/admitcard/src/routes/public.ts`). Object storage is never public; the runner's probe checks that an anonymous read is refused.
- Logs: ids only. Drizzle query parameters are cut from error reasons and the 500 log line; request logs use the route pattern.
- Login: staff passwords are hashed with scrypt; candidate id and date of birth are compared in constant time (`services/registration/src/`). Failed logins are counted per id (5 in 15 minutes) and per address (30), and a spread across 20 or more ids raises an alert (`services/registration/src/auth/login-limiter.ts`); nginx adds 10 requests per second per address on the login route.
- Secrets: every secret comes from the environment; the values in compose are demo values named `dev-only-...`.

**Alternative considered.** Answering 403 for another candidate's object, which tells an attacker that the id exists. Verifying the callback signature over `JSON.stringify(req.body)`, which fails as soon as the sender's bytes differ from the re-serialised form. Both rejected.

**Cost accepted.** Candidate authentication by id and date of birth is weak by the brief's design, so the limiter carries real weight; today it reads its counters before counting a failure, so a parallel burst can get more than 5 guesses (the nginx limit bounds it at the edge; an atomic count-then-compare is the fix). The callback signature carries no timestamp, so a captured callback can be replayed; a valid replay is absorbed by the dedupe row, a mismatching one adds a discrepancy row. The hub and centre API keys are not bound to one hub or centre. `POST /applications` is public and only edge-limited. The scenario runner holds the development signing secret and mints its own tokens, which is acceptable for a test harness only.

**Checklist.** L1, L2, L3 (partly), L4 (partly), L5, L6 (partly).

**Sources.**
- OWASP API Security Top 10 2023, "API1:2023 Broken Object Level Authorization" (check ownership of every object id on the server), "API5:2023 Broken Function Level Authorization" (role checks on every function), "API3:2023 Broken Object Property Level Authorization" (explicit response fields), "API4:2023 Unrestricted Resource Consumption" (rate limits) and "API10:2023 Unsafe Consumption of APIs" (treat third-party callbacks as untrusted input and verify their signatures).
- OWASP ASVS 5.0, V8 "Authorization" (server-side, deny by default), V14 "Data Protection" (minimise what is stored and returned) and V16 "Security Logging and Error Handling" (no secrets or personal data in logs).

## 15. Testing by fault injection with outside evidence

**Principle.** A guarantee is only as good as the attack it survived. So each guarantee is attacked on purpose (slow, hung, duplicated, killed, corrupt), and the verdict comes from evidence the service under test does not control.

**Where in ExamOS.**
- Simulators with fault switches and their own ledgers: the payment gateway (`simulators/src/gateway.ts`: `timeoutNext`, `callbackCopies`, `callbackDelaysMs`, `statusQuery` truth, pending or wrong, `declineNext`, `failRate`, `refundTimeoutNext`, `down`) and the scanning hub (`simulators/src/hub.ts`: break mid-batch, truncate a file, send a batch twice, corrupt and unreadable sheets, honour 503). Each keeps a ledger of what really happened.
- Crash points: `crashPoint(name)` in `packages/platform/src/faults.ts` kills the process with `SIGKILL` at a named spot (for example `admitcard.after_upload`, between the PDF upload and the database commit).
- Real kills: `tools/runner/src/chaos.ts` kills, stops and restarts single containers through the Docker socket.
- The runner (`tools/runner/`) seeds a world from a seed, acts, injects faults, waits for quiet queues and empty outboxes, then judges every invariant from outside sources: `simulator-ledger`, `public-api` (export endpoints), `runner-oracle` (its own recomputation, including the BigInt marks oracle from `packages/testkit`) and `object-store`. A service self-check can make an invariant FAIL but never PASS on its own (`tools/runner/src/invariants/types.ts`).
- Each outside check has a test that breaks the data on purpose and expects FAIL (`tools/runner/test/outside-checks.test.ts`, `wave1-checks.test.ts`, `fix-runner.test.ts`).
- Details, rules and results: [TESTING.md](TESTING.md).

**Alternative considered.** Happy-path mocks and each service's own checks. I rejected them because a service that is wrong can also be wrong about itself, and a mock that always answers promptly never exercises a timeout.

**Cost accepted.** Scenarios are slow: scenario 1 takes about 105 s, and scenario 2 needs about 10 minutes to register 20,000 applicants through the real path before allocation even starts. The exact moment of a real container kill is not deterministic; the assertions (no gaps, no duplicates) are, and crash points give exact interleavings. The runner is a harness with privileges a client would never have (it mints tokens and resets services). The SMS to WhatsApp fallback is exercised only by the notifications integration suite on its unmerged branch; no runner scenario covers it yet.

**Checklist.** M1, M2, M3; M5 and M6 (roadmap).

**Sources.**
- Nygard, Release It! 2nd ed., Stability Patterns, "Test Harnesses": test against a stand-in that misbehaves the way real dependencies do (slow, hung, garbage, connection reset), not a polite mock.
- Kleppmann, DDIA, Ch 12 "The Future of Data Systems": enforce constraints at write time and still audit with separate integrity checks.
- Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect lost or corrupted data early with independent validation.

---

## Gaps against the checklist, ranked

What the design does not meet yet, most harmful first. Each is in the README's open issues or roadmap.

1. **B1, J4 (INV4).** Intake close runs its blocker checks as separate statements under read committed, and a sheet held as absent is not released when attendance is corrected to present. Either can leave a present candidate unscored.
2. **C5, B4 (INV8).** An admit card job that fails for good has no terminal state, so the run never completes and the one-running-run index blocks later runs.
3. **L3, B2.** The login limiter is check-then-act; a parallel burst gets more than 5 guesses at a date of birth.
4. **N1, B1 (INV1 evidence).** The payments summary casts the ledger total to `int` and overflows above about 42,950 paid fees.
5. **L4.** No signed timestamp on gateway callbacks, so no replay window.
6. **A5, B5 (INV3, INV8).** A full allocation rerun on changed input can move seated candidates, and a candidate who becomes unplaced gets no event. Amendments are the fix.
7. **F2, H2.** Lookup is built (read model fed by events and rebuildable from its own event log, read-time gate, revision-numbered cache keys, separate projector and critical lane), but it does not refuse excess work early with its own 503 and `Retry-After`, and the lag of its read model behind an invalidation is not measured.
8. **E7.** No circuit breaker on the gateway (a simple breaker for the SMS and WhatsApp vendors is on the unmerged notifications branch).
9. **K1, K2, K6.** No metrics, SLOs or alert runbooks beyond the alert table in `solution.md`.
10. **E3.** No jitter on the ordinary retry tiers.
11. **N3, D5.** No retention job for outbox, inbox and dead letters.
12. **B7, M4, M5.** No stated and tested recovery point and time, no restore drill, no load test to the breaking point.

## Sources

Every entry was checked on 6 Dec 2026 against its source page or contents page. Principles above are my own summaries.

- Richardson, C., microservices.io: "Pattern: Database per service", "Pattern: Transactional outbox", "Pattern: Polling publisher", "Pattern: Transaction log tailing", "Pattern: Idempotent Consumer", "Pattern: Saga". https://microservices.io/patterns/
- Hohpe, G. and Woolf, B., Enterprise Integration Patterns (Addison-Wesley, 2003), pattern pages: "Idempotent Receiver", "Dead Letter Channel", "Guaranteed Delivery", "Canonical Data Model", "Claim Check", "Process Manager", "Correlation Identifier". https://www.enterpriseintegrationpatterns.com/patterns/messaging/
- Kleppmann, M., Designing Data-Intensive Applications, 1st ed. (O'Reilly, 2017). Chapters cited: 4 "Encoding and Evolution", 7 "Transactions", 8 "The Trouble with Distributed Systems", 9 "Consistency and Consensus", 10 "Batch Processing", 11 "Stream Processing", 12 "The Future of Data Systems". In the 2nd edition (Kleppmann and Riccomini, 2026) the same titles are chapters 5, 8, 9, 10, 11 and 12; the 1st edition's chapter 12 material sits in the 2nd edition's chapter 13 "A Philosophy of Streaming Systems". Chapter titles were confirmed on secondary pages; I cite chapters, not sections.
- Nygard, M., Release It! 2nd ed. (Pragmatic Bookshelf, 2018), Stability Patterns: "Timeouts", "Circuit Breaker", "Bulkheads", "Steady State", "Let It Crash", "Test Harnesses", "Shed Load", "Create Back Pressure". https://pragprog.com/titles/mnee2/release-it-second-edition/
- Beyer, B. et al. (eds), Site Reliability Engineering (O'Reilly): Ch 6 "Monitoring Distributed Systems" (section "The Four Golden Signals"), Ch 21 "Handling Overload", Ch 22 "Addressing Cascading Failures" (section "Queue Management"), Ch 26 "Data Integrity: What You Read Is What You Wrote". https://sre.google/sre-book/table-of-contents/
- AWS Builders' Library: Brooker, "Timeouts, retries, and backoff with jitter"; Featonby, "Making retries safe with idempotent APIs"; Yanacek, "Using load shedding to avoid overload" and "Avoiding insurmountable queue backlogs"; Gabrielson, "Challenges with distributed systems". https://aws.amazon.com/builders-library/
- Young, G., Versioning in an Event Sourced System (Leanpub, updated 2017): Ch 3 "Why can't I update an event?", Ch 4 "Basic Type Based Versioning", Ch 5 "Weak Schema", Ch 12 "Versioning Process Managers" (section "Upcasting State"). https://leanpub.com/esversioning
- Helland, P.: "Life beyond Distributed Transactions: an Apostate's Opinion" (CIDR 2007; ACM Queue 14(5), 2016), https://queue.acm.org/detail.cfm?id=3025012 ; "Idempotence Is Not a Medical Condition" (ACM Queue 10(4), 2012), https://queue.acm.org/detail.cfm?id=2187821 ; "Data on the Outside versus Data on the Inside" (CIDR 2005, title and venue verified through search).
- OWASP API Security Top 10 2023: API1, API3, API4, API5, API10. https://owasp.org/API-Security/editions/2023/en/0x11-t10/
- OWASP ASVS 5.0.0 (May 2025): V2 "Validation and Business Logic", V8 "Authorization", V14 "Data Protection", V16 "Security Logging and Error Handling" (chapter names from the official repository). https://github.com/OWASP/ASVS
- Wiggins, A., The Twelve-Factor App: XI "Logs". https://12factor.net/
