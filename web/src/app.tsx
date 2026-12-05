import { useEffect, useState } from "react";

const SERVICES = [
  "registration",
  "payments",
  "allocation",
  "admitcard",
  "scanning",
  "scoring",
  "lookup",
  "notifications",
] as const;

type State = "checking" | "up" | "down";

async function probe(service: string): Promise<State> {
  try {
    const res = await fetch(`/api/${service}/health`);
    return res.ok ? "up" : "down";
  } catch {
    return "down";
  }
}

export function App() {
  const [states, setStates] = useState<Record<string, State>>({});

  useEffect(() => {
    SERVICES.forEach((service) => {
      void probe(service).then((state) => setStates((prev) => ({ ...prev, [service]: state })));
    });
  }, []);

  return (
    <main>
      <h1>ParikshaHub</h1>
      <p>Service status (placeholder page until the real screens land).</p>
      <ul>
        {SERVICES.map((service) => (
          <li key={service}>
            <span>{service}</span>
            <strong>{states[service] ?? "checking"}</strong>
          </li>
        ))}
      </ul>
    </main>
  );
}
