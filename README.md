# ParikshaHub

Exam operations platform: registration, payments, seat allocation, admit cards, scanning, scoring, result lookup and notifications, built as eight services plus simulators for the outside parties. This is the first version of the README; later packages extend it.

## Run the full stack

Needs Docker with about 8 GB of memory.

```
docker compose up -d --build
docker compose ps
```

Open http://localhost:8080/ for the web app. Each service answers at `http://localhost:8080/api/<service>/health` (registration, payments, allocation, admitcard, scanning, scoring, lookup, notifications). The RabbitMQ management UI is at http://localhost:15672.

| Component | Host port |
|---|---|
| web (nginx) | 8080 |
| services | 4001 to 4008 |
| simulators (gateway, sms, whatsapp, hub, department) | 4101 to 4105 |
| RabbitMQ management | 15672 |

Scale a worker: `docker compose up -d --scale admitcard-worker=3`.
Stop everything and keep the data: `docker compose down`.

Today every service is a stub that only answers `/health`.

## Demo credentials

Every password and key in `docker-compose.yml` and `.env.example` is a demo value named `dev-only-...`. They are not secrets. `CONTROL_API=on` and `CLOCK_MODE=controllable` expose test-only endpoints and exist only for the demo and the tests.

## Checks

```
npm ci
npm run check
```

`check` runs the type check, the dash lint, the clock lint and the unit tests.
