import { useMemo, useState, type CSSProperties } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, EmptyState, ErrorState, Field, KeyValue, Panel, Skeleton, SkeletonRegion } from "../../design";
import { ApiError } from "../../lib/api";
import { allocation, type AllocationRun, type OccupancyItem } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { DataTable, cap, LiveStamp, ProgressBar, ShortHash, Stat, StatusTag, TableSkeleton, fmtInt, useToast } from "./kit";

const PAGE = 10;
const SEATS = ["general", "ground", "scribe"] as const;

interface CentreRow {
  key: string;
  centreId: string;
  name: string;
  district: string;
  shiftId: string;
  seats: Record<(typeof SEATS)[number], { assigned: number; capacity: number }>;
  assigned: number;
  capacity: number;
}

function buildRows(items: OccupancyItem[], names: Map<string, { name: string; district: string }>): CentreRow[] {
  const map = new Map<string, CentreRow>();
  for (const it of items) {
    const key = `${it.centreId}|${it.shiftId}`;
    let row = map.get(key);
    if (!row) {
      const info = names.get(it.centreId);
      row = {
        key,
        centreId: it.centreId,
        name: info?.name ?? it.centreId,
        district: info?.district ?? "Not listed",
        shiftId: it.shiftId,
        seats: { general: { assigned: 0, capacity: 0 }, ground: { assigned: 0, capacity: 0 }, scribe: { assigned: 0, capacity: 0 } },
        assigned: 0,
        capacity: 0,
      };
      map.set(key, row);
    }
    row.seats[it.seatType] = { assigned: it.assigned, capacity: it.capacity };
    row.assigned += it.assigned;
    row.capacity += it.capacity;
  }
  return [...map.values()];
}

function RunPanel({ run, capacity, onVerify, verifying }: { run: AllocationRun; capacity: number; onVerify: () => void; verifying: boolean }) {
  const live = run.status === "queued" || run.status === "running";
  return (
    <Panel title="Latest run" className="ck-fade">
      <div className="ck-panel-head">
        <StatusTag status={run.status} />
        <span className="ck-hint">{run.kind === "full" ? "Full allocation" : "Amendment after a centre change"}</span>
        <Button variant="secondary" dense onClick={onVerify} loading={verifying}>
          Verify by rerunning
        </Button>
      </div>
      {capacity > 0 ? (
        <ProgressBar
          value={run.assigned}
          max={capacity}
          label="Seats assigned of total capacity"
          unit="seats"
          tone={run.status === "failed" ? "danger" : live ? "primary" : "success"}
        />
      ) : null}
      <KeyValue
        columns={2}
        items={[
          { label: "Run id", value: <ShortHash value={run.runId} label="Copy run id" /> },
          { label: "Seed", value: run.seed === null ? "Default" : String(run.seed), mono: true },
          { label: "Input hash", value: <ShortHash value={run.inputHash} label="Copy input hash" /> },
          { label: "Result hash", value: <ShortHash value={run.resultHash} label="Copy result hash" /> },
          { label: "Assigned", value: fmtInt(run.assigned), large: true },
          { label: "Unplaced", value: fmtInt(run.unplaced), large: true },
        ]}
      />
    </Panel>
  );
}

export function AllocationPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [seed, setSeed] = useState("");
  const [seedError, setSeedError] = useState<string | undefined>();
  const [district, setDistrict] = useState("all");
  const [shift, setShift] = useState("all");
  const [order, setOrder] = useState<"centre" | "fullest">("centre");
  const [page, setPage] = useState(0);

  const runs = useQuery({
    queryKey: ["alloc", "runs"],
    queryFn: ({ signal }) => allocation.runs(signal),
    refetchInterval: (q) => {
      const latest = q.state.data?.items[0];
      return latest && (latest.status === "queued" || latest.status === "running") ? 2000 : 10000;
    },
  });
  const running = !!runs.data?.items[0] && ["queued", "running"].includes(runs.data.items[0].status);
  const occ = useQuery({
    queryKey: ["alloc", "occupancy"],
    queryFn: ({ signal }) => allocation.occupancy(signal),
    refetchInterval: running ? 3000 : 15000,
  });
  const centres = useQuery({ queryKey: ["alloc", "centres"], queryFn: ({ signal }) => allocation.centres(signal), staleTime: 60_000 });
  const latest = runs.data?.items[0];
  const unplaced = useQuery({
    queryKey: ["alloc", "unplaced", latest?.runId, latest?.unplaced],
    queryFn: ({ signal }) => allocation.unplaced(signal),
    enabled: !!latest && latest.unplaced > 0,
  });

  const start = useMutation({
    mutationFn: (s?: number) => allocation.start(s),
    onSuccess: () => {
      toast("success", "Allocation run started. The panel below follows it.");
      void qc.invalidateQueries({ queryKey: ["alloc"] });
    },
    onError: (e) => toast("danger", e instanceof ApiError ? `The run was not started: ${e.detail}` : "The run was not started."),
  });
  const verify = useMutation({ mutationFn: () => allocation.verify() });

  const names = useMemo(() => new Map((centres.data?.centres ?? []).map((c) => [c.centreId, { name: c.name, district: c.district }])), [centres.data]);
  const allRows = useMemo(() => buildRows(occ.data?.items ?? [], names), [occ.data, names]);
  const districts = useMemo(() => [...new Set(allRows.map((r) => r.district))].sort(), [allRows]);
  const totalCap = allRows.reduce((n, r) => n + r.capacity, 0);
  const filtered = useMemo(() => {
    const f = allRows.filter((r) => (district === "all" || r.district === district) && (shift === "all" || r.shiftId === shift));
    return f.sort((a, b) =>
      order === "fullest"
        ? b.assigned / Math.max(1, b.capacity) - a.assigned / Math.max(1, a.capacity) || a.centreId.localeCompare(b.centreId)
        : a.centreId.localeCompare(b.centreId) || a.shiftId.localeCompare(b.shiftId),
    );
  }, [allRows, district, shift, order]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE));
  const cur = Math.min(page, pages - 1);
  const slice = filtered.slice(cur * PAGE, cur * PAGE + PAGE);
  const fullCount = allRows.filter((r) => r.capacity > 0 && r.assigned >= r.capacity).length;

  const submit = () => {
    if (seed.trim() === "") {
      setSeedError(undefined);
      start.mutate(undefined);
      return;
    }
    if (!/^-?\d+$/.test(seed.trim())) {
      setSeedError("Enter a whole number, or leave the seed empty to use the default.");
      return;
    }
    setSeedError(undefined);
    start.mutate(Number(seed.trim()));
  };

  return (
    <div className="ck-main ck-fade">
      <ConsoleHead
       
        title="Seat allocation"
        lead="Runs, verification and how full every centre is. The same seed always gives the same result hash."
      >
        <LiveStamp updatedAt={runs.dataUpdatedAt} everySec={running ? 2 : 10} fetching={runs.isFetching} onRefresh={() => void qc.invalidateQueries({ queryKey: ["alloc"] })} />
      </ConsoleHead>

      <>
        <Panel title="Start a run">
          <div className="ck-inline-field">
            <Field
              label="Seed"
              hint="Optional. Leave empty for the configured default."
              inputMode="numeric"
              mono
              value={seed}
              error={seedError}
              onChange={(e) => setSeed(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
              }}
            />
            <Button onClick={submit} loading={start.isPending}>
              Run allocation
            </Button>
          </div>
        </Panel>

        {verify.data ? (
          verify.data.match ? (
            <Banner tone="success" title="Identical: the result hash matches." role="status">
              <dl className="ck-kv-inline">
                <div>
                  <dt>Stored</dt>
                  <dd>
                    <ShortHash value={verify.data.storedHash} label="Copy stored hash" />
                  </dd>
                </div>
                <div>
                  <dt>Recomputed</dt>
                  <dd>
                    <ShortHash value={verify.data.recomputedHash} label="Copy recomputed hash" />
                  </dd>
                </div>
              </dl>
            </Banner>
          ) : (
            <Banner tone="danger" title="The rerun gave a different result. Do not publish seats until this is explained." role="alert">
              <dl className="ck-kv-inline">
                <div>
                  <dt>Stored</dt>
                  <dd>
                    <ShortHash value={verify.data.storedHash} label="Copy stored hash" />
                  </dd>
                </div>
                <div>
                  <dt>Recomputed</dt>
                  <dd>
                    <ShortHash value={verify.data.recomputedHash} label="Copy recomputed hash" />
                  </dd>
                </div>
              </dl>
            </Banner>
          )
        ) : null}
        {verify.isError ? <ErrorState error={verify.error} title="The verification could not run." onRetry={() => verify.mutate()} /> : null}

        {runs.isPending ? (
          <div style={{ "--skel-min": "380px" } as CSSProperties}>
          <SkeletonRegion label="Loading allocation runs">
            <div className="panel">
              <Skeleton w="20%" h={20} />
              <Skeleton h={10} />
              <Skeleton w="60%" h={16} />
              <Skeleton w="50%" h={16} />
            </div>
          </SkeletonRegion>
          </div>
        ) : runs.isError ? (
          <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
        ) : latest ? (
          <>
            <RunPanel run={latest} capacity={totalCap} onVerify={() => verify.mutate()} verifying={verify.isPending} />
            {latest.unplaced > 0 ? (
              <Banner tone="warning" title={`${fmtInt(latest.unplaced)} candidates could not be placed.`}>
                No free seat matched their needs. Add capacity in the centre list, then run allocation again.
              </Banner>
            ) : null}
          </>
        ) : (
          <EmptyState icon="clock" title="No allocation run yet.">
            Running it assigns every confirmed candidate a seat.
          </EmptyState>
        )}

        <section aria-labelledby="occ-h" className="stack">
          <div className="ck-panel-head">
            <h2 id="occ-h">Centre occupancy</h2>
          </div>
          {allRows.length > 0 ? (
            <dl className="ck-stats">
              <Stat label="Centre shifts" value={fmtInt(allRows.length)} />
              <Stat label="Seats assigned" value={fmtInt(allRows.reduce((n, r) => n + r.assigned, 0))} hint={`of ${fmtInt(totalCap)}`} />
              <Stat label="Full shifts" value={fmtInt(fullCount)} {...(fullCount > 0 ? { tone: "warning" as const } : {})} />
            </dl>
          ) : null}
          <div className="ck-filters">
            <div className="field">
              <label className="field-label" htmlFor="f-district">
                District
              </label>
              <select
                id="f-district"
                className="ck-select"
                value={district}
                onChange={(e) => {
                  setDistrict(e.target.value);
                  setPage(0);
                }}
              >
                <option value="all">All districts</option>
                {districts.map((d) => (
                  <option key={d}>{d}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="f-shift">
                Shift
              </label>
              <select
                id="f-shift"
                className="ck-select"
                value={shift}
                onChange={(e) => {
                  setShift(e.target.value);
                  setPage(0);
                }}
              >
                <option value="all">All shifts</option>
                {["S1", "S2", "S3"].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="f-order">
                Order
              </label>
              <select id="f-order" className="ck-select" value={order} onChange={(e) => setOrder(e.target.value as "centre" | "fullest")}>
                <option value="centre">By centre</option>
                <option value="fullest">Fullest first</option>
              </select>
            </div>
          </div>
          {occ.isPending ? (
            <TableSkeleton cols={[22, 12, 8, 22, 22, 22]} label="Loading centre occupancy" />
          ) : occ.isError ? (
            <ErrorState error={occ.error} onRetry={() => void occ.refetch()} />
          ) : allRows.length === 0 ? (
            <EmptyState icon="info" title="No centres are loaded.">
              Occupancy appears after centres are added and a run completes.
            </EmptyState>
          ) : (
            <>
              <DataTable label="Centre occupancy, scroll sideways if the table is wider than the screen" caption="Centre occupancy by shift" hideCaption>
                <thead>
                  <tr>
                    <th scope="col">Centre</th>
                    <th scope="col">District</th>
                    <th scope="col">Shift</th>
                    {SEATS.map((s) => (
                      <th key={s} scope="col">
                        {s[0]!.toUpperCase() + s.slice(1)} seats
                      </th>
                    ))}
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {slice.map((r) => {
                    const full = r.capacity > 0 && r.assigned >= r.capacity;
                    return (
                      <tr key={r.key}>
                        <td className="ck-wrap">
                          <strong>{r.name}</strong>
                          <br />
                          <span className="mono ck-muted">{r.centreId}</span>
                        </td>
                        <td>{r.district}</td>
                        <td className="mono-cell">{r.shiftId}</td>
                        {SEATS.map((s) => {
                          const x = r.seats[s];
                          const over = x.capacity > 0 && x.assigned >= x.capacity;
                          return (
                            <td key={s} style={{ minWidth: 150 }}>
                              {x.capacity === 0 ? (
                                <span className="ck-muted">None offered</span>
                              ) : (
                                <ProgressBar value={x.assigned} max={x.capacity} label={`${s} seats at ${r.name}, shift ${r.shiftId}`} tone={over ? "warning" : "primary"} />
                              )}
                            </td>
                          );
                        })}
                        <td>{full ? <StatusTag status="full" /> : <span className="mono">{r.capacity > 0 ? `${Math.round((r.assigned / r.capacity) * 100)}% used` : "No capacity"}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </DataTable>
              <div className="ck-pager">
                <span className="mono">
                  Rows {fmtInt(cur * PAGE + 1)} to {fmtInt(cur * PAGE + slice.length)} of {fmtInt(filtered.length)}
                </span>
                <span className="ck-row-actions">
                  <Button variant="secondary" dense disabled={cur === 0} onClick={() => setPage(cur - 1)}>
                    Previous
                  </Button>
                  <Button variant="secondary" dense disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>
                    Next
                  </Button>
                </span>
              </div>
            </>
          )}
        </section>

        {unplaced.data && unplaced.data.items.length > 0 ? (
          <section aria-labelledby="unp-h" className="stack">
            <h2 id="unp-h">Unplaced candidates</h2>
            <DataTable label="Unplaced candidate list" caption="Unplaced candidates" hideCaption>
              <thead>
                <tr>
                  <th scope="col">Candidate id</th>
                  <th scope="col">Reason</th>
                </tr>
              </thead>
              <tbody>
                {unplaced.data.items.slice(0, 12).map((u) => (
                  <tr key={`${u.candidateId}-${u.runId}`}>
                    <td className="mono-cell">{u.candidateId}</td>
                    <td>{cap(u.reason)}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
            {unplaced.data.items.length > 12 ? <p className="ck-hint">Showing 12 of {fmtInt(unplaced.data.items.length)} loaded.</p> : null}
          </section>
        ) : null}

        {runs.data && runs.data.items.length > 1 ? (
          <section aria-labelledby="hist-h" className="stack">
            <h2 id="hist-h">Run history</h2>
            <DataTable label="Allocation run history" caption="Allocation run history" hideCaption>
              <thead>
                <tr>
                  <th scope="col">Run</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">
                    Assigned
                  </th>
                  <th scope="col" className="num">
                    Unplaced
                  </th>
                  <th scope="col">Result hash</th>
                </tr>
              </thead>
              <tbody>
                {runs.data.items.slice(0, 8).map((r) => (
                  <tr key={r.runId}>
                    <td className="mono-cell">{r.runId.slice(0, 8)}</td>
                    <td>{r.kind === "full" ? "Full" : "Amendment"}</td>
                    <td>
                      <StatusTag status={r.status} />
                    </td>
                    <td className="num">{fmtInt(r.assigned)}</td>
                    <td className="num">{fmtInt(r.unplaced)}</td>
                    <td>
                      <ShortHash value={r.resultHash} label={`Copy result hash of run ${r.runId.slice(0, 8)}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </section>
        ) : null}
      </>
    </div>
  );
}
