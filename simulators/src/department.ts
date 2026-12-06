// Stub until P0-B merges: the main session switches this to createApp.
import express from "express";

const app = express();
const service = process.env["SERVICE_NAME"] ?? "sim-department";
const port = Number(process.env["PORT"] ?? 4105);

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service });
});

// Built in wave 2. Until then the stub holds no state, so a reset has nothing to clear; the runner resets every simulator before a scenario.
if (process.env["CONTROL_API"] === "on") {
  app.post("/control/reset", (_req, res) => {
    res.json({ reset: true, stub: true });
  });
}

app.listen(port, () => {
  process.stdout.write(`${service} stub listening on ${port}\n`);
});
