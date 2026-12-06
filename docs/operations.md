# Operations: load, scale and cost

This describes how ExamOS WOULD be deployed and run for admit card release and result day. Nothing here is deployed (the organisers asked for no hosting cost). Every measured number below comes from a run on one laptop and names its source. Where a number was not measured, the text says so. Planning assumptions are labelled "assumed" and are not measurements.

## 1. Where the numbers come from

Machine: 16 GB laptop, Intel i5-12450H (12 threads), Windows 11, Docker Desktop on WSL2. Every Node service runs with `--max-old-space-size=160` (a 160 MB heap cap). The whole platform (8 services, workers, PostgreSQL, Redis, RabbitMQ, object store, simulators) and the load generator shared this one machine, so every figure is a lower bound for a real server fleet, not a forecast.

Sources are reports in the build log (`final-plan/reports/`), the run ledger (`final-plan/TEST-LEDGER.jsonl`) and raw logs under `.tmp/`. Short names used below: P1-C, FIX-ALLOC (allocation), P1-D (admit cards), FIX-SCORING and P1-F (scoring), P2-A (lookup and k6), P2-B (notifications), G1-LITE and G1 (scenario runner), LT3 (newer lookup load test, `.tmp/main/g1/loadtest-lookup-summary.json`).

## 2. Measured results

### Allocation

| Size | Result | Source |
|---|---|---|
| 20,000 applicants | full run 1.61 s (load 126 ms, compute 109 ms, write 816 ms, events 559 ms); 19,795 placed, 205 unplaced; identical rerun 0.18 s, 0 rows written | P1-C |
| 20,000 applicants, integration test | every seat used, 1,400+ candidates correctly left unplaced (tight capacity) | FIX-ALLOC |
| 900,000 applicants, 1,500 centres, about 945,000 seats, heap cap 160 MB (host process, same V8 flag) | first run 65.0 s (load 5.1, compute 4.2, write 55.7), peak heap 99 MB | FIX-ALLOC, ledger `allocation-900k-dry-run` PASS |
| same, identical rerun | 24.5 s, 0 rows written, peak heap 118 MB | FIX-ALLOC |
| same, verify | about 17 s, peak heap 115 MB | FIX-ALLOC |

The 900,000 run was a host process with the compose heap cap, not inside Docker. It finished with 42 MB of margin at the worst point. Heap is sampled every 100 ms, so a very short spike could be missed; staying alive under the cap is the real proof. An earlier run on a quieter machine took 52.5 s (P1-C). The seat events (`seat.assigned`) flowing on to admit cards and lookup were not measured at 900,000.

### Admit cards

| Test | Result | Source |
|---|---|---|
| 3,000 cards, 2 workers, one killed at 40 percent, crash point after upload | PASS: 3,000 seated, 3,000 distinct valid cards, 3,000 PDFs present, no duplicates, no unexpected dead letters, peak queue depth 2,989; scenario time 215.7 s | G1-LITE (scenario 4, seed 1); a later full run took 379.5 s (G1 log `s4-seed1-g1.txt`) |
| 1,000 cards, worker killed at 40 percent | PASS, host processes 125 s, containers 73 s | P1-D |

Cards per minute was NOT measured on its own. The scenario times above include registering 3,000 applicants (15 to 40 confirmations a second on this laptop, G1-LITE) and waiting for queues. A floor can still be stated: if all 215.7 s were card work, 3,000 cards in 215.7 s is at least 13.9 cards a second for 2 workers, about 7 per worker per second. The real rate is higher, but this document uses the floor. Card jobs for 900,000 were not run, and P1-D notes that job creation for 900,000 needs to be chunked (this build inserts jobs and outbox rows in one transaction).

### Scoring and rescore

| Test | Result | Source |
|---|---|---|
| Scoring unit tests | 62 of 62; marks cross-checked against an independent oracle on 2,000 random sheets and keys | FIX-SCORING, P1-F |
| Scoring integration | 7 files, 32 tests pass; a revised key rescored in chunks of 500, worker killed mid chunk with one score per sheet and key, 3,000 score rows for 1,500 sheets at two key versions | FIX-SCORING, P1-F |
| Scenario 7, 800 sheets | INV4 holds: one score per sheet at the latest key, run counters equal done chunks | G1 log `s4-seed1-g1.txt` (invariant table) |

Rescore duration per sheet was NOT recorded, so no sheets per second is claimed. The design: 900,000 active sheets are cut into 1,800 chunks of 500 (set-based SQL), one queue job each, so rescore time is chunk time divided by worker count; chunk time is unmeasured.

### Lookup (k6, `tools/loadtest`, `lookup.js`, 60 s per stage)

First run, 1 lookup replica, through nginx without upstream keepalive (P2-A, ledger FAIL):

| target/s | achieved/s | p95 ms | error rate |
|---|---|---|---|
| 100 | 100 | 5.5 | 0% |
| 250 | 250 | 6.3 | 0% |
| 500 | 482 | 2150 | 3.8% |
| 1000 | 833 | 2841 | 49% |
| 2000 | 1287 | 2586 | 72% |
| 3000 | 1328 | 3207 | 74% |

Cause found: nginx opened a new upstream connection per request, which cost about 2.6 times the CPU per request in Node (P2-A diagnosis). Fixes: upstream keepalive in nginx and 3 lookup replicas.

After the fix, 3 replicas with keepalive, 100,000 ids (LT3, ledger entry commit f4e79a5, marked FAIL because the 2,000/s and 3,000/s stages miss the target):

| target/s | achieved/s | p95 ms | p99 ms | stage passes (p95 under 200 ms, errors under 1%) |
|---|---|---|---|---|
| 100 | 100 | 13.4 | 23.5 | yes |
| 250 | 250 | 12.5 | 21.0 | yes |
| 500 | 499 | 57.3 | 141.6 | yes |
| 1000 | 994 | 46.8 | 197.3 | yes |
| 2000 | 1958 | 659.7 | 1918.5 | no, p95 over 200 ms |
| 3000 | 2445 | 2732.6 | 4380.5 | no, 62.8% errors (nginx 503, load shed) |

Knee moved from 500 to 2,000 requests a second. The 0.5% error rate at the low stages is 600 demo ids that collide with synthetic ids and return 404 (checked in the ledger note); it is not a service error. At 3,000/s the platform sheds load with 503 instead of queueing without bound.

Not measured: Redis down fallback, a run with scoring running at the same time, status page at full 60 s stages beyond 250/s (P2-A "Not yet tested").

### Notifications

| Test | Result | Source |
|---|---|---|
| 3,000 results to notify, 10 percent opted in to WhatsApp, 2 SMS workers | nothing created before the publish minute; SMS ledger never above 100 accepted in any real second; vendor never saw above 100 calls in a second and refused none; spread over 20 seconds or more | P2-B (notifications-int 9 of 9) |
| Worker killed before and after the vendor call, 400 candidates each | 400 SMS rows, no duplicates, no failures | P2-B |
| 2 percent silent drops | every dropped candidate gets a WhatsApp send after the SMS timeout, none duplicated, unreached list empty | P2-B |

The 100 per second SMS limit is a shared Redis limiter (configured WhatsApp limit 80 per second). Throughput at 900,000 messages was not measured.

## 3. Arithmetic to 9,00,000 candidates

All inputs are the measured numbers above or the assumptions named.

**Allocation.** 65 s for the first run and 24.5 s for a rerun at 900,000 under a 160 MB heap. One worker is enough; the run is a batch, not a stream. Write is the long part (55.7 s). Allocation is run once per allocation window, not under live traffic.

**Admit card workers.** Floor rate 7 cards per worker per second (section 2). 900,000 cards divided by 7 is about 128,600 worker-seconds, so about 36 workers finish in 1 hour, about 18 in 2 hours, at the floor rate. With 4 jobs in flight per worker (prefetch 4) and a real rate above the floor, fewer are needed. This assumes PDF work scales linearly with workers and that PostgreSQL and the object store keep up with 7 times that many writes, which was not tested. Priorities mean a reissued card (priority 9) is not stuck behind the bulk run (priority 1).

**Lookup replicas on result day.** Per replica: 3 replicas sustained 994 requests a second at p95 46.8 ms and failed the target at 1,958 (LT3), so about 330 requests a second per replica with margin. This was on a laptop that also ran every other service, so it is conservative for dedicated hosts. Assumed traffic (not measured): 40 percent of 900,000 candidates look up in the first 10 minutes, which is 360,000 divided by 600 s = 600 per second on average, with a peak of 5 times the average, 3,000 per second. At 330 per replica that is 3,000 / 330 = 9.1, so 10 replicas, plus 2 for failure of a host, so 12. Each lookup reads Redis first (10 minute cache, key per revision and candidate) and PostgreSQL on a miss; behaviour with 12 replicas on a shared PostgreSQL read replica was not tested, so a second test at about 3,000 per second on real hosts is the first thing to do.

**Notification time.** SMS alone: 900,000 / 100 per second = 9,000 s = 150 minutes. In 30 minutes SMS can send 180,000. SMS plus WhatsApp at 100 plus 80 per second: 900,000 / 180 = 5,000 s = about 83 minutes. To send 900,000 in 30 minutes needs 500 messages a second in total. That needs either higher vendor limits or a staged send. This is why the build treats WhatsApp as the main channel for opted-in candidates and orders sends by priority (selected candidates first). The platform sends results in the order of a priority queue, and a candidate can always read the result on the lookup page without any message.

## 4. Deployment design

```
          clients
             |
     CDN and WAF (static web app, edge rate limits)
             |
   load balancer ---> nginx tier (keepalive pool, per-IP limits, 429/503 shedding)
             |
   +---------+---------+----------------------+
   | registration  payments  allocation  admitcard  scanning  scoring  notifications |  <- one container group each
   | lookup x N (stateless, scaled for result day)                                    |
   +---------+---------+----------------------+
        |           |             |              |
   PostgreSQL     Redis      RabbitMQ        object store
   (one server    (cache,    (3 node quorum  (S3 compatible,
   per busy       limiter,   cluster,        cards, sheet
   service,       test       durable queues) images)
   lookup read    clock)
   replica)
```

- **Services:** the same container image per service as in `docker-compose.yml`, deployed as containers on a managed container platform or a small Kubernetes cluster. API containers and worker containers scale separately. Autoscale workers on queue depth (`admitcard.generate`, `scoring.jobs`, notification queues), lookup on CPU and request rate.
- **PostgreSQL:** one managed server per service group that is busy (payments, registration plus allocation, scanning plus scoring, admit cards), each with a standby. Lookup reads a replica of its own read model database.
- **RabbitMQ:** 3 node quorum cluster. Queues are priority queues with prefetch limits; unconsumed messages stay on disk.
- **Object store:** S3 compatible bucket, cards and sheet images, private, signed URLs for download.
- **Edge:** per-IP limits at nginx (10 per second with burst 20 on login and lookup, built and tested), WAF rules and a CDN for the static web app. Lookup answers are per candidate and not cacheable at the CDN.
- **Secrets and config:** platform secret store, never in images. All services read the same environment schema.
- **Observability:** the built-in `/ops` endpoints (queue depth, dead letters, unsent events, invariant self-checks) feed dashboards and alerts.

## 5. Runbook

### A week before admit card release
1. Run allocation with the final seat data, then verify (`/admin/allocation/verify`): result match, input unchanged, unplaced list matches.
2. Check the dead letter queues and unpublished outbox are empty (`/ops/queues`, `/ops/outbox`).
3. Load test lookup and card generation on production size hosts; fix the first bottleneck.

### Admit card release
1. T minus 1 hour: scale card workers to the planned count (section 3); check each worker joins the queue.
2. Start the run (`POST /admin/admit-cards/runs`, one run at a time; a second returns 409). Watch rate, queue depth and dead letters on `/admin/admit-cards`.
3. A worker dies: nothing to do. Its unacknowledged jobs are redelivered, the PDF key is fixed per candidate and version, and one valid card per candidate is enforced by the database.
4. Queue depth not falling and workers idle: the sweeper re-sends lost jobs after 120 s; if it does not, check the broker and relay.
5. A candidate changes a photo or centre: a reissue job at priority 9 runs ahead of the bulk run; the old QR shows invalid.
6. Done when all valid cards exist (INV8 self-check) and the queue is empty. Scale workers back.

### Result day
1. T minus 24 hours: final key published, all sheets scored and the intake closed. The review queue must be empty. The pipeline builds the final revision; an operator approves it with the exact publish time (at least 60 seconds ahead).
2. T minus 2 hours: scale lookup to the planned replica count (about 12 for the assumed peak), warm the snapshot load (lookup loads the approved snapshot, hash and line count checked).
3. T minus 5 minutes: confirm `/ops/invariants` and `/admin/alerts` are clean on lookup, scoring and notifications. Nothing is visible before the publish time, because visibility is a read-time comparison with the stored publish minute.
4. T: results open. Watch lookup p95, 429 and 503 rates and Redis hit rate. If 503s rise, add replicas first; the platform sheds load rather than queueing.
5. Notification sends start at T in priority order, staying under the vendor limits. Watch the unreached list; SMS timeouts move candidates to WhatsApp automatically.
6. After: scale down, export the audit trail, keep the revision and snapshot hashes. A correction is a new revision with explanations per changed candidate.

### Failures
- Broker down: services keep writing events to the outbox; the relay publishes after recovery. Nothing is lost.
- Redis down: lookup falls back to PostgreSQL (built; not load tested).
- A poisoned message: counted to its dead letter queue after the attempt limit, with an alert; the queue keeps flowing.
- SMS vendor down: circuit breaker pauses after 5 failures for 30 s; WhatsApp fallback after the SMS timeout.

## 6. Monthly cost, rough

Assumed unit prices as of 6 December 2026, from public list price ranges, not quotes. They must be checked against the chosen provider before anyone relies on them. Exchange rate assumed 1 USD = 85 INR. Compute and storage use a mid-size cloud region.

| Item | Quiet month | Result month | Basis (assumed) |
|---|---|---|---|
| App containers (8 services, 2 copies each, small) | USD 150 | USD 150 | about 16 small containers |
| Lookup and card workers scaled up | 0 | USD 120 | about 12 lookup plus 36 workers for 1 to 2 days |
| Managed PostgreSQL, 4 servers with standby | USD 700 | USD 900 | mid-size instances, 1 to 2 days at larger size |
| RabbitMQ 3 node cluster, Redis | USD 250 | USD 300 | managed or small VMs |
| Object store (cards, sheet images) | USD 30 | USD 60 | about 1 to 2 TB, requests extra |
| Load balancer, CDN, WAF, egress | USD 80 | USD 250 | traffic dependent |
| Observability (logs, metrics) | USD 80 | USD 150 | |
| SMS, 900,000 messages | 0 | USD 2,100 | assumed INR 0.20 per message, the largest single cost |
| WhatsApp, opted-in share | 0 | USD 300 to 1,500 | assumed utility template price range; depends on opt-in share |
| **Total, rough** | **about USD 1,300** | **about USD 4,300 to 5,500** | |

The conclusion that survives any change in price: messaging dominates result month, and the fixed cost of a quiet month is dominated by PostgreSQL. A cheaper design for a quiet month is one standby for all services and 2 copies per service only for payments and lookup.

## 7. Limits

- All measurements are from one 16 GB laptop with the load generator on the same machine; real hardware will differ in both directions.
- Admit card rate, rescore speed, 900,000 job creation and 900,000 notification planning were not measured. Section 3 uses a floor rate for cards and labels assumptions.
- The 900,000 allocation run was a host process with the compose heap cap, not a container.
- The lookup test used 100,000 ids, not 900,000, and the peak traffic shape is assumed.
- The load test passed to 1,000 requests a second per target stage, failed at 2,000 and shed load at 3,000. No test ran with scoring or admit cards busy at the same time.
- SMS vendor limit of 100 per second is a configured simulator value, not a contract with a real vendor.
- Single RabbitMQ and PostgreSQL in the test, no failover test; the cluster design above is untested.
- Costs are assumptions, not quotes.
