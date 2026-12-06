# ExamOS documentation

Start here if you want to understand the system, not just run it. Suggested reading order:

| # | Document | Read it for | Time |
|---|---|---|---|
| 1 | [README](../README.md) | What ExamOS guarantees, screenshots, how to run it, honest status | 5 min |
| 2 | [ARCHITECTURE](ARCHITECTURE.md) | Diagrams: services and stores, one candidate's event flow, messaging topology, outbox and inbox | 10 min |
| 3 | [DESIGN](DESIGN.md) | The 15 system design principles as applied: where in the code, the alternative rejected, the cost accepted, the source | 25 min |
| 4 | [DECISIONS](DECISIONS.md) | Decision records (D-01 onward): each choice, why, what was turned down | 20 min |
| 5 | [TESTING](TESTING.md) | Test pyramid, the scenario runner and its PASS / FAIL / BLOCKED / NA rules, the invariants and their outside evidence, the run ledger | 15 min |
| 6 | [events](events.md) | The event catalogue: every event, producer, consumers and shape | reference |
| 7 | [solution](solution.md) | The full solution document: problem, requirements, design, trade-offs, known limits | 40 min |
| 8 | [CONTRIBUTING](../CONTRIBUTING.md) | Repository layout, commands, conventions, how to add a service or an event | 5 min |
| 9 | [SECURITY](../SECURITY.md) | Security model, demo credentials, known gaps | 5 min |

## Where things live in the code

| Area | Path |
|---|---|
| Shared contracts (events, jobs, API schemas, arithmetic) | `packages/contracts/src` |
| Platform (outbox, relay, inbox, bus topology, retries, clock, storage, ops endpoints) | `packages/platform/src` |
| Services (registration, payments, allocation, admitcard, scanning, scoring, lookup, notifications) | `services/<name>/src` and `services/<name>/openapi.yaml` |
| Simulators (payment gateway, scanning hub, SMS, WhatsApp, department) | `simulators/src` |
| Scenario runner and invariant checks | `tools/runner/src` |
| Load test | `tools/loadtest` |
| Web app | `web/src` (design system in `web/src/design`, screens in `web/src/features`) |
| Infrastructure (nginx) | `infra/` and `docker-compose.yml` |
