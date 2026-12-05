// Stub until P0-B merges: keeps the container alive, no work yet.
const service = process.env["SERVICE_NAME"] ?? "worker-stub";
const channel = process.env["CHANNEL"] ?? "";

process.stdout.write(`${service} worker stub running ${channel}\n`);
setInterval(() => undefined, 60_000);
