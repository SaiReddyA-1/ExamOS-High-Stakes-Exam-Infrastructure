# Decision records

Short records of the decisions that shape ParikshaHub. Each one says what we decided, why, what we turned down, and ends with a "Grounded in" line: the source, its exact title, the principle we took, and why it fits here. Full citations (URLs, editions) are in section 13 of `docs/solution.md`. Principles are in our own words. Sources that were not verified are not used. A record states a decision, not a test result: whether a scenario passes is shown only by the generated table in `docs/solution.md`.

Index: D-01 broker, D-02 outbox and inbox, D-03 read-time publish gate, D-04 claim-check snapshots, D-05 one image run with tsx, D-06 one PostgreSQL instance and the connection budget, D-07 clock in Redis with business and technical time, D-08 SeaweedFS as the S3 store, D-09 payment attempts, D-10 simulated OMR, D-11 no deployment, D-12 versioned events, D-13 completeness gate and revision pipeline, D-14 priorities and back-pressure, D-15 deterministic allocation with an amendment log, D-16 simulators and outside evidence, D-17 authorisation and data minimisation.

## D-01 RabbitMQ as the one broker for events and queues

Decision: one RabbitMQ broker carries both events (a topic exchange with one durable queue per consuming service) and work queues (a direct exchange, per-message acknowledgement, priorities, prefetch, delayed retry through TTL wait queues, dead-letter queues). Redis stays a cache, a rate limiter and the home of the test clock.

Why: a cache may lose data and evict keys; a broker may not. Each architecture bullet in the brief maps to a named broker feature: fan-out, redelivery of a killed worker's unacknowledged jobs, priorities, back-pressure by prefetch, dead letters, durable queues with publisher confirms.

Turned down: Redis Streams with BullMQ (two mechanisms, durability tied to fsync settings, cache and broker would share a failure and an eviction policy); Kafka or Redpanda (a replayable log is strong at 9 lakh scale, but per-message retry, priorities and delayed redelivery are all hand-built and it is heavier to run and explain). The replay a log would give comes from the outbox tables and the lookup event log.

Grounded in: Hohpe and Woolf, Enterprise Integration Patterns, "Guaranteed Delivery": persist messages so a broker or node failure loses nothing, which is why queues are durable and publishes are confirmed; "Competing Consumers": several consumers on one channel share load, which is why each worker kind scales with `--scale`; "Dead Letter Channel": messages that cannot be processed go to a separate channel for inspection and replay, which is the `.dlq` queue with failure headers. Kleppmann, Designing Data-Intensive Applications (1st ed. Ch 9 "Consistency and Consensus", 2nd ed. Ch 10): two-phase commit across different systems blocks, so we use a broker with an outbox instead. These fit because the brief asks for workers that retry with back-off and "somewhere for messages that keep failing to go".

## D-02 Transactional outbox and inbox

Decision: every service database has an `outbox` table. A state change and the events or jobs it causes are inserted in one transaction. A relay (in every process of the service) polls unpublished rows with `FOR UPDATE SKIP LOCKED`, publishes with publisher confirms, then marks them published. Every consuming database has an `inbox(consumer, event_id)` table; `handleOnce` inserts the inbox row and applies the effects in one transaction and the message is acknowledged after commit. Jobs are idempotent by natural key (`ON CONFLICT DO NOTHING`). Outbox rows are never deleted during the exam cycle.

Why: the brief says a service's state and the events it announces must never disagree, even if it crashes between the two, and that consumers must cope with duplicates. A crash after publish and before marking publishes the row again; the inbox makes that harmless. A crash after commit and before the acknowledgement redelivers; the inbox skips it.

Turned down: publishing straight to the broker after commit (dual write, can lose the event); change data capture (right at larger volume, more to run here; named as the growth path).

Grounded in: Richardson, microservices.io, "Pattern: Transactional outbox": write the state change and the event in one local transaction and publish afterwards, so there is no dual write; "Pattern: Polling publisher": relay by polling the table, which is what we run; "Pattern: Idempotent Consumer": record processed message ids with the effect. Hohpe and Woolf, EIP, "Idempotent Receiver": a receiver must tolerate duplicates. Kleppmann, DDIA (1st ed. Ch 11 "Stream Processing", 2nd ed. Ch 12): exactly-once effects come from at-least-once delivery plus idempotent processing. Helland, "Idempotence Is Not a Medical Condition": at-least-once messaging forces idempotent handlers. This fits because the outbox and inbox together give the "never disagree" and "cope with twice" requirements with ordinary SQL.

## D-03 Visibility of a result is decided at read time

Decision: a result revision is approved with a stored `publishAt`. Nothing publishes at that minute. Every lookup compares `publishAt` with the clock at read time, before any cache is read. Cache keys contain the revision number. The timeline joins result lines at read time through the same gate. The snapshot is loaded into the read model at least 60 seconds before `publishAt`. Scoring has no candidate route that returns marks, so lookup is the only door.

Why: there is no "publish job" that could run late or finish half way, and no replica can flip before another, because the gate is a pure comparison against one stored instant. It also removes the leak where an authoritative service returns marks before the minute.

Turned down: a scheduled job that flips a flag at the minute (late or partial flips, replicas disagreeing).

Grounded in: Richardson, microservices.io, "Pattern: Command Query Responsibility Segregation (CQRS)": a separate read model kept up to date by events, which is what lets lookup stay up with scoring stopped. Helland, "Data on the Outside versus Data on the Inside" (CIDR 2005): data shared outwards is immutable and versioned, which is why a revision never changes after approval. Kleppmann, DDIA (1st ed. Ch 8 "The Trouble with Distributed Systems", 2nd ed. Ch 9): do not rely on clocks across machines agreeing, so the gate compares against a stored instant instead of waiting for a timer on each machine. This fits invariant 6 and the brief's "exactly the minute, for everyone at once".

## D-04 Claim-check snapshots in object storage

Decision: when scoring approves a revision it writes one NDJSON snapshot (sorted by candidate id) to object storage with a sha256 and a count, and the event `result.revision.approved` carries only the object key, hash and count. Lookup streams the file, verifies hash and count, and loads it in batches inside one transaction, skipping a revision already loaded. The merit list can be rebuilt from stored inputs and compared with the snapshot hash.

Why: 9 lakh result lines do not belong in an event. A reference plus a hash keeps events small, lets lookup be rebuilt from history, and gives the rebuild scenario something to compare against.

Grounded in: Hohpe and Woolf, EIP, "Claim Check": store the large payload elsewhere and pass a reference, which is exactly the event plus snapshot arrangement. Kleppmann, DDIA (1st ed. Ch 10 "Batch Processing", 2nd ed. Ch 11): derived data should be rebuildable from the record, and the rebuild should be tested, which is the reason scenario 18 exists. This fits because lookup and notifications both need the full list but only scoring owns it.

## D-05 One image, many commands, run with tsx

Decision: all Node processes (services, workers, simulators, tools) use one `node:24-slim` image with a different command and run TypeScript through `tsx` with no build step. On the development machine services run on the host against one shared infrastructure stack, each agent with its own databases, vhost, Redis index and bucket prefix; containers are built once at acceptance.

Why: one image means one build and one thing to explain; no compile step means the code a reviewer reads is the code that runs. All configuration comes from environment variables with defaults in compose, so the same image runs anywhere.

Turned down: one image per service (eight builds on an 8 GB machine, no benefit at this size); a compiled output directory (a second artefact that can drift from the source).

Grounded in: The Twelve-Factor App, III "Config" and IV "Backing services": configuration in the environment and backing services swappable by configuration; VI "Processes": stateless processes. Google, Site Reliability Engineering, Ch 9 "Simplicity": every added component is a future incident. This fits because the exam platform has eight services and the people who must run it, and defend it live, are few.

## D-06 One PostgreSQL instance, a database and a login per service, a connection budget

Decision: one PostgreSQL 17 instance holds one database per service, each reached with its own login that has rights on that database only. No service reads another's database; facts move by events and are kept as small local projections. Every Node process uses one pool of at most 5 connections (`DB_POOL_MAX`); about 23 Node processes use about 115 of 300 allowed connections. A second pool or a stray client is not allowed.

Why: logical isolation is what the brief asks ("no service reads another's database") and it is cheap to run on one machine. The connection budget is explicit because the default pool size (10) times 23 processes would exceed the server limit under load.

Turned down: a server per service (the right deployment for production, noted as not built); a shared schema (breaks the ownership rule).

Grounded in: Richardson, microservices.io, "Pattern: Database per service": each service owns its data and others use events or its API. Helland, "Life beyond Distributed Transactions: an Apostate's Opinion": scale with small entities, local transactions and messages between them. This fits because each ParikshaHub service has a different owner, lifecycle and external party.

## D-07 The clock is told, in Redis, with business time and technical time kept apart

Decision: `clock.now()` returns the system time plus an offset read from a Redis key every 250 ms (kept in memory if Redis is down). `POST /control/clock` advances or sets it. Business time (publish minute, objection deadline, receipt timeouts, payment reconciliation back-off, webhook retry schedule, `occurredAt`) uses `clock.now()` with due rows polled against it. Technical time (stale-job sweepers, poll intervals, HTTP timeouts, rate-limit windows, test wait timeouts) uses `clock.realNow()`, which never moves. Direct use of `Date.now()` or `new Date()` outside the clock module is banned by a lint script.

Why: the brief says the publication minute and deadlines must be testable without waiting. A sweeper on business time would re-enqueue every in-flight job the moment a scenario advances the clock by an hour.

Turned down: fake timers inside tests only (cannot drive a running multi-process system); `setTimeout` for business delays (lost on restart).

Grounded in: Kleppmann, DDIA (1st ed. Ch 8 "The Trouble with Distributed Systems", 2nd ed. Ch 9): clocks drift and jump, so use them with care and prefer versions for ordering; Gabrielson, AWS Builders' Library, "Challenges with distributed systems": no shared clock and unbounded latency, so design every call as if it may be late. Brooker, "Timeouts, retries, and backoff with jitter": technical timeouts and retry waits are real-time concerns. This fits because the same code must run under a controllable clock in tests and the system clock in production.

## D-08 SeaweedFS as the S3-compatible store

Decision: object storage is SeaweedFS with its S3 gateway on port 8333, used through the AWS SDK v3 S3 client with path-style addressing and a static key from the environment. Buckets: `photos`, `admit-cards`, `sheets`, `snapshots`.

Why: MinIO stopped shipping community images (pulls of the latest and a pinned release failed on both registries when we checked on 5 Dec 2026). The code only uses the S3 API, so any S3 store (AWS S3, Cloudflare R2, MinIO) is a configuration change, not a code change. Object storage is never public; downloads stream through a service after an authorisation check.

Grounded in: The Twelve-Factor App, IV "Backing services": a backing service is an attached resource, swappable by changing configuration. Hohpe and Woolf, EIP, "Claim Check": files such as sheets and admit cards live in a store and events carry keys and hashes. This fits the brief's "any S3-compatible store that runs locally".

## D-09 Payment attempts, with the attempt id as the gateway idempotency key

Decision: an order is unique per purpose and reference (one fee order per application, one per objection). Each order has attempts. The attempt id is the idempotency key sent to the gateway. A retry after a timeout reuses the pending attempt. A new attempt is allowed only when the gateway's status query has confirmed that every earlier attempt failed, never after a timeout. At most one attempt per order can be `succeeded` and one `pending` (partial unique indexes). A callback and the status reconciler both go through one confirm function. A timeout means unknown, not failed. Success is sticky: a later contradiction creates a discrepancy record and an alert, and the candidate stays confirmed. A second gateway success is refunded automatically. Refunds are one row per objection, sent with the refund id as key. Money is integer paise and every change is appended to a ledger.

Why: with the order reference as the only key, an applicant whose card was declined could never pay again. With attempts, "charged once" means at most one settled charge per order, and the database enforces it.

Grounded in: Featonby, AWS Builders' Library, "Making retries safe with idempotent APIs": a client-supplied request id lets a retry repeat without repeating the effect. Helland, "Idempotence Is Not a Medical Condition": remember enough to detect a repeat. Brooker, "Timeouts, retries, and backoff with jitter": bound each call with a timeout and treat a timeout as unknown. Kleppmann, DDIA (1st ed. Ch 7 "Transactions", 2nd ed. Ch 8): use a unique constraint for check-then-act, not a read in application code. This fits invariant 1 and the brief's gateway that "times out and sends the same callback twice".

## D-10 Simulated OMR behind an interface

Decision: a sheet image is a generated file in a documented container format (header, JSON with candidate id, shift, 150 marks and per-question confidence, a checksum line, padding). Reading it is done by an `OmrReader` interface with three outcomes: read, unreadable (low confidence or an invalid mark) and corrupt (bad header, JSON or checksum). Real image recognition is out of scope.

Why: the brief judges the core (ingest, review, scoring) not computer vision. A deterministic format makes every scenario repeatable from a seed, and the interface is where a real engine would plug in.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns, "Test Harnesses": test against a stand-in that behaves badly (hung, garbage, truncated), not only a happy mock; Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect corrupt data with validation, which is why a checksum is part of the format and corrupt files are quarantined, not scored. This fits scenarios 7 and 16.

## D-11 No deployment

Decision: the platform is not deployed. It runs from `docker compose up -d --build` on a laptop; the form's live link says "Not deployed". `docs/operations.md` describes how it would be deployed, with numbers measured locally and the growth arithmetic.

Why: the organisers' update of 5 Dec 18:47 IST asked for no infrastructure or hosting cost and a locally run, scaled-down build with real numbers. Time goes to correctness under failure, which the brief evaluates first.

Grounded in: Google, Site Reliability Engineering, Ch 4 "Service Level Objectives": define indicators and targets before relying on them, which is why the operations skeleton states targets and does not present them as measurements; Kleppmann, DDIA (1st ed. Ch 1 "Reliable, Scalable, and Maintainable Applications", 2nd ed. Ch 2 "Defining Nonfunctional Requirements"): describe load with concrete parameters, which is why every figure carries its scale. This fits an honest scaled-down report.

## D-12 Versioned events, tolerant readers, upcasting and dual publish

Decision: every event has a version in its envelope and in its routing key. Additive changes keep the version and consumers ignore unknown fields. A breaking change (including a new enum value) is a new version, published in parallel with the old one with the same fact id during the migration. Consumers bound to two versions process either fully; the inbox dedupes by fact id. New consumers upcast v1 to the current shape in the contracts package. Stored events are never rewritten.

Why: the brief says consumers must cope with messages in an older or newer shape and scenario 17 runs old and new side by side.

Grounded in: Young, "Versioning in an Event Sourced System", Ch 5 "Weak Schema": tolerant readers so additive changes need no new type; Ch 4 "Basic Type Based Versioning": a breaking change is a new type; Ch 3 "Why can't I update an event?": events are immutable facts; upcasting appears in that book only as a section ("Upcasting State" in Ch 12), so we cite the principle, not a chapter. Kleppmann, DDIA (1st ed. Ch 4 "Encoding and Evolution", 2nd ed. Ch 5): old and new code run together, so encodings must be compatible both ways. This fits scenario 17 (`admitcard.issued` v1 flat, v2 nested).

## D-13 Completeness gate and a status-tracked revision pipeline

Decision: a result revision can be approved only when a gate passes (every shift has a final key, every scoreable sheet has a score at that final key, the review queue is empty, intake is closed for every shift). The gate stores its evidence and refuses with a list of blockers. Completeness beats the announced date: the minute is set only at approval. Scoring of readable sheets never waits for review, but normalisation, merit and publication do. A revised key starts a rescore run in chunks, then normalise, then build a revision, tracked in pipeline tables; a failed step retries with back-off, is dead-lettered after five attempts, shows as failed with an alert, and is re-run with `POST /admin/pipeline/:id/retry`. Every step is idempotent and nothing is public before approval, so no compensation is needed.

Why: last year's wrong result was withdrawn; a late result is an embarrassment, a wrong one is a withdrawal (conflict C1).

Grounded in: Hohpe and Woolf, EIP, "Process Manager": a component holds the state of a multi-step flow and decides the next step, which is the pipeline status table; Richardson, microservices.io, "Pattern: Saga": a multi-step business transaction as local transactions with a defined answer when a step fails; Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": check completeness and integrity before publishing. This fits the brief's "clear answer for what happens when a step fails".

## D-14 Priorities, back-pressure and shedding

Decision: `admitcard.generate` has a maximum priority of 10 (bulk 1, reissue 9) with prefetch 4, so an urgent card waits behind at most the in-flight jobs. SMS and WhatsApp queues use priority 5 for selected candidates and reissue notices. Workers use prefetch limits; unconsumed messages wait on disk. Uploads respond 503 with `Retry-After` when the ingest queue is deep. Lookup is to limit in-flight requests and refuse the excess early with 503 and `Retry-After` (planned for the lookup package); it falls back to PostgreSQL when Redis is down. The SMS worker uses a shared Redis token bucket (default 100 per second across all copies) and pauses for 30 seconds after five consecutive vendor failures. The relay is to order unpublished rows by priority so urgent jobs do not wait behind bulk rows (a planned platform change; check it is merged before claiming it).

Why: the brief asks that urgent work not wait behind a bulk run and that slow vendors cause waiting, not loss or flooding.

Grounded in: Yanacek, AWS Builders' Library, "Using load shedding to avoid overload": reject excess work early so accepted work finishes; "Avoiding insurmountable queue backlogs": bound and prioritise queues so a surge can drain; Nygard, Release It! 2nd ed., Stability Patterns "Shed Load", "Create Back Pressure", "Circuit Breaker" and "Governor": refuse or slow producers, stop calling a failing dependency, cap the speed of automated actions; Google, Site Reliability Engineering, Ch 21 "Handling Overload" and Ch 22 "Addressing Cascading Failures" (section "Load Shedding and Graceful Degradation"): per-client limits, criticality and graceful degradation. This fits result day and the 100 per second SMS vendor.

## D-15 Deterministic allocation with an amendment log

Decision: allocation is a pure function of the applicant list, the centre list, the seed and an ordered amendment log. It does not depend on row order or wall-clock time. Accessibility is a hard constraint and goes first (scribe, then ground floor, then everyone), each group ordered by preference round, then application time, then candidate id. Every run stores an input hash and a result hash; `verify` recomputes and compares. A centre cancellation is an amendment that moves only that centre's candidates into free seats. A seat is a row, an assignment references it, and one active assignment per seat and per candidate are partial unique indexes. When seats run out the system never overfills; the remainder are listed as unplaced.

Why: "run it again, same result" and "do not disturb anyone else" are only compatible if cancellation is part of the input, not a fresh run (C6). The database refuses overfill (invariant 2); code is the second guard.

Grounded in: Kleppmann, DDIA (1st ed. Ch 7 "Transactions", 2nd ed. Ch 8): use a constraint for check-then-act logic; (1st ed. Ch 12 "The Future of Data Systems", 2nd ed. Ch 13): prefer constraints enforced at write time and audit asynchronously, which is the unique index plus the runner's outside count. The determinism itself is our own design, checked by hashes; no published source is claimed for it.

## D-16 Simulators with their own ledgers, and invariants checked from outside

Decision: the payment gateway, SMS vendor, WhatsApp vendor, scanning hub and department endpoint are simulators with fault switches and a ledger of what really happened. The scenario runner reports each invariant as PASS, FAIL or NA from an outside source (simulator ledger, public API, runner oracle, object store); a service's own check alone is weak evidence and is marked as such. An invariant a scenario did not exercise is NA, never a pass. Each outside check has a test that breaks the data on purpose and expects FAIL. Marks are recomputed by an oracle written without importing service code.

Why: reviewers judge whether tests prove what they claim. A service marking its own homework can pass while wrong.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns "Test Harnesses": a fault-injecting stand-in for each dependency; Kleppmann, DDIA (1st ed. Ch 12 "The Future of Data Systems", 2nd ed. Ch 13): enforce constraints at write time and still audit asynchronously with separate integrity checks; Google, Site Reliability Engineering, Ch 26 "Data Integrity: What You Read Is What You Wrote": detect lost or corrupt data early; Gabrielson, AWS Builders' Library, "Avoiding fallback in distributed systems": a fallback that only runs during failure is untested, which is why scenario 13 forces SMS drops so the WhatsApp fallback runs. This fits the brief's "run your own scenarios and check every invariant".

## D-17 Authorisation, privacy and what is logged

Decision: deny by default. Every route declares a role or is in an explicit public list. Candidate queries always filter by the token's subject and an object that is not theirs returns 404, never 403. Department queries filter by the token's department. Responses are built from explicit field lists, never by spreading a database row. The public QR check returns validity, card version, candidate id, centre, shift and a masked name, with no photo, date of birth or phone. Helpdesk sees masked data, cannot open sheet images or photos, and every view is written to an access log. Login and public lookup share one failed-attempt limiter (5 per id in 15 minutes). Logs carry ids only, never names, phones, dates of birth, tokens or secrets. Webhook and gateway signatures are compared in constant time and carry a timestamp.

Why: invariant 10 and the brief's "no one sees another candidate's details, photo or answer sheet".

Grounded in: OWASP API Security Top 10 2023, "API1:2023 Broken Object Level Authorization" and "API5:2023 Broken Function Level Authorization": check ownership of every object id and the role on every function, on the server; "API4:2023 Unrestricted Resource Consumption": limit rate, size and concurrency per caller; "API3:2023 Broken Object Property Level Authorization": explicit response field lists. OWASP ASVS 5.0, V8 "Authorization" (server-side, deny by default), V14 "Data Protection" (minimise stored and returned data) and V16 "Security Logging and Error Handling" (no secrets or personal data in logs). This fits because the audience (candidates, staff, departments, vendors) all call the same APIs.

## D-30 A final allocation round fills leftover accessible seats

Decision: after every accessibility need in a run is met (scribe, then ground, then general candidates on general seats), a final round gives the ground seats and then the scribe seats still free to general candidates who have no seat, with the same order rules (preference rounds, application time, candidate id). Nobody is unplaced while any usable seat is free. A candidate with a need still never takes a seat of the wrong type, and a ground or scribe seat only goes to a general candidate when no one with a need that could use it is waiting. The cost: fewer spare accessible seats for later amendments (a centre cancellation that moves an accessible candidate has fewer free seats of that type to move into).

Why: PLAN C13 reads invariant 3 as "exactly one seat whenever capacity exists". The earlier rule kept accessible seats in reserve, so the headline scenario reported unplaced candidates beside empty seats, which a reviewer reads as a defect. The scenario runner now checks the same rule from the exports.

Grounded in: Kleppmann, DDIA (1st ed. Ch 12 "The Future of Data Systems", 2nd ed. Ch 13): the invariant is stated as a checkable constraint and audited from outside, which is what the runner placement check does; the final round itself is our own rule and no published source is claimed for it.

## D-31 The 900,000 run and verify fit the 160 MB Node cap; a stuck run is swept; verify is one snapshot

Decision: the run and verify no longer build one object per applicant and per seat. Applicants are read in key order batches of 10,000 straight into typed arrays (district indexes, flags, application time in microseconds) with one string per candidate id; seats are one sorted array per centre, shift and seat type (aggregated in PostgreSQL); the rule works on that form, the result is parallel arrays, and the hashes, the diff against the active seats (also read in batches, compared by binary search over the id order) and the inserts are streamed from it. The object form of `allocate` stays as a thin adapter, and a test checks that the compact engine returns exactly the result and input hash of the earlier object engine (kept under `test/reference`) on 1,000 random worlds. Compose keeps its one `NODE_OPTIONS: --max-old-space-size=160` for every service; no per-service override was needed. Measured on the host with that same flag (900,000 applicants, 1,500 centres, about 945,000 seats): first dry run 65 s with a peak heap of 99 MB, identical rerun 24.5 s with 118 MB, verify about 17 s with 115 MB; the numbers are logged by the worker and the API (`heapPeakMb`). A run stuck in `running` is failed by a sweeper in the API process once it was claimed more than `ALLOCATION_STALE_RUN_SECONDS` ago (default 1800, twice the 900 s transaction limit) and its row can be locked with SKIP LOCKED (a live worker holds that lock, so a live run is never swept); this frees the one-active-run index. The job consumer allows `MAX_RUN_ATTEMPTS + 1` deliveries so the last redelivery reaches the handler, whose give-up branch fails the run and raises the alert. Verify runs in one REPEATABLE READ read-only transaction and answers `match` only when the three hashes agree, the input hash equals the stored one and the recomputed unplaced list equals the table.

Why: at 900,000 the object form needed several hundred MB and ended in "JavaScript heap out of memory" under the compose cap, the worker restarted, the job came back and died again until the platform dead-lettered it with the run still `running`, which then refused every new run and every centre change. Giving the services a bigger heap would have hidden the problem on the reviewer's machine only if that machine had the memory. A verify that said `match` on changed input, or ignored the unplaced rows, proved less than its name.

Grounded in: Nygard, Release It! 2nd ed., Stability Patterns "Steady State" (do not let a long-running job accumulate memory; bound what stays in memory) and "Timeouts" (a stuck run must expire instead of blocking others); Kleppmann, DDIA (1st ed. Ch 7 "Transactions" section on snapshot isolation and repeatable read, 2nd ed. Ch 8): a consistent read of several tables needs one snapshot; Google, Site Reliability Engineering, Ch 22 "Addressing Cascading Failures" (section "Resource exhaustion"): a process that runs out of memory and restarts into the same work loops until the work is bounded. The heap numbers are our own measurement, host process with the compose flag, not inside a container.
