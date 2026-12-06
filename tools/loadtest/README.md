# Load test

Result lookups and candidate status reads under load, run with k6 in a container.

Run (full stack, or only the parts a lookup needs: `postgres redis rabbitmq seaweedfs lookup lookup-projector web`):

```
docker compose -f docker-compose.yml -f tools/loadtest/compose.loadtest.yml run --rm loadtest
docker compose -f docker-compose.yml -f tools/loadtest/compose.loadtest.yml run --rm loadtest run /scripts/status.js
```

lookup runs as 3 replicas (`deploy.replicas` in docker-compose.yml, `LOOKUP_REPLICAS` changes it) behind an nginx upstream pool with kept-alive connections, so no extra file is needed for replicas.

Without the override file the run still works, but the edge limit per client IP (10 requests a second) answers 429 to almost everything, because k6 sends all traffic from one address. The override lifts that limit and puts lookup logging at `warn`.

## What it does

- `setup()` loads 100,000 synthetic results through `POST /control/synthetic-revision` on lookup (publish time one hour in the past), unless candidate 1 already reads as published. Candidate n has date of birth 1990-01-01 plus (n mod 9000) days. `COUNT` changes the number, `SKIP_PREPARE=1` skips the load.
- `lookup.js` calls `POST /public/results/lookup` through nginx: 90% valid pairs, 5% wrong date of birth, 5% unknown ids. Stages of a constant arrival rate of 100, 250, 500, 1,000, 2,000 and 3,000 a second, 60 s each, one after the other. Every stage is its own k6 scenario, so each has its own tag and its own numbers. `STAGES=100,500` and `STAGE_SECONDS=20` shorten the ramp.
- `status.js` calls `GET /me/status` as different candidates: 50, 100, 250, 500, 1,000 a second, 60 s each.
- A call is an error when the status is not the expected one (200 for a valid pair and 404 for the other two), when a valid pair does not come back as published, or when the request fails. Thresholds per stage: p95 under 200 ms, errors under 1%. A stage that drops iterations (k6 could not start requests at the target rate) is marked over.
- The summary prints p50, p95, p99, the error rate and the achieved rate per stage, and the knee: the first stage over a limit. The same numbers are written to `/results/lookup-summary.json` (and `status-summary.json`), which the override maps to `tools/loadtest/results/` on the host (ignored by git).

Numbers, with the machine description, go to `docs/operations.md`.
