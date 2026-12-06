import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EmptyState, ErrorState, PageHeading, buttonClass } from "../../design";
import { scanning } from "../controller/api";
import { Badge, DataTable, LiveStamp, Stat, TableSkeleton, fmtInt } from "../controller/kit";
import "./reviewer.css";

const REASON = {
  unreadable: { look: { tone: "warning", icon: "alert", label: "Unreadable marks" }, hint: "The machine could not read some answers." },
  conflict: { look: { tone: "danger", icon: "cross", label: "Conflicting readings" }, hint: "Two readings of this sheet disagree." },
} as const;

export function ReviewQueuePage() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["review", "queue"],
    queryFn: ({ signal }) => scanning.queue(signal),
    refetchInterval: 10_000,
  });
  const items = q.data?.items ?? [];
  const byShift = ["S1", "S2", "S3"].map((s) => [s, items.filter((i) => i.shiftId === s).length] as const);
  const title = q.data ? `Review queue (${items.length})` : "Review queue";
  return (
    <div className="rv-page rv-fade">
      <div className="ck-head">
        <PageHeading
          title="Review queue"
          documentTitle={title}
          lead="Sheets the machine could not settle. Open one, check the flagged answers against the paper, then resolve it."
        />
        <div className="ck-head-actions">
          <LiveStamp updatedAt={q.dataUpdatedAt} everySec={10} fetching={q.isFetching} onRefresh={() => void qc.invalidateQueries({ queryKey: ["review", "queue"] })} />
        </div>
      </div>

      {q.isPending ? (
        <TableSkeleton cols={[26, 10, 18, 22, 14]} label="Loading the review queue" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState icon="check" title="The review queue is empty.">
          Nothing is waiting for a person. New sheets appear here by themselves.
        </EmptyState>
      ) : (
        <>
          <dl className="ck-stats">
            <Stat label="Waiting" value={fmtInt(items.length)} tone="warning" hint="open sheets" />
            {byShift.map(([s, n]) => (
              <Stat key={s} label={`Shift ${s}`} value={fmtInt(n)} />
            ))}
            <Stat label="Conflicts" value={fmtInt(items.filter((i) => i.reason === "conflict").length)} hint="two readings disagree" />
          </dl>
          <div className="ck-fade">
            <DataTable label="Sheets waiting for review, scroll sideways if the table is wider than the screen" caption="Sheets waiting for review" stack>
              <thead>
                <tr>
                  <th scope="col">Sheet</th>
                  <th scope="col">Shift</th>
                  <th scope="col">Candidate</th>
                  <th scope="col">Why it is here</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => (
                  <tr key={it.sheetId}>
                    <td data-label="Sheet" className="mono-cell">{it.sheetId.slice(0, 13)}</td>
                    <td data-label="Shift" className="mono-cell">{it.shiftId}</td>
                    <td data-label="Candidate" className={it.candidateId ? "mono-cell" : "nowrap-cell"}>{it.candidateId ?? <span className="ck-muted">Not printed on sheet</span>}</td>
                    <td data-label="Why it is here" className="ck-wrap">
                      <span className="badge-hint">
                        <Badge look={REASON[it.reason].look} />
                        <span className="ck-hint">{REASON[it.reason].hint}</span>
                      </span>
                    </td>
                    <td data-label="Action">
                      <Link
                        className={buttonClass("secondary", true)}
                        to={`/review/sheets/${it.sheetId}`}
                        aria-label={`Open sheet ${it.sheetId.slice(0, 8)} for review`}
                      >
                        Open
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </div>
        </>
      )}
      <p className="ck-hint">This list refreshes every 10 seconds while the tab is visible.</p>
    </div>
  );
}
