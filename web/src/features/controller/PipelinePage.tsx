import { Fragment, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, EmptyState, ErrorState, Icon, MonoId } from "../../design";
import { ApiError } from "../../lib/api";
import { scoring, type PipelineRun, type PipelineStep } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { DataTable, cap, LiveStamp, ProgressBar, Stat, StatusTag, TableSkeleton, fmtInt, useToast } from "./kit";

const STEP_LABEL: Record<string, string> = {
  normalise: "Normalise marks across shifts",
  build_revision: "Build the result revision",
  "build revision": "Build the result revision",
};

function chunks(step: string): { done: number; total: number } | null {
  const m = /^rescore (\d+)\/(\d+) chunks$/.exec(step);
  return m ? { done: Number(m[1]), total: Number(m[2]) } : null;
}

function StepRow({ s }: { s: PipelineStep }) {
  const c = chunks(s.step);
  const cls = s.status === "done" ? "done" : s.status === "failed" ? "failed" : s.status === "running" ? "running" : "pending";
  const title = c ? "Rescore every sheet against the new key" : (STEP_LABEL[s.step] ?? s.step);
  return (
    <li className="ck-tl-item">
      <span className={`ck-tl-icon ck-tl-${cls}`}>
        <Icon name={s.status === "done" ? "check" : s.status === "failed" ? "cross" : s.status === "running" ? "progress" : "clock"} size={20} />
      </span>
      <div>
        <div className="ck-tl-head">
          <span className="ck-tl-title">{title}</span>
          <StatusTag status={s.status} />
          {s.attempts > 0 ? <span className="ck-tl-meta">
              <span className="mono">{s.attempts}</span> {s.attempts === 1 ? "attempt" : "attempts"}
            </span> : null}
        </div>
        {c ? (
          <div style={{ maxWidth: 360, marginTop: 6 }}>
            <ProgressBar
              value={c.done}
              max={Math.max(1, c.total)}
              label="Rescore chunks finished"
              unit="chunks"
              tone={s.status === "failed" ? "danger" : s.status === "done" ? "success" : "primary"}
            />
          </div>
        ) : null}
        {s.error ? <p className="ck-check-detail" style={{ color: "var(--danger-text)", marginTop: 4 }}>{cap(s.error)}</p> : null}
      </div>
    </li>
  );
}

function RunRow({ run, open, onToggle, onRetry, retrying }: { run: PipelineRun; open: boolean; onToggle: () => void; onRetry: () => void; retrying: boolean }) {
  const failed = run.steps.find((s) => s.status === "failed");
  const doneN = run.steps.filter((s) => s.status === "done").length;
  return (
    <Fragment>
      <tr>
        <td data-label="Trigger" className="ck-wrap">
          <button type="button" className="ck-expand" aria-expanded={open} aria-controls={`run-${run.id}`} onClick={onToggle}>
            <Icon name="chevronRight" size={16} />
            <span>{cap(run.trigger)}</span>
          </button>
        </td>
        <td data-label="Status">
          <StatusTag status={run.status} />
        </td>
        <td data-label="Steps done" className="num">
          {doneN} of {run.steps.length}
        </td>
        <td data-label="Run" className="mono-cell">{run.id.slice(0, 8)}</td>
        <td data-label="Action">
          {failed ? (
            <Button variant="secondary" dense loading={retrying} onClick={onRetry} aria-label={`Retry failed step of ${run.trigger}`}>
              Retry failed step
            </Button>
          ) : (
            <span className="ck-muted">Nothing to retry</span>
          )}
        </td>
      </tr>
      {open ? (
        <tr id={`run-${run.id}`} className="ck-subrow">
          <td colSpan={5}>
            <ol className="ck-timeline" aria-label={`Steps of ${run.trigger}`}>
              {run.steps.map((s, i) => (
                <StepRow key={`${s.step}-${i}`} s={s} />
              ))}
            </ol>
            <p className="ck-hint">
              Run id <MonoId value={run.id} label="Copy run id" />
            </p>
          </td>
        </tr>
      ) : null}
    </Fragment>
  );
}

export function PipelinePage() {
  const qc = useQueryClient();
  const toast = useToast();
  const [override, setOverride] = useState<Record<string, boolean>>({});
  const q = useQuery({
    queryKey: ["scoring", "pipeline"],
    queryFn: ({ signal }) => scoring.pipeline(signal),
    refetchInterval: (query) => (query.state.data?.items.some((r) => r.status === "running") ? 3000 : 10000),
  });
  const retry = useMutation({
    mutationFn: (id: string) => scoring.retry(id),
    onSuccess: () => {
      toast("success", "The failed step was queued again. This page follows it.");
      void qc.invalidateQueries({ queryKey: ["scoring", "pipeline"] });
    },
    onError: (e) => toast("danger", e instanceof ApiError ? `The retry was not accepted: ${e.detail}` : "The retry was not accepted."),
  });

  const items = q.data?.items ?? [];
  const running = items.filter((r) => r.status === "running").length;
  const failed = items.filter((r) => r.status === "failed").length;
  const isOpen = (r: PipelineRun) => override[r.id] ?? r.status === "failed";
  const toggle = (r: PipelineRun) => setOverride((o) => ({ ...o, [r.id]: !isOpen(r) }));

  return (
    <div className="ck-main ck-fade">
      <ConsoleHead
       
        title="Scoring pipeline"
        lead="Publishing an answer key starts a run: rescore every sheet, normalise across shifts, then build a result revision."
      >
        <LiveStamp updatedAt={q.dataUpdatedAt} everySec={running ? 3 : 10} fetching={q.isFetching} onRefresh={() => void q.refetch()} />
      </ConsoleHead>

      {q.isPending ? (
        <TableSkeleton cols={[40, 14, 12, 12, 22]} label="Loading pipeline runs" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="clock" title="No pipeline run yet.">
          Publishing a key starts one.
        </EmptyState>
      ) : (
        <>
          <dl className="ck-stats">
            <Stat label="Runs" value={fmtInt(items.length)} />
            <Stat label="Running" value={fmtInt(running)} {...(running ? { tone: "warning" as const } : {})} />
            <Stat label="Failed" value={fmtInt(failed)} tone={failed ? "danger" : "success"} hint={failed ? "retry below" : "none"} />
            <Stat label="Completed" value={fmtInt(items.filter((r) => r.status === "completed").length)} />
          </dl>
          <div className="ck-fade">
            <DataTable label="Pipeline runs, scroll sideways if the table is wider than the screen" caption="Pipeline runs, newest first" stack>
              <thead>
                <tr>
                  <th scope="col">Trigger</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num">
                    Steps done
                  </th>
                  <th scope="col">Run</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <RunRow
                    key={r.id}
                    run={r}
                    open={isOpen(r)}
                    onToggle={() => toggle(r)}
                    onRetry={() => retry.mutate(r.id)}
                    retrying={retry.isPending && retry.variables === r.id}
                  />
                ))}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
    </div>
  );
}
