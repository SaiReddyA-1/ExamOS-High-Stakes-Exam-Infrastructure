import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, EmptyState, ErrorState, Panel, Skeleton, SkeletonRegion } from "../../design";
import { ApiError } from "../../lib/api";
import { admitcards, ops, type CardRun } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { DataTable, LiveStamp, ProgressBar, Stat, StatusTag, fmtInt, useToast } from "./kit";

/** Cards per minute from the last two polls of the same run. Null until two samples exist. */
function useRate(run: CardRun | undefined, stamp: number): number | null {
  const last = useRef<{ id: string; done: number; t: number } | null>(null);
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => {
    if (!run || !stamp) return;
    const prev = last.current;
    if (prev && prev.id === run.runId && stamp > prev.t && run.done >= prev.done) {
      const perMin = ((run.done - prev.done) / (stamp - prev.t)) * 60000;
      if (run.done !== prev.done) setRate(Math.round(perMin));
      else if (run.status === "completed") setRate(0);
    } else if (!prev || prev.id !== run.runId) setRate(null);
    last.current = { id: run.runId, done: run.done, t: stamp };
  }, [run, stamp]);
  return rate;
}

export function AdmitCardsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const runs = useQuery({
    queryKey: ["cards", "runs"],
    queryFn: ({ signal }) => admitcards.runs(signal),
    refetchInterval: (q) => (q.state.data?.items[0]?.status === "running" ? 2000 : 10000),
  });
  const latest = runs.data?.items[0];
  const running = latest?.status === "running";
  const queues = useQuery({
    queryKey: ["cards", "queues"],
    queryFn: ({ signal }) => ops.queues("admitcard", signal),
    refetchInterval: running ? 3000 : 10000,
  });
  const rate = useRate(latest, runs.dataUpdatedAt);
  const start = useMutation({
    mutationFn: () => admitcards.start(),
    onSuccess: (r) => {
      toast("success", `Admit card run started for ${fmtInt(r.total)} candidates.`);
      void qc.invalidateQueries({ queryKey: ["cards"] });
    },
    onError: (e) => toast("danger", e instanceof ApiError ? `The run was not started: ${e.detail}` : "The run was not started."),
  });

  const dead = (queues.data?.queues ?? []).filter((q) => q.name.endsWith(".dlq")).reduce((n, q) => n + q.ready, 0);
  const waiting = (queues.data?.queues ?? []).filter((q) => !q.name.endsWith(".dlq")).reduce((n, q) => n + q.ready, 0);
  const inFlight = (queues.data?.queues ?? []).filter((q) => !q.name.endsWith(".dlq")).reduce((n, q) => n + q.unacked, 0);
  const left = latest ? Math.max(0, latest.total - latest.done) : 0;
  const eta = rate && rate > 0 && left > 0 ? Math.ceil(left / rate) : null;

  return (
    <div className="ck-main ck-fade">
      <ConsoleHead eyebrow="Controller" title="Admit card runs" lead="Cards are generated in the background after allocation. Progress here follows the run every 2 seconds while it works.">
        <LiveStamp updatedAt={runs.dataUpdatedAt} everySec={running ? 2 : 10} fetching={runs.isFetching} onRefresh={() => void qc.invalidateQueries({ queryKey: ["cards"] })} />
        <Button onClick={() => start.mutate()} loading={start.isPending}>
          Start run
        </Button>
      </ConsoleHead>

      {runs.isPending ? (
        <SkeletonRegion label="Loading admit card runs">
          <div className="panel">
            <Skeleton w="25%" h={20} />
            <Skeleton h={10} />
            <div style={{ display: "flex", gap: 24 }}>
              <Skeleton w="20%" h={40} />
              <Skeleton w="20%" h={40} />
              <Skeleton w="20%" h={40} />
            </div>
          </div>
        </SkeletonRegion>
      ) : runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
      ) : !latest ? (
        <EmptyState icon="clock" title="No admit card run yet.">
          Start one after allocation completes. Every candidate with a seat and no valid card gets one.
        </EmptyState>
      ) : (
        <Panel title={latest.status === "running" ? "Run in progress" : "Latest run"} className="ck-fade">
          <div className="ck-panel-head">
            <StatusTag status={latest.status} />
            <span className="mono ck-muted">{latest.runId}</span>
          </div>
          <ProgressBar
            value={latest.done}
            max={latest.total}
            label="Admit cards generated"
            unit="cards"
            tone={latest.status === "completed" ? "success" : "primary"}
          />
          <dl className="ck-stats">
            <Stat label="Generated" value={fmtInt(latest.done)} {...(latest.status === "completed" ? { tone: "success" as const } : {})} />
            <Stat label="Pending" value={fmtInt(latest.pending)} />
            <Stat label="Rate" value={rate === null ? "Measuring" : `${fmtInt(rate)} / min`} hint={eta ? `about ${eta} min left` : undefined} />
            <Stat label="Dead letters" value={fmtInt(dead)} tone={dead > 0 ? "danger" : "success"} hint={dead > 0 ? "needs a person" : "none"} />
          </dl>
          {latest.pending > 0 && latest.status === "completed" ? (
            <Banner tone="warning" title={`${fmtInt(latest.pending)} cards are still pending.`}>
              The sweeper retries cards that have waited more than 2 minutes. Check dead letters in Operations if this number does not fall.
            </Banner>
          ) : null}
        </Panel>
      )}

      <section aria-labelledby="q-h" className="stack">
        <h2 id="q-h">Card queue</h2>
        {queues.isPending ? (
          <SkeletonRegion label="Loading queue depth">
            <Skeleton h={64} />
          </SkeletonRegion>
        ) : queues.isError ? (
          <Banner tone="danger" title="The admit card queue could not be read." role="alert">
            Run progress above is still correct. Queue depth is read from a separate route.
          </Banner>
        ) : (
          <>
            <dl className="ck-stats">
              <Stat label="Waiting in queue" value={fmtInt(waiting)} />
              <Stat label="Being generated" value={fmtInt(inFlight)} />
              <Stat label="Dead letters" value={fmtInt(dead)} tone={dead > 0 ? "danger" : undefined} />
              <Stat
                label="Unsent events"
                value={fmtInt(queues.data?.outbox?.unpublished ?? 0)}
                hint={queues.data?.outbox?.oldestAgeMs ? `oldest ${Math.round(queues.data.outbox.oldestAgeMs / 1000)} s` : "outbox is clear"}
              />
            </dl>
            <DataTable label="Admit card queues" caption="Admit card queues" hideCaption>
              <thead>
                <tr>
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
                </tr>
              </thead>
              <tbody>
                {queues.data?.queues.map((q) => (
                  <tr key={q.name}>
                    <td className="mono-cell">{q.name}</td>
                    <td className="num">{fmtInt(q.ready)}</td>
                    <td className="num">{fmtInt(q.unacked)}</td>
                    <td className="num">{fmtInt(q.consumers)}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </>
        )}
      </section>

      {runs.data && runs.data.items.length > 1 ? (
        <section aria-labelledby="ch-h" className="stack">
          <h2 id="ch-h">Earlier runs</h2>
          <DataTable label="Earlier admit card runs" caption="Earlier admit card runs" hideCaption>
            <thead>
              <tr>
                <th scope="col">Run</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">
                  Generated
                </th>
                <th scope="col" className="num">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {runs.data.items.slice(1, 8).map((r) => (
                <tr key={r.runId}>
                  <td className="mono-cell">{r.runId.slice(0, 8)}</td>
                  <td>
                    <StatusTag status={r.status} />
                  </td>
                  <td className="num">{fmtInt(r.done)}</td>
                  <td className="num">{fmtInt(r.total)}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        </section>
      ) : null}
    </div>
  );
}
