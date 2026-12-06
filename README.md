# ExamOS

**High-stakes exam infrastructure, Engineered for proof, not promises.**

A government recruitment exam has no second chance: a candidate charged twice, an answer sheet lost between the exam hall and the scanner, or a mark that changes without explanation is a public failure. ExamOS runs the whole exam lifecycle (registration, fee payment, seat allocation, admit cards, answer sheet scanning, scoring and result publication) as an event-driven system of independent services, and it proves its guarantees by attacking them: a scenario runner injects gateway timeouts, duplicate callbacks, killed workers and broken uploads, then checks every invariant against evidence the services cannot fake.

> Status: first version. The core lifecycle services, the platform layer and the scenario runner are built and integrated; public result lookup, notifications and the full web UI are the next wave. See [Status](#status) for exactly what passes today.

## What it guarantees

Each guarantee is an invariant with an automated check that reads outside evidence (database state, simulator ledgers, object storage), never the service's own claim.

| Invariant | Plain words | How it is enforced |
|---|---|---|
| INV1 | A candidate pays the exam fee exactly once, even when the gateway times out, declines, or sends the same callback many times | Payment attempts with idempotency keys, HMAC-verified callbacks, reconciliation against the gateway, automatic refund of any extra charge |
| INV2 | No seat is ever overfilled, and every accessibility need (scribe, ground floor) lands on a seat of the right type | Database foreign key on seat and seat type, partial unique index on active seats |
| INV3 | Every applicant has exactly one active seat or an explicit unplaced record, and the same input always gives the same allocation | Pure, deterministic allocation function (no clock, no randomness, code-unit sorting), result hash stored per run |
| INV4 | Every answer sheet scanned at a hub reaches scoring exactly once; nothing is lost or double counted | Content-addressed storage (sha256 keys), idempotent ingest, intake close that refuses while any sheet is unaccounted for |
| INV5 | Published marks are computed from the final answer key, with normalisation done in exact decimal arithmetic | numeric(48,24) arithmetic, one division, half away from zero rounding, revisions built from one consistent snapshot |
| INV7 | A published result never changes silently: every change between revisions carries an explanation, and an approved snapshot is immutable | Revisions diffed against the last approved one, hash of each approved snapshot checked later |
| INV8 | Every allocated candidate gets exactly one admit card, even if card workers crash mid-run | Idempotent card jobs, sweeper for stale jobs, one card per candidate and version |

## Architecture

```
            web (React)  --  nginx (rate limits on login and public lookup)
                               |
   +----------+----------+-----+------+-----------+----------+-----------+
registration payments  allocation   admitcard   scanning   scoring    lookup, notifications
   |          |          |            |           |          |         (next wave)
   +----------+----------+-----+------+-----------+----------+
                     RabbitMQ (events, jobs, retry tiers, dead letters)
        PostgreSQL (one database per service), Redis, S3-compatible storage
   simulators: payment gateway, scanning hub, SMS, WhatsApp, department
```

- **Database per service.** Services never read each other's tables; they share facts through versioned events.
- **Transactional outbox.** A state change and the event announcing it commit in one transaction; a relay publishes in order. No "saved but never announced" and no "announced but rolled back".
- **Idempotent consumers.** Every handler runs through an inbox table, so at-least-once delivery gives exactly-once effects.
- **Retry tiers and dead letters.** Ordinary errors retry with growing delays and dead-letter after five attempts; infrastructure outages do not burn attempts; a message that crashes its worker five times is quarantined.
- **Contracts first.** Events, jobs and API shapes live in one shared package (zod schemas); producers and consumers validate against the same source.
- **Injectable clock.** Every time-dependent rule reads one clock module, so tests can move time, and a lint bans direct use of the system clock.

## Numbers measured so far

| What | Result |
|---|---|
| Seat allocation, 20,000 applicants | 1.6 s; identical rerun 0.2 s with zero rows written |
| Seat allocation, 9,00,000 applicants (dry run, Node heap capped at 160 MB) | first run 65 s, identical rerun 24.5 s, verify 17 s, peak heap 118 MB |
| Admit cards, worker killed at 40% of 1,000 | exactly 1,000 cards, none duplicated |
| Unit tests | 831 passing |

Measured on a 16 GB laptop with host processes; in-stack measurements follow with the next gate.

## Status

| Part | State |
|---|---|
| Platform (outbox, inbox, bus topology, retries, clock, storage, ops endpoints) | built, 78 integration tests |
| Registration, payments | built, integration tests passing |
| Seat allocation | built, integration tests passing, 9,00,000 scale run passing |
| Admit cards | built, integration tests passing |
| Scanning (hub uploads, attendance, intake close) | built, integration tests passing |
| Scoring (keys, revisions, normalisation, publication) | built, integration tests passing |
| Scenario runner | built; scenario 1 (pay once despite gateway faults) passes against the full stack; scenarios 2, 4, 7 and 10 are being brought up against the full stack |
| Public result lookup, notifications, full web UI, live proof page | next wave |

## Run it

Needs Docker with about 8 GB of memory.

```
docker compose up -d --build
docker compose ps
```

Open http://localhost:8080/ for the web app. Each service answers at `http://localhost:8080/api/<service>/health`. The RabbitMQ management UI is at http://localhost:15672.

Run a scenario with fault injection and a fixed seed:

```
docker compose run --rm runner scenario 1 --seed 42
```

| Component | Host port |
|---|---|
| web (nginx) | 8080 |
| services | 4001 to 4008 |
| simulators (gateway, sms, whatsapp, hub, department) | 4101 to 4105 |
| RabbitMQ management | 15672 |

Scale a worker: `docker compose up -d --scale admitcard-worker=3`. Stop and keep the data: `docker compose down`.

## Demo credentials

Every password and key in `docker-compose.yml` and `.env.example` is a demo value named `dev-only-...`. They are not secrets. `CONTROL_API=on` and `CLOCK_MODE=controllable` expose test-only endpoints and exist only for the demo and the tests.

## Checks

```
npm ci
npm run check
```

`check` runs the type check, a lint that bans em and en dashes, the clock lint and the unit tests.

## Documents

- [docs/solution.md](docs/solution.md): the full solution document (problem, requirements, design, trade-offs).
- [docs/DECISIONS.md](docs/DECISIONS.md): decision records, each grounded in a named source.
- [docs/events.md](docs/events.md): the event catalogue.

## Stack

TypeScript on Node.js (Express 5), React 19 with Vite, PostgreSQL 17 with Drizzle, Redis 7, RabbitMQ 4, SeaweedFS (S3 API), Docker Compose, Vitest and fast-check.
