// Stub until P0-B merges: keeps the container alive, no work yet.
const service = process.env["SERVICE_NAME"] ?? "projector-stub";
const channel = process.env["CHANNEL"] ?? "";

process.stdout.write(`${service} projector stub running ${channel}\n`);
setInterval(() => undefined, 60_000);
