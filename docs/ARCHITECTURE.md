# Architecture detail

The README has the four overview diagrams. This page adds the process-level view and the tables behind them. Everything here is read from `docker-compose.yml`, `infra/`, `packages/contracts` and `packages/platform`.

## Processes and what each one consumes

Every Node process runs the same image with a different command. Every process that writes events or jobs also runs its own outbox relay. Event consumers live in the api process (or the projector for lookup); job consumers live in the worker processes.

```mermaid
flowchart LR
  subgraph REGS["registration"]
    R1["api"]
  end
  subgraph PAYS["payments"]
    P1["api and reconciler"]
  end
  subgraph ALLS["allocation"]
    A1["api"]
    A2["worker"]
  end
  subgraph ADMS["admitcard"]
    D1["api"]
    D2["worker, 2 copies"]
  end
  subgraph SCNS["scanning"]
    S1["api"]
    S2["ingest worker"]
  end
  subgraph SCRS["scoring"]
    C1["api"]
    C2["worker, 2 copies"]
  end
  subgraph LOKS["lookup"]
    L1["api, 3 replicas"]
    L2["projector"]
  end

  R1 ---|"consumes"| QR["registration.events"]
  P1 ---|"consumes"| QP["payments.events"]
  A1 ---|"consumes"| QA["allocation.events"]
  A2 ---|"consumes"| JA["allocation.jobs"]
  D1 ---|"consumes"| QD["admitcard.events"]
  D2 ---|"consumes"| JD["admitcard.generate"]
  S2 ---|"consumes"| JS["scanning.ingest"]
  C1 ---|"consumes"| QC["scoring.events"]
  C2 ---|"consumes"| JC["scoring.jobs"]
  L2 ---|"consumes"| QL["lookup.events and lookup.critical"]
```

Scanning consumes no events, only its ingest jobs. Lookup's api runs as 3 replicas by default (`LOOKUP_REPLICAS`) behind nginx and consumes nothing; its projector consumes both lookup queues with prefetch 20. The notifications service has an api and three channel workers (sms, whatsapp, webhook) in the compose file. In this tree they only declare the topology, including the `notifications.events`, `notify.sms`, `notify.whatsapp` and `notify.webhook` queues, so those queues are not drained (the runner's quiet-wait skips them through `QUIESCE_IDLE_QUEUES`). The working service, with SMS and WhatsApp sending, receipts, timeouts and fallback, is built on a separate branch and not merged yet; department webhooks are not built.

## nginx

The web container serves the built React app and proxies `/api/<service>/<path>` to `<service>:<port>` (registration 4001, payments 4002, allocation 4003, admitcard 4004, scanning 4005, scoring 4006, lookup 4007, notifications 4008). Upstreams are resolved when a request arrives, so nginx keeps serving while a service is down and answers 503 with `Retry-After`.

| Route | Limit |
|---|---|
| `/api/registration/auth/login` | per client IP, `PUBLIC_RATE_LIMIT` (compose: 10r/s), burst `PUBLIC_RATE_BURST` (20), then 429 |
| `/api/lookup/public/*` (result lookup and QR verify) | same zone and limits |
| every other route | no edge limit (services keep their own per-candidate failed-attempt limits) |

## What Redis holds

Redis is a helper, not a source of truth: no data of record lives there (persistence is off, `volatile-lru`, 256 MB).

| Keys | Owner | Purpose |
|---|---|---|
| `ph:clock:offset_ms` | platform | the movable business clock offset used by tests and the runner |
| `ph:inflight:*` | platform | marks for messages whose handler has started, used to count a crash redelivery |
| `ph:faults`, `ph:faults:count:*`, `ph:faults:fired:*` | platform | fault plans and crash points for scenarios |
| `ph:rl:*` | platform | short fixed-window rate-limit counters |
| `ph:login:fail:id:*`, `ph:login:fail:ip:*`, `ph:login:spray:*` | registration | failed-login counters and password-spray detection |
| `lf:*`, `cand:*`, `res:<revision>:<candidate>` | lookup | failed-attempt counter per candidate id (counted in memory while Redis does not answer); cached date-of-birth hash per candidate; cached result body per revision and candidate (the revision number is in the key, and only revisions past the publish gate are ever cached). A cache miss or a Redis outage reads PostgreSQL. |

## Object storage buckets

| Bucket | Written by | Read by |
|---|---|---|
| `photos` | registration | admitcard (to draw the card) |
| `admit-cards` | admitcard | lookup (candidate download) |
| `sheets` | scanning (stored at `sheets/<sha256>`) | scanning ingest worker and reviewer views |
| `snapshots` | scoring (NDJSON result snapshot per revision) | lookup (loads the approved revision) |

## Databases

PostgreSQL 17 runs as one instance. `infra/postgres/init.sql` creates one database and one login per service (registration, payments, allocation, admitcard, scanning, scoring, lookup, notifications); a login owns only its own database. Each database also holds that service's `outbox` and `inbox` tables.

## Simulators

| Simulator | State today |
|---|---|
| `sim-gateway` | full payment gateway: charges, status queries, refunds, signed callbacks, fault switches and a ledger |
| `sim-hub` | full scanning hub: builds sheets from a seed, declares manifests, uploads, breaks and resumes on command, keeps a ledger |
| `sim-sms`, `sim-whatsapp`, `sim-department` | stubs in this tree that answer `/health` and `/control/reset`. Full SMS and WhatsApp simulators (fault switches, ledgers) are on the unmerged notifications branch; the department simulator stays a stub until department webhooks exist |

The runner and the demo seed are the same CLI (`tools/runner`): `seed --profile demo` fills the system, scenarios drive it with fault injection.
