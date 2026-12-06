import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, EmptyState, ErrorState } from "../../design";
import { ApiError } from "../../lib/api";
import { fmtDateTime } from "../../lib/format";
import { OPS_SERVICES, lookup, ops, settleAll, type AlertView, type OpsService, type QueueDepth, type SelfCheck } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { Badge, ConfirmDialog, DataTable, LOOK, LiveStamp, ShortHash, Stat, StatusTag, TableSkeleton, Tabs, fmtAgo, fmtInt, useTab, useToast } from "./kit";

const TABS = ["queues", "alerts", "invariants"];

/* ---------- queues and dead letters ---------- */

interface QueueRow {
  service: OpsService;
  queue: QueueDepth;
  dead: number;
}

function QueuesTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const [target, setTarget] = useState<QueueRow | null>(null);
  const q = useQuery({
    queryKey: ["ops", "queues"],
    queryFn: () => settleAll(OPS_SERVICES, (s) => ops.queues(s)),
    refetchInterval: 3000,
  });
  const requeue = useMutation({
    mutationFn: (r: QueueRow) => ops.requeue(r.service, r.queue.name),
    onSuccess: (res, r) => {
      toast("success", `${fmtInt(res.requeued)} messages moved from ${r.queue.name}.dlq back to ${r.queue.name}.`);
      setTarget(null);
      void qc.invalidateQueries({ queryKey: ["ops", "queues"] });
    },
  });

  const results = q.data ?? [];
  const rows: QueueRow[] = results.flatMap((r) =>
    (r.data?.queues ?? [])
      .filter((x) => !x.name.endsWith(".dlq"))
      .map((x) => ({ service: r.service, queue: x, dead: r.data?.queues.find((d) => d.name === `${x.name}.dlq`)?.ready ?? 0 })),
  );
  const down = results.filter((r) => r.error);
  const totalReady = rows.reduce((n, r) => n + r.queue.ready, 0);
  const totalDead = rows.reduce((n, r) => n + r.dead, 0);
  const unsent = results.reduce((n, r) => n + (r.data?.outbox?.unpublished ?? 0), 0);

  return (
    <div className="stack" role="tabpanel" id="panel-queues" aria-labelledby="tab-queues">
      <LiveStamp updatedAt={q.dataUpdatedAt} everySec={3} fetching={q.isFetching} onRefresh={() => void q.refetch()} />
      {q.isPending ? (
        <TableSkeleton cols={[14, 30, 10, 10, 10, 14]} label="Loading queues" />
      ) : (
        <>
          <dl className="ck-stats">
            <Stat label="Services reachable" value={`${results.length - down.length} of ${results.length}`} tone={down.length ? "danger" : "success"} />
            <Stat label="Messages ready" value={fmtInt(totalReady)} />
            <Stat label="Dead letters" value={fmtInt(totalDead)} tone={totalDead ? "danger" : "success"} hint={totalDead ? "needs a person" : "none"} />
            <Stat label="Unsent events" value={fmtInt(unsent)} hint="in service outboxes" tone={unsent ? "warning" : undefined} />
          </dl>
          {totalDead > 0 ? (
            <Banner tone="danger" title={`${fmtInt(totalDead)} messages could not be processed and were set aside.`}>
              Requeue a queue once the cause is fixed. Requeued messages start again with their attempt count reset.
            </Banner>
          ) : null}
          <div className="ck-fade">
            <DataTable label="Queues and dead letters, scroll sideways if the table is wider than the screen" caption="Queues and dead letters by service">
              <thead>
                <tr>
                  <th scope="col">Service</th>
                  <th scope="col">Queue</th>
                  <th scope="col" className="num">
                    Ready
                  </th>
                  <th scope="col" className="num">
                    In flight
                  </th>
                  <th scope="col" className="num">
                    Consumers
                  </th>
                  <th scope="col" className="num">
                    Dead letters
                  </th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {results.flatMap((r) => {
                  if (r.error)
                    return [
                      <tr key={r.service} className="ck-row-down">
                        <td>{r.service}</td>
                        <td colSpan={5}>
                          <span className="badge-hint">
                            <Badge look={LOOK["unreachable"]!} />
                            <span>
                              Not reachable{r.error.status ? ` (HTTP ${r.error.status})` : ""}. Other services are still shown.
                            </span>
                          </span>
                        </td>
                        <td />
                      </tr>,
                    ];
                  const mine = rows.filter((x) => x.service === r.service);
                  if (mine.length === 0)
                    return [
                      <tr key={r.service}>
                        <td>{r.service}</td>
                        <td colSpan={6} className="ck-muted">
                          This service reports no queues.
                        </td>
                      </tr>,
                    ];
                  return mine.map((x) => (
                    <tr key={`${x.service}-${x.queue.name}`}>
                      <td>{x.service}</td>
                      <td className="mono-cell">{x.queue.name}</td>
                      <td className="num">{fmtInt(x.queue.ready)}</td>
                      <td className="num">{fmtInt(x.queue.unacked)}</td>
                      <td className="num">{fmtInt(x.queue.consumers)}</td>
                      <td className="num">{x.dead > 0 ? <strong style={{ color: "var(--danger-text)" }}>{fmtInt(x.dead)}</strong> : "0"}</td>
                      <td>
                        {x.dead > 0 ? (
                          <Button variant="secondary" dense onClick={() => setTarget(x)} aria-label={`Requeue dead letters of ${x.queue.name}`}>
                            Requeue
                          </Button>
                        ) : (
                          <span className="ck-muted">None to requeue</span>
                        )}
                      </td>
                    </tr>
                  ));
                })}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
      <ConfirmDialog
        open={!!target}
        title={target ? `Requeue ${target.queue.name}` : "Requeue"}
        confirmLabel={target ? `Requeue ${target.queue.name}` : "Requeue"}
        typed={target?.queue.name ?? ""}
        typedLabel="Type the queue name to confirm"
        busy={requeue.isPending}
        error={requeue.isError ? <Banner tone="danger" title={requeue.error instanceof ApiError ? requeue.error.detail : "The requeue failed."} role="alert" /> : undefined}
        onConfirm={() => target && requeue.mutate(target)}
        onClose={() => {
          setTarget(null);
          requeue.reset();
        }}
      >
        <p>
          Up to 100 dead letters of <span className="mono">{target?.queue.name}</span> in the {target?.service} service go back to the live queue. If the cause is not fixed they
          will be set aside again.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/* ---------- alerts ---------- */

function AlertsTab() {
  const q = useQuery({ queryKey: ["ops", "alerts"], queryFn: ({ signal }) => lookup.alerts(signal), refetchInterval: 5000 });
  const items: AlertView[] = [...(q.data?.items ?? [])].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt));
  const open = items.filter((a) => !a.acknowledged);
  const trace = (a: AlertView) => (typeof a.context["traceId"] === "string" ? (a.context["traceId"] as string) : null);
  return (
    <div className="stack" role="tabpanel" id="panel-alerts" aria-labelledby="tab-alerts">
      <LiveStamp updatedAt={q.dataUpdatedAt} everySec={5} fetching={q.isFetching} onRefresh={() => void q.refetch()} />
      {q.isPending ? (
        <TableSkeleton cols={[12, 18, 40, 16, 14]} label="Loading alerts" />
      ) : q.isError ? (
        <ErrorState error={q.error} title="Alerts could not be loaded." onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="check" title="No alerts.">
          Nothing needs attention. New alerts appear here within seconds.
        </EmptyState>
      ) : (
        <>
          <dl className="ck-stats">
            <Stat label="Open" value={fmtInt(open.length)} tone={open.length ? "warning" : "success"} />
            <Stat label="Critical" value={fmtInt(open.filter((a) => a.severity === "critical").length)} tone={open.some((a) => a.severity === "critical") ? "danger" : undefined} />
            <Stat label="Acknowledged" value={fmtInt(items.length - open.length)} />
          </dl>
          <div className="ck-fade">
            <DataTable label="Alerts, scroll sideways if the table is wider than the screen" caption="Alerts, newest first">
              <thead>
                <tr>
                  <th scope="col">Severity</th>
                  <th scope="col">Code</th>
                  <th scope="col">Message</th>
                  <th scope="col">When</th>
                  <th scope="col">Trace id</th>
                </tr>
              </thead>
              <tbody>
                {items.map((a) => (
                  <tr key={a.eventId}>
                    <td>
                      <Badge look={LOOK[a.severity]!} />
                      {a.acknowledged ? <> <Badge look={{ tone: "neutral", icon: "check", label: "Acknowledged" }} /></> : null}
                    </td>
                    <td className="mono-cell">{a.code}</td>
                    <td className="ck-wrap">{a.message}</td>
                    <td className="nowrap-cell" title={fmtDateTime(a.occurredAt)}>
                      {fmtAgo(a.occurredAt)}
                    </td>
                    <td>{trace(a) ? <ShortHash value={trace(a)} label={`Copy trace id of alert ${a.code}`} /> : <span className="ck-muted">None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
    </div>
  );
}

/* ---------- invariants ---------- */

type InvState = "holds" | "violated" | "unchecked";
interface InvRow {
  id: string;
  name: string;
  state: InvState;
  checked: number;
  violations: number;
  services: string[];
  sample: unknown[];
}

function mergeInvariants(results: Array<{ service: OpsService; data: SelfCheck[] | null }>): InvRow[] {
  const map = new Map<string, InvRow>();
  for (const r of results) {
    for (const c of r.data ?? []) {
      const row = map.get(c.id) ?? { id: c.id, name: c.name, state: "unchecked" as InvState, checked: 0, violations: 0, services: [], sample: [] };
      row.checked += c.checked;
      row.violations += c.violations;
      row.services.push(r.service);
      if (!c.ok || c.violations > 0) {
        row.state = "violated";
        row.sample.push(...c.sample.slice(0, 2));
      } else if (c.checked > 0 && row.state !== "violated") row.state = "holds";
      map.set(c.id, row);
    }
  }
  return [...map.values()].sort((a, b) => Number(a.id.replace(/\D/g, "")) - Number(b.id.replace(/\D/g, "")));
}

function InvariantsTab() {
  const q = useQuery({ queryKey: ["ops", "invariants"], queryFn: () => settleAll(OPS_SERVICES, (s) => ops.invariants(s)), staleTime: 0 });
  const results = q.data ?? [];
  const rows = mergeInvariants(results);
  const down = results.filter((r) => r.error);
  const holds = rows.filter((r) => r.state === "holds").length;
  const bad = rows.filter((r) => r.state === "violated").length;
  return (
    <div className="stack" role="tabpanel" id="panel-invariants" aria-labelledby="tab-invariants">
      <div className="ck-panel-head">
        <LiveStamp updatedAt={q.dataUpdatedAt} fetching={q.isFetching} />
        <Button variant="secondary" dense loading={q.isFetching} onClick={() => void q.refetch()}>
          Check again
        </Button>
      </div>
      {q.isPending ? (
        <TableSkeleton rows={10} cols={[8, 38, 14, 10, 20]} label="Running invariant checks" />
      ) : rows.length === 0 ? (
        <EmptyState icon="info" title="No invariant results.">
          {down.length === results.length ? "No service answered. Check that the stack is running, then check again." : "The services reported no checks yet."}
        </EmptyState>
      ) : (
        <>
          <dl className="ck-stats">
            <Stat label="Holds" value={fmtInt(holds)} tone={holds ? "success" : undefined} hint={`of ${rows.length} reported`} />
            <Stat label="Violated" value={fmtInt(bad)} tone={bad ? "danger" : undefined} />
            <Stat label="Not checked" value={fmtInt(rows.length - holds - bad)} hint="nothing to examine yet" />
            <Stat label="Services reachable" value={`${results.length - down.length} of ${results.length}`} tone={down.length ? "danger" : undefined} />
          </dl>
          {down.length ? (
            <Banner tone="warning" title="Some services did not answer.">
              Not reachable: {down.map((d) => d.service).join(", ")}. Their checks are missing from the board below.
            </Banner>
          ) : null}
          <div className="ck-fade">
            <DataTable label="Invariant board, scroll sideways if the table is wider than the screen" caption="Invariants reported by the services">
              <thead>
                <tr>
                  <th scope="col">No.</th>
                  <th scope="col">Invariant</th>
                  <th scope="col">State</th>
                  <th scope="col" className="num">
                    Rows examined
                  </th>
                  <th scope="col" className="num">
                    Violations
                  </th>
                  <th scope="col">Reported by</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="mono-cell">{r.id}</td>
                    <td className="ck-wrap">
                      {r.name}
                      {r.sample.length > 0 ? <SampleList rows={r.sample.slice(0, 3)} /> : null}
                    </td>
                    <td>
                      <StatusTag status={r.state} />
                    </td>
                    <td className="num">{fmtInt(r.checked)}</td>
                    <td className="num">{fmtInt(r.violations)}</td>
                    <td className="mono-cell">{r.services.join(", ")}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
    </div>
  );
}

/** Violating rows as plain lines: a muted field name, then its value in mono. No raw JSON. */
function SampleList({ rows }: { rows: unknown[] }) {
  const words = (k: string) => k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.]/g, " ").toLowerCase();
  return (
    <ul className="ck-sample" aria-label="Rows that violate this invariant">
      {rows.map((row, i) => (
        <li key={i}>
          {row !== null && typeof row === "object" ? (
            Object.entries(row as Record<string, unknown>).map(([k, v]) => (
              <span key={k} className="ck-sample-pair">
                <span className="ck-muted">{words(k)}</span> <span className="mono">{typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}</span>
              </span>
            ))
          ) : (
            <span className="mono">{String(row)}</span>
          )}
        </li>
      ))}
    </ul>
  );
}

/* ---------- page ---------- */

export function OpsPage() {
  const tab = useTab(TABS);
  return (
    <div className="ck-main ck-fade">
      <ConsoleHead
       
        title="Operations"
        lead="Queues and dead letters across the services, alerts raised by the platform, and the invariants every service checks about its own data."
      />
      <Tabs label="Operations sections" active={tab} tabs={[{ id: "queues", label: "Queues and dead letters" }, { id: "alerts", label: "Alerts" }, { id: "invariants", label: "Invariants" }]} />
      {tab === "queues" ? <QueuesTab /> : tab === "alerts" ? <AlertsTab /> : <InvariantsTab />}
    </div>
  );
}
