# Contributing to ExamOS

## Commands

```
npm ci                      # install the workspace
npm run check               # typecheck, dash lint, clock lint, unit tests
npm run test:int            # integration suites (need the infrastructure up)
docker compose up -d --build
docker compose run --rm seed                     # demo data: 600 candidates
docker compose run --rm runner scenario 1 --seed 42
```

## Repository layout

npm workspaces: `packages/contracts`, `packages/platform`, `packages/testkit`, one package per service under `services/`, `simulators`, `tools/runner`, `web`. A map with one line per folder is in [docs/README.md](docs/README.md).

## Conventions

- **Contracts first.** Every event, job and API body has a zod schema in `packages/contracts`. Producers and consumers validate against the same schema. Add a field, never rename or remove one; a breaking change is a new event version with an upcaster.
- **One database per service.** A service never reads another service's tables. It learns facts from events.
- **State change plus event in one transaction.** Write through the outbox (`packages/platform`); never publish to the broker directly from a request handler.
- **Consumers are idempotent.** Handle every message through `handleOnce`, so a redelivery has no second effect.
- **Time comes from the clock module.** `Date.now()` and `new Date(` are banned outside `packages/platform/src/clock.ts` (and `web/src/lib/clock.ts` in the browser); `npm run lint:clock` enforces it.
- **Money and marks are exact.** Integer paise for money; PostgreSQL `numeric` for normalisation, one division, rounding half away from zero.
- **No em or en dash characters** anywhere in code, docs or commits; `npm run lint:dashes` enforces it.
- **Every invariant has an outside check.** A self-check in `/ops/invariants` is not enough; the scenario runner must read evidence the service cannot fake.

## Adding a service

Copy the structure of an existing one (`services/admitcard` is a small complete example): `src/api.ts` and `src/worker.ts` entry points, `src/db` with its Drizzle schema and migrations, `src/consumers`, `src/usecases`, `openapi.yaml`, unit tests next to the domain code and integration tests in `test/`. Declare its queues in the platform topology and add it to `docker-compose.yml`.

## Commits

Short, plain messages that say what changed ("add allocation stale-run sweeper"). Run `npm run check` before every commit.
