# Load test (frame)

Result lookups under load, run with k6 in a container. The script `lookup.js` is written by P2-A; this file says how it will be run and what it reports.

Run (full stack):

```
docker compose run --rm loadtest
```

What it does (PLAN.md I.3):

- loads 100,000 results through `POST /control/synthetic-revision` on lookup, with `publishAt` in the past
- ramps the arrival rate from 100 to 3,000 lookups per second in steps of 60 seconds against `POST /public/results/lookup` through nginx
- reports p50, p95, p99 and the error rate per step, and the step where latency or errors start to climb (the knee)
- repeats with scoring stopped, and with 1 against 3 lookup replicas
- a second script reads admit card status during generation

Numbers go to `docs/operations.md` with the machine description.
