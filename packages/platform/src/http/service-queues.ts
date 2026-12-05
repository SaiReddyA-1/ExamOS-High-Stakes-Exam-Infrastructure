// Queues each service consumes (TASKS "Ports, names, environment"). Dead letters are `<queue>.dlq`.
export const SERVICE_QUEUES: Record<string, string[]> = {
  registration: ["registration.events"],
  payments: ["payments.events"],
  allocation: ["allocation.events", "allocation.jobs"],
  admitcard: ["admitcard.events", "admitcard.generate"],
  scanning: ["scanning.ingest"],
  scoring: ["scoring.events", "scoring.jobs"],
  lookup: ["lookup.events"],
  notifications: ["notifications.events", "notify.sms", "notify.whatsapp", "notify.webhook"],
};

export const dlqOf = (queue: string): string => `${queue}.dlq`;

export function queuesOf(service: string, override?: string[]): string[] {
  return override ?? SERVICE_QUEUES[service] ?? [];
}
