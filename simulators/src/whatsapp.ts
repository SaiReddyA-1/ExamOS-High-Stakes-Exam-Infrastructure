// Stub until P0-B merges: the main session switches this to createApp.
import express from "express";

const app = express();
const service = process.env["SERVICE_NAME"] ?? "sim-whatsapp";
const port = Number(process.env["PORT"] ?? 4103);

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service });
});

app.listen(port, () => {
  process.stdout.write(`${service} stub listening on ${port}\n`);
});
