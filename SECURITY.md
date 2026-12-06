# Security

ExamOS is a portfolio and assessment project. It is not deployed and handles no real candidate data. The security model is still taken seriously, and the gaps are listed openly.

## Model

- **Authorisation on the server, deny by default.** Every route mounts a role check (`requireRole`) or an API key check (`requireApiKey`); a few routes are deliberately public (result lookup, QR verify, health, the public self-check summary).
- **Another candidate's data answers NOT_FOUND**, never FORBIDDEN, so ids cannot be probed.
- **Results stay sealed** for everyone, staff included, until the published minute. The gate is applied at read time in lookup.
- **Gateway callbacks are HMAC-signed** and verified against the raw request body.
- **Rate limits at the edge.** nginx limits login and public lookup per client IP; registration also limits failed date-of-birth guesses.
- **Least data.** Events carry ids, not personal details. Notification text is specified to carry no marks and no personal data beyond the candidate id (the notifications service is in progress). Logs carry trace ids, not query strings or personal data.
- **Content-addressed storage.** Answer sheet images are stored under their sha256, so a stored file cannot be swapped silently.

## Demo credentials

Every password and key in `docker-compose.yml` and `.env.example` is a demo value named `dev-only-...`. They are not secrets. `CONTROL_API=on` and `CLOCK_MODE=controllable` expose test-only endpoints for the demo and the scenario runner; a real deployment turns both off. The staff sign-in page shows the demo accounts only when the web build sets `VITE_DEMO_LOGINS=true`.

## Known gaps

These are tracked in the README's honest status section:

- The gateway callback signature has no timestamp, so a captured callback can be replayed (a valid replay is absorbed by the dedupe row).
- The login failure limiter reads before it counts, so a parallel burst can get a few extra guesses (nginx still limits each address).
- The payments summary casts the ledger total to `int`.

## Reporting

Open a GitHub issue, or use GitHub's private vulnerability reporting on this repository if it is enabled.
