# Decision records

These are the calls I made while building ExamOS, and why. Each record says what I chose, what I rejected and why, the cost I accepted, and what of it is built today. Each ends with a "Grounded in" line: the published source, its exact chapter or article title, the idea I took from it, and why it fits here. Ideas are summarised in my own words. I cite only sources whose titles I checked on the source page or contents page; where a rule is my own, I say so instead of borrowing an authority.

Designing Data-Intensive Applications (DDIA) is cited by 1st edition (2017) chapter; the 2nd edition numbers are listed under Sources in [DESIGN.md](DESIGN.md#sources). Enterprise Integration Patterns (EIP) and Release It! are cited by pattern or section name, because their pages give no chapter numbers.

A record states a decision, not a test result. What passes today is in [TESTING.md](TESTING.md) and the README's status section.

Index: D-01 broker, D-02 outbox and inbox, D-03 read-time publish gate, D-04 claim-check snapshots, D-05 one image run with tsx, D-06 one PostgreSQL instance and the connection budget, D-07 controllable clock, D-08 SeaweedFS as the S3 store, D-09 payment attempts, D-10 simulated sheet reader, D-11 no deployment, D-12 versioned events, D-13 completeness gate and revision pipeline, D-14 priorities and back-pressure, D-15 deterministic allocation, D-16 simulators and outside evidence, D-17 authorisation and data minimisation, D-30 leftover accessible seats, D-31 allocation inside the heap cap. Ids D-18 to D-29 were reserved for parallel work and are not used.

## D-01 RabbitMQ as the one broker

I chose one RabbitMQ broker for both events and work queues. Events go through a topic exchange with one durable queue per consuming service. Jobs go through a direct exchange to work queues with per-message acknowledgement, priorities, prefetch, delayed retry through TTL wait queues and dead-letter queues. Redis stays a cache, a rate limiter and the home of the test clock offset.

Why: every behaviour the brief asks of the messaging layer maps to a broker feature I do not have to build: fan-out to several services, redelivery of a killed worker's unacknowledged jobs to another copy, priorities so urgent work skips a bulk run, back-pressure by prefetch, dead letters, durable queues with publisher confirms. A cache is allowed to lose data and evict keys; a broker is not.

I rejected Redis Streams with BullMQ: two mechanisms instead of one, durability tied to fsync settings, and the cache and the broker would share one failure and one eviction policy. I rejected Kafka or Redpanda: a replayable log is strong at 9 lakh scale, but per-message retry, priorities and delayed redelivery would all be hand-built, and it is heavier to run and to explain. The replay a log would give me comes from the outbox tables, which I keep for the whole exam cycle.

Cost I accepted: no log replay from the broker itself, and one more container than a Redis-only design.

Grounded in: Hohpe and Woolf, EIP, "Guaranteed Delivery": persist messages so a broker or node failure loses nothing, which is why queues are durable and publishes are confirmed; "Competing Consumers": several consumers on one channel share the load, which is why each worker kind scales with `--scale`; "Dead Letter Channel": messages that cannot be processed go to a separate channel for inspection and replay, which is the `.dlq` queue with failure headers. Kleppmann, DDIA, Ch 9 "Consistency and Consensus": two-phase commit across different systems blocks and is fragile, so I pair a broker with an outbox instead. These fit because the brief asks for workers that retry with back-off and somewhere for messages that keep failing to go.

## D-02 Transactional outbox and inbox

I chose an `outbox` table in every service database. A state change and the events or jobs it causes are inserted in one transaction. A relay, running in every process of the service, locks up to 200 unpublished rows with `FOR UPDATE SKIP LOCKED`, publishes them with publisher confirms, and marks only the confirmed rows. It publishes urgent rows first (`coalesce(priority, 5) DESC, seq`), so an event never waits behind a bulk run of jobs. Every consuming database has an `inbox(consumer, event_id)` table; `handleOnce` inserts the inbox row and applies the effects in one transaction, and the message is acknowledged after the commit. Jobs are idempotent by natural key (`ON CONFLICT DO NOTHING`). Outbox rows are not deleted during the exam cycle.

Why: the brief says a service's state and the events it announces must never disagree, even if it crashes between the two, and that consumers must cope with duplicates. A crash after publish and before marking publishes the row again; the inbox makes that harmless. A crash after commit and before the acknowledgement redelivers; the inbox skips it.

I rejected publishing straight to the broker after the commit, because that is a dual write and can lose the event. I rejected change data capture for now: it is the right relay at larger volume, but it is one more component to run here, so I name it as the growth path.

Cost I accepted: polling latency and load on every database, no global order when several relays run (consumers must not rely on order), and tables that grow until a retention job exists (not built).

Built today: all of it, in `packages/platform/src/outbox.ts`, `relay.ts` and `inbox.ts`, with integration tests that kill the relay mid-batch and restart the broker twice during publishing.

Grounded in: Richardson, microservices.io, "Pattern: Transactional outbox": write the state change and the message in one local transaction and publish afterwards, so there is no dual write; "Pattern: Polling publisher": relay by polling the table, which is what I run; "Pattern: Idempotent Consumer": record processed message ids with the effect. Hohpe and Woolf, EIP, "Idempotent Receiver": a receiver must tolerate duplicates. Kleppmann, DDIA, Ch 11 "Stream Processing": exactly-once effects come from at-least-once delivery plus idempotent processing. Helland, "Idempotence Is Not a Medical Condition": at-least-once messaging forces idempotent handlers. This fits because the outbox and inbox together give "never disagree" and "cope with twice" with ordinary SQL.

## D-03 Visibility of a result is decided at read time

I chose to approve a result revision with a stored `publishAt` instead of scheduling a publish job. Nothing happens at that minute. Every lookup compares `publishAt` with the clock at read time, before any cache is read, and cache keys contain the revision number. The snapshot must be loaded into the read model at least 60 seconds before `publishAt`. Scoring has no candidate route that returns marks, so lookup is the only door.

Why: a publish job can run late or stop half way, and replicas can flip at different moments. A pure comparison against one stored instant has neither failure, and no replica can show a result before another.

I rejected a scheduled job that flips a flag at the minute, for the reasons above.

Cost I accepted: every read pays the comparison, and the read model must hold the revision before it is visible, which is why loading has a 60 second lead and an alert (`REVISION_NOT_LOADED`) is planned.

Built today: scoring stores `publishAt` at approval and refuses one less than 60 seconds ahead (`PUBLISH_TOO_SOON`); scoring's marks routes are staff only. Lookup holds the gate: a revision is visible only when its snapshot is loaded and `publishAt` has passed (`services/lookup/src/domain/gate.ts`), and result cache keys carry the revision number. Its integration suite loads 1,000 results ahead of the minute, finds nothing visible on any route for 1,000 correct pairs before it, and everything after it. The `REVISION_NOT_LOADED` alert is not built.

Grounded in: Richardson, microservices.io, "Pattern: Command Query Responsibility Segregation (CQRS)": a separate read model kept up to date by events, which is what lets lookup stay up with scoring stopped. Helland, "Data on the Outside versus Data on the Inside" (CIDR 2005; title verified through search): data shared outwards is immutable and versioned, which is why a revision never changes after approval. Kleppmann, DDIA, Ch 8 "The Trouble with Distributed Systems": do not rely on clocks across machines agreeing, so the gate compares against a stored instant instead of waiting for a timer on each machine. This fits invariant 6 and the brief's "exactly the minute, for everyone at once".

## D-04 Claim-check snapshots in object storage

I chose that, when scoring builds a revision, it writes one NDJSON snapshot (sorted by candidate id) to object storage with a sha256 and a count, and `result.revision.approved` carries only the object key, hash and count. Lookup streams the file, checks its sha256 and entry count, and loads it in batches inside one transaction, so a mismatch rolls back and nothing is half loaded.

Why: 9 lakh result lines do not belong in an event. A reference plus a hash keeps events small, lets a read model be rebuilt from history, and gives a rebuild check something exact to compare against.

I rejected putting the result lines in events, or having lookup query scoring's database, which would break D-06.

Cost I accepted: two stores must agree (the event and the file), so the reader must verify the hash and refuse a mismatch.

Built today: the snapshot, its hash and the claim-check event in scoring (`services/scoring/src/usecases/revisions.ts`); the runner records each snapshot's hash at approval and checks later that it was not rewritten. Lookup loads the snapshot (`services/lookup/src/projection/snapshot.ts`), and a rebuild of lookup from its own event log gives identical table hashes (`POST /admin/rebuild`, covered by the lookup integration suite). A rebuild scenario in the runner is roadmap.

Grounded in: Hohpe and Woolf, EIP, "Claim Check": store the large payload elsewhere and pass a reference, which is exactly the event plus snapshot arrangement. Kleppmann, DDIA, Ch 10 "Batch Processing": derived data should be rebuildable from the record, and the rebuild should be tested. This fits because lookup and notifications both need the full list but only scoring owns it.

## D-05 One image, many commands, run with tsx

I chose one `node:24-slim` image for every Node process (services, workers, simulators, tools), each with a different command, running TypeScript through `tsx` with no build step. During development, services ran on the host against one shared infrastructure stack, each development slot with its own databases, virtual host, Redis index and bucket prefix; containers are built for acceptance.

Why: one image means one build and one thing to explain, and with no compile step the code a reviewer reads is the code that runs. All configuration comes from environment variables with defaults in compose, so the same image runs anywhere.

I rejected one image per service (eight builds on an 8 GB machine with no benefit at this size) and a compiled output directory (a second artefact that can drift from the source).

Cost I accepted: a larger image than a per-service build (641 MB) and `tsx` start-up cost on every process.

Grounded in: The Twelve-Factor App, III "Config" and IV "Backing services": configuration lives in the environment and backing services are swapped by configuration; VI "Processes": processes are stateless. Google, Site Reliability Engineering, Ch 9 "Simplicity": every added component is something more that can fail. This fits because the platform has eight services and the people who must run and defend it are few.

## D-06 One PostgreSQL instance, a database and login per service

I chose one PostgreSQL 17 instance holding one database per service, each reached with its own login that has rights on that database only (`infra/postgres/init.sql`). No service reads another's database; facts move by events and are kept as small local projections. Every Node process uses one pool of at most 5 connections (`DB_POOL_MAX`); about 23 Node processes use about 115 of the 300 allowed connections. A second pool or a stray client is not allowed.

Why: logical isolation is what the brief asks ("no service reads another's database") and it is cheap to run on one machine. The connection budget is explicit because a default pool of 10 times 23 processes would pass the server limit under load.

I rejected a server per service (the right production deployment, listed as not built) and a shared schema (it breaks the ownership rule).

Cost I accepted: one instance is a shared failure domain and a shared resource; a pool of 5 caps each process's database concurrency (scenario 2 showed registration's event consumer at about 40 events per second on the laptop, about 8 while applications are being written).

Grounded in: Richardson, microservices.io, "Pattern: Database per service": each service owns its data and others use its events or its API. Helland, "Life beyond Distributed Transactions: an Apostate's Opinion": scale with small entities, local transactions and messages between them. This fits because each ExamOS service has a different owner, lifecycle and external party.

## D-07 A controllable clock with business and technical time apart

I chose `clock.now()` as the system time plus an offset read from a Redis key every 250 ms (kept in memory if Redis is down). `POST /control/clock` advances or sets it, only when `CONTROL_API=on`. Business time (publish minute, objection deadline, payment reconciliation back-off, event `occurredAt`) uses `clock.now()`, with due rows polled against it. Technical time (stale-job sweepers, poll intervals, HTTP and database timeouts, rate-limit windows) uses `clock.realNow()`, which never moves. A lint script bans direct `Date.now()` or `new Date()` outside the clock module.

Why: the brief says the publication minute and deadlines must be testable without waiting. A sweeper on business time would re-enqueue every in-flight job the moment a scenario advanced the clock by an hour.

I rejected fake timers inside tests only (they cannot drive a running multi-process system) and `setTimeout` for business delays (lost on restart).

Cost I accepted: replicas can disagree by up to about 250 ms right after a test moves the clock; the control API is a powerful door that must stay off in production. One real race (a stale poll writing an old offset back after a reset) was found by the first platform integration run and fixed with a write counter.

Grounded in: Kleppmann, DDIA, Ch 8 "The Trouble with Distributed Systems": clocks drift and jump, so use them with care and prefer versions for ordering. Gabrielson, AWS Builders' Library, "Challenges with distributed systems": there is no shared clock and latency is unbounded, so every call must be designed as if it may be late. Brooker, AWS Builders' Library, "Timeouts, retries, and backoff with jitter": bound every call with a timeout and back off between retries; keeping those on the clock that never moves is my own rule. This fits because the same code must run under a controllable clock in tests and the system clock in production.

## D-08 SeaweedFS as the S3-compatible store

I chose SeaweedFS with its S3 gateway, used through the AWS SDK v3 S3 client with path-style addressing and a key from the environment. Buckets: `photos`, `admit-cards`, `sheets`, `snapshots`. Sheets are content-addressed (`sheets/<sha256>`).

Why: MinIO stopped shipping community images (pulls of the latest and of a pinned release failed on both registries when I checked on 5 Dec 2026). The code uses only the S3 API, so any S3 store (AWS S3, Cloudflare R2, MinIO) is a configuration change, not a code change. Object storage is never public; downloads go through a service after an authorisation check.

I rejected keeping files in PostgreSQL (database bloat and backups that grow with images) and a local file system volume (not shareable across worker copies, not S3).

Cost I accepted: a less common store, so I depend on its S3 compatibility; one compatibility detail (whether it honours conditional puts) is untested, so two identical uploads of the same bytes both write the same object.

Grounded in: The Twelve-Factor App, IV "Backing services": a backing service is an attached resource, swappable by configuration. Hohpe and Woolf, EIP, "Claim Check": files such as sheets and admit cards live in a store, and events carry keys and hashes. This fits the brief's "any S3-compatible store that runs locally".

## D-09 Payment attempts with the attempt id as idempotency key

I chose orders that are unique per purpose and reference (one fee order per application, one per objection), each with attempts. The attempt id is the idempotency key sent to the gateway. A retry after a timeout reuses the pending attempt. A new attempt is allowed only when the gateway's status query has confirmed that every earlier attempt failed, never after a timeout. At most one attempt per order can be `succeeded` and one `pending` (partial unique indexes). A callback and the status reconciler go through one confirm function. A timeout means unknown, not failed. Success is sticky: a later contradiction creates a discrepancy record and the candidate stays confirmed. A second gateway success is marked `surplus` and refunded automatically. Refunds are one row per objection, sent with the refund id as key. Money is integer paise and every change is appended to a ledger.

Why: with the order reference as the only key, an applicant whose card was declined could never pay again. With attempts, "charged once" means at most one settled charge per order, and the database enforces it.

I rejected the order id as the gateway key (blocks a declined applicant) and "timeout means failed, try again" (charges twice when the first call did go through).

Cost I accepted: a more complex state machine (covered by 355 unit tests, including every arrival order of callback, duplicate callback and status query), and a window where a confirmed applicant can owe money if the gateway later contradicts itself (finance reviews the discrepancy; wrongly excluding a paid applicant cannot be undone, wrongly admitting an unpaid one costs one fee).

Built today: all of it in `services/payments`; scenario 1 passes on the full stack with a timeout, two callbacks (one an hour late) and five declined-then-paid applicants. The objection fee and refund triggers wait for the objection producer in scoring, which is not built yet.

Grounded in: Featonby, AWS Builders' Library, "Making retries safe with idempotent APIs": a client-supplied request id lets a retry repeat without repeating the effect. Helland, "Idempotence Is Not a Medical Condition": remember enough to detect a repeat. Brooker, AWS Builders' Library, "Timeouts, retries, and backoff with jitter": bound each call with a timeout and retry with capped, jittered back-off (the reconciler's schedule); reading a timeout as unknown is my own rule. Kleppmann, DDIA, Ch 7 "Transactions": use a unique constraint for check-then-act, not a read in application code. This fits invariant 1 and the brief's gateway that "times out and sends the same callback twice".

## D-10 A simulated sheet reader behind one function

I chose to represent a sheet image as a generated file in a documented container format (a header line, one line of JSON with candidate id, shift, 150 marks and a low-confidence list, a checksum line, then padding). Reading it is one function, `readSheet` in `packages/contracts/src/sheet-codec.ts`, with three outcomes: read, unreadable (low confidence or an invalid mark) and corrupt (bad header, bad JSON or a checksum mismatch). Real image recognition is out of scope.

Why: the brief judges ingest, review and scoring, not computer vision. A deterministic format makes every scenario repeatable from a seed, and the reader function is the one place a real engine would plug in.

I rejected real optical mark recognition (weeks of work on the part the brief does not evaluate) and plain JSON uploads (no way to model a corrupt or truncated file).

Cost I accepted: the "image" proves nothing about recognition quality, and I say so.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns, "Test Harnesses": test against a stand-in that behaves badly (slow, hung, garbage), not only a polite mock. Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect corrupt data with validation, which is why a checksum is part of the format and corrupt files are quarantined, not scored. This fits scenarios 7 and 16.

## D-11 No deployment

I chose not to deploy the platform. It runs from `docker compose up -d --build` on a laptop, and the submission says "Not deployed". Section 11 of `docs/solution.md` describes how it would be run, with the growth arithmetic and targets that are clearly marked as not measured.

Why: an update to the brief asked for no infrastructure or hosting cost and a locally run, scaled-down build with real numbers. My time went to correctness under failure, which the brief evaluates first.

I rejected a free-tier deployment: it would add cost risk and operational work, and its numbers would not be more honest than local ones.

Cost I accepted: a reader cannot click a live link; every number is from one laptop and carries its scale.

Grounded in: Google, Site Reliability Engineering, Ch 4 "Service Level Objectives": define indicators and targets before relying on them, which is why the operations section states targets and does not present them as measurements. Kleppmann, DDIA, Ch 1 "Reliable, Scalable, and Maintainable Applications": describe load with concrete parameters, which is why every figure carries its scale. This fits an honest scaled-down report.

## D-12 Versioned events, tolerant readers, upcasting and dual publish

I chose to put a version in every event envelope and in its routing key (`seat.assigned.v1`). Additive changes keep the version and consumers ignore unknown fields. A breaking change, including a new enum value, is a new version, published in parallel with the old one with the same fact id during a migration. A consumer bound to both versions processes either; the inbox dedupes by fact id. New consumers upcast v1 to the current shape in the contracts package. Stored events are never rewritten.

Why: the brief says consumers must cope with messages in an older or newer shape, and one scenario runs old and new side by side.

I rejected strict schemas (every additive change would break consumers) and rewriting stored events (history would no longer be what was published).

Cost I accepted: two versions of an event live side by side during a migration, and an upcaster must be kept and tested for each breaking change.

Built today: versions in envelope and routing key, tolerant schemas, the `admitcard.issued` v1 to v2 upcaster registered and tested, and notifications bound to v1 only. Dual publishing and scenario 17 are roadmap.

Grounded in: Young, "Versioning in an Event Sourced System", Ch 5 "Weak Schema": tolerant readers, so additive changes need no new type; Ch 4 "Basic Type Based Versioning": a breaking change is a new type; Ch 3 "Why can't I update an event?": events are immutable facts. Upcasting appears in that book only as a section ("Upcasting State" in Ch 12 "Versioning Process Managers"), so I cite the idea, not a chapter. Kleppmann, DDIA, Ch 4 "Encoding and Evolution": old and new code run together, so encodings must be compatible both ways. This fits the scenario with `admitcard.issued` v1 flat and v2 nested.

## D-13 Completeness gate and a status-tracked revision pipeline

I chose that a result revision can be approved only when a gate passes: every shift has a final key, every scoreable sheet has a score at that final key, the review queue is empty, and intake is closed for every shift. The gate stores its evidence and refuses with a list of blockers. Completeness beats the announced date: the minute is set only at approval. Scoring of readable sheets never waits for review, but normalisation, merit and publication do. A revised key starts a rescore run in chunks, then normalise, then build a revision, tracked in pipeline tables. A failed step retries with back-off, is dead-lettered after five attempts, shows as failed with an alert, and is re-run with `POST /admin/pipeline/:id/retry`. Approval also requires the revision to be the next live draft, diffed against the last approved revision, on the latest key of every shift (409 `REVISION_NOT_APPROVABLE` otherwise). A step that waits too long, or a chunk that keeps failing, stops with an alert instead of looping.

Why: last year's wrong result was withdrawn. A late result is an embarrassment; a wrong one is a withdrawal.

I rejected publishing on the announced date with whatever is scored, and voiding unreadable sheets on a timeout. Every step is idempotent and nothing is public before approval, so I need no compensating steps.

Cost I accepted: a single unresolved sheet holds the whole result until the controller decides it (void with a reason or key it by hand). A failed build keeps its revision number, so public numbering can show a gap after a failure.

Built today: all of it in `services/scoring`, with integration tests written to fail on the earlier code first.

Grounded in: Hohpe and Woolf, EIP, "Process Manager": one component holds the state of a multi-step flow and decides the next step, which is the pipeline status table. Richardson, microservices.io, "Pattern: Saga": a multi-step business transaction as local transactions with a defined answer when a step fails. Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": check completeness and integrity before data reaches users. This fits the brief's "clear answer for what happens when a step fails".

## D-14 Priorities, back-pressure and shedding

I chose to use queue priorities so urgent work skips bulk runs: `admitcard.generate` and `scoring.jobs` have a maximum priority of 10, bulk card jobs use 1 and reissues will use 9, with prefetch 4 on the card worker, so an urgent card waits behind at most the in-flight jobs. The relay publishes outbox rows by priority too. Workers use prefetch limits; unconsumed messages wait on disk. Uploads answer 503 with `Retry-After` when more than 5,000 stored sheets wait to be read. nginx limits login and public lookup to 10 requests per second per address (burst 20) with a 429. Lookup's projector runs in its own container and takes the four urgent event types on a separate `lookup.critical` queue, so a bulk backlog never delays them; lookup reads PostgreSQL when Redis misses or is down. Not built yet: lookup refusing excess requests early with its own 503 and `Retry-After`. On the notifications branch, built and not merged yet: SMS and WhatsApp queues with priority for selected candidates, a shared per-second limit (100 SMS) across all worker copies, and a pause after five vendor failures in a row.

Why: the brief asks that urgent work not wait behind a bulk run and that slow vendors cause waiting, not loss or flooding.

I rejected one queue in arrival order (an urgent card would wait behind 9 lakh bulk jobs) and unbounded consumers (a slow vendor would turn into memory growth or a flood).

Cost I accepted: priorities and prefetch lower raw throughput; a per-address limit can punish many users behind one address.

Grounded in: Yanacek, AWS Builders' Library, "Using load shedding to avoid overload": reject excess work early so accepted work finishes; "Avoiding insurmountable queue backlogs": bound and prioritise queues so a surge can drain. Nygard, Release It! 2nd ed., Stability Patterns, "Shed Load", "Create Back Pressure", "Circuit Breaker" and "Governor": refuse or slow producers, stop calling a failing dependency, cap the speed of automated actions. Google, Site Reliability Engineering, Ch 21 "Handling Overload" and Ch 22 "Addressing Cascading Failures" (section "Load Shedding and Graceful Degradation"): per-client limits, criticality and graceful degradation. This fits result day and the 100 per second SMS vendor.

## D-15 Deterministic allocation

I chose allocation as a pure function of the applicant list, the centre list and the seed (and, once amendments exist, an ordered amendment log). It does not depend on row order or wall-clock time. Accessibility is a hard constraint and goes first (scribe, then ground floor, then everyone), each group ordered by preference round, then application time, then candidate id. Every run stores an input hash and a result hash; `verify` recomputes and compares. A seat is a row, an assignment references it, and one active assignment per seat and per candidate are partial unique indexes. When seats run out the system never overfills; the remainder are listed as unplaced. A centre cancellation is to be an amendment that moves only that centre's candidates into free seats.

Why: "run it again, same result" and "do not disturb anyone else" are only compatible if a cancellation is part of the input, not a fresh run. The database refuses overfill (invariant 2); code is the second guard.

I rejected an optimiser (hard to reproduce and to explain to a candidate), database iteration order (unstable across machines and collations) and random tie-breaks (defeat the rerun).

Cost I accepted: a greedy, mechanical rule that is fair by its published order rather than globally optimal. Until amendments exist, a full rerun on changed input can move candidates who already have a seat.

Built today: the pure function, hashes, verify, constraints and a determinism guard that fails a run if the same input hash ever gives a different result. Amendments are roadmap.

Grounded in: Kleppmann, DDIA, Ch 7 "Transactions": use a constraint for check-then-act logic; Ch 12 "The Future of Data Systems": prefer constraints enforced at write time and audit asynchronously, which is the unique index plus the runner's outside count. The determinism itself is my own design, checked by hashes; no published source is claimed for it.

## D-16 Simulators with their own ledgers, and checks from outside

I chose to stand up a simulator for each external party, with fault switches and a ledger of what really happened, and to judge every invariant from outside. The scenario runner reports each invariant as PASS, FAIL, BLOCKED or NA from outside sources (simulator ledger, export endpoints, its own recomputation, the object store). A service's own check can make an invariant FAIL but never PASS alone. An invariant a scenario did not exercise is NA, never a pass, and a check that saw zero rows where rows were expected is a FAIL. Each outside check has a test that breaks the data on purpose and expects FAIL. Marks are recomputed by an oracle written without importing service code.

Why: reviewers judge whether tests prove what they claim. A service marking its own homework can pass while wrong.

I rejected service self-checks as the verdict, and happy-path mocks of the gateway and hubs.

Cost I accepted: slow scenarios, a runner with privileges no client has (it mints tokens and resets services), and simulators that are themselves code to maintain.

Built today: the payment gateway and scanning hub simulators in full. In this tree the SMS, WhatsApp and department simulators are stubs that answer the runner's reset; the SMS and WhatsApp simulators, with fault switches and ledgers, are built on the notifications branch, which is not merged yet. The department simulator stays a stub until department webhooks exist.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns, "Test Harnesses": a fault-injecting stand-in for each dependency. Kleppmann, DDIA, Ch 12 "The Future of Data Systems": enforce constraints at write time and still audit with separate integrity checks. Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect lost or corrupt data early. Gabrielson, AWS Builders' Library, "Avoiding fallback in distributed systems": a fallback that runs only during failure is untested, which is why the planned SMS scenario forces drops so the WhatsApp fallback actually runs. This fits the brief's "run your own scenarios and check every invariant".

## D-17 Authorisation, privacy and what is logged

I chose deny by default. Every route mounts a role or API key check, except the few public ones (health, login, the application form, the HMAC-authenticated gateway callback, the QR check). Candidate queries always filter by the token's subject, and an object that is not theirs returns 404, never 403. Responses are built from explicit field lists, never by spreading a database row. The public QR check returns validity, card version, candidate id, centre, shift, seat and a masked name, with no photo, date of birth or phone. Failed logins are limited to 5 per id and 30 per address in 15 minutes. Logs carry ids only, never names, phones, dates of birth, tokens or secrets. Signatures are compared in constant time over the raw request bytes. Built in lookup: department queries filtered by the token's department; a helpdesk view with masked name and phone, no marks, sheet images or photos, and an access log row for every look; public result lookup by candidate id and date of birth that answers 404 alike for a wrong date and an unknown id and 429 after 5 failures per id (its own counter, kept in memory while Redis does not answer).

Why: invariant 10 and the brief's "no one sees another candidate's details, photo or answer sheet".

I rejected 403 for others' objects (it confirms the id exists) and signatures over re-serialised JSON (they fail when the sender's bytes differ).

Cost I accepted, and what is still open: candidate login by id and date of birth is weak by the brief's design; the limiter reads before it counts, so a parallel burst can get more than 5 guesses (nginx bounds it at 10 requests per second per address; an atomic count-then-compare is the fix). The gateway callback signature has no timestamp, so a captured callback can be replayed; a valid replay is absorbed by the dedupe row and a mismatching one adds a discrepancy row. Both are listed as open in the README.

Grounded in: OWASP API Security Top 10 2023, "API1:2023 Broken Object Level Authorization" and "API5:2023 Broken Function Level Authorization": check ownership of every object id and the role on every function, on the server; "API4:2023 Unrestricted Resource Consumption": limit rate, size and concurrency per caller; "API3:2023 Broken Object Property Level Authorization": explicit response field lists. OWASP ASVS 5.0, V8 "Authorization" (server-side, deny by default), V14 "Data Protection" (minimise stored and returned data) and V16 "Security Logging and Error Handling" (no secrets or personal data in logs). This fits because candidates, staff, departments and vendors all call the same APIs.

## D-30 A final round fills leftover accessible seats

I chose to add a final allocation round. After every accessibility need in a run is met (scribe, then ground, then general candidates on general seats), the ground seats and then the scribe seats still free go to general candidates who have no seat, with the same order rules (preference rounds, application time, candidate id). Nobody is unplaced while any usable seat is free. A candidate with a need still never takes a seat of the wrong type, and a ground or scribe seat goes to a general candidate only when no one with a need that could use it is waiting.

Why: the plan reads invariant 3 as "exactly one seat whenever capacity exists". My earlier rule kept accessible seats in reserve, so the headline scenario reported unplaced candidates beside empty seats, which a reviewer reads as a defect. The scenario runner now checks the same rule from the exports.

I rejected keeping a reserve of accessible seats for later amendments, for the reason above.

Cost I accepted: fewer spare accessible seats for later amendments (a centre cancellation that moves an accessible candidate has fewer free seats of that type to move into).

Grounded in: Kleppmann, DDIA, Ch 12 "The Future of Data Systems": state the invariant as a checkable constraint and audit it from outside, which is what the runner's placement check does. The final round itself is my own rule; no published source is claimed for it.

## D-31 Allocation fits the 160 MB heap cap

I chose to rewrite the run and verify so they no longer build one object per applicant and per seat. Applicants are read in key-order batches of 10,000 straight into typed arrays (district indexes, flags, application time in microseconds) with one string per candidate id. Seats are one sorted array per centre, shift and seat type, aggregated in PostgreSQL. The rule works on that form, the result is parallel arrays, and the hashes, the diff against the active seats (also read in batches, compared by binary search over the id order) and the inserts are streamed from it. The object form of `allocate` stays as a thin adapter, and a property test checks that the compact engine returns exactly the result and input hash of the earlier object engine (kept under `test/reference`) on 1,000 random worlds. Compose keeps its one `--max-old-space-size=160` for every service; no per-service override was needed.

Measured on host processes with that same flag (900,000 applicants, 1,500 centres, about 945,000 seats): first dry run 65 s with a peak heap of 99 MB, identical rerun 24.5 s with 118 MB, verify about 17 s with 115 MB. The worker and the API log `heapPeakMb` with each run and verify.

I also chose two safety nets around it. A run stuck in `running` is failed by a sweeper in the API process once it was claimed more than `ALLOCATION_STALE_RUN_SECONDS` ago (default 1800, twice the 900 s transaction limit) and its row can be locked with `SKIP LOCKED` (a live worker holds that lock, so a live run is never swept); this frees the one-active-run index. The job consumer allows one more delivery than the run's attempt limit, so the last redelivery reaches the handler, whose give-up branch fails the run and raises the alert. Verify runs in one `REPEATABLE READ` read-only transaction and answers `match` only when the hashes agree, the input hash equals the stored one, and the recomputed unplaced list equals the table.

Why: at 900,000 the object form needed several hundred MB and ended in "JavaScript heap out of memory" under the compose cap. The worker restarted, the job came back and died again until the platform dead-lettered it with the run still `running`, which then refused every new run and every centre change. A verify that said `match` on changed input, or ignored the unplaced rows, proved less than its name.

I rejected a bigger heap for the allocation services: it would only hide the problem on a reviewer's machine if that machine had the memory.

Cost I accepted: the compact engine is harder to read than the object version, which is why the object version stays as the reference it is tested against. A run stuck in `queued` (job lost before a worker claimed it) is not swept yet. The heap numbers are from host processes with the compose flag, not inside a container.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns, "Steady State" (a long-running job must not accumulate memory without bound) and "Timeouts" (a stuck run must expire instead of blocking others). Kleppmann, DDIA, Ch 7 "Transactions": what a reader sees depends on the isolation level, which is why verify reads every table inside one `REPEATABLE READ` transaction instead of separate statements. The sweeper and the extra delivery are my own safety nets; no published source is claimed for them.
