import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, EmptyState, Icon, Skeleton, SkeletonRegion } from "../../design";
import { fmtInt } from "../../lib/format";
import { SHIFTS, admitcards, allocation, lookup, scanning, scoring, type AlertView } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { Badge, DataTable, LOOK, LiveStamp, ProgressBar, StatusTag, fmtAgo } from "./kit";

function Stage({
  n,
  title,
  loading,
  failed,
  badge,
  count,
  note,
  progress,
  to,
  linkLabel,
}: {
  n: number;
  title: string;
  loading: boolean;
  failed: boolean;
  badge?: ReactNode;
  count?: string;
  note?: string;
  progress?: { value: number; max: number; label: string; tone?: "primary" | "success" | "warning" | "danger" };
  to: string;
  linkLabel: string;
}) {
  return (
    <tr>
      <th scope="row" className="ck-stage-name">
        <span className="mono ck-stage-n">{n}</span> {title}
      </th>
      <td>{loading ? <Skeleton w={72} h={22} /> : failed ? <Badge look={LOOK["unreachable"]!} label="Not reachable" /> : badge}</td>
      <td className="ck-stage-progress">
        {loading ? (
          <SkeletonRegion label={`Loading ${title}`}>
            <Skeleton w="60%" h={20} />
          </SkeletonRegion>
        ) : failed ? (
          <span className="ck-hint">Not read</span>
        ) : (
          <>
            <span className="mono ck-stage-count">{count}</span>
            {progress ? <ProgressBar value={progress.value} max={progress.max} label={progress.label} tone={progress.tone ?? "primary"} hideText /> : null}
          </>
        )}
      </td>
      <td className="ck-stage-detail">
        {loading ? <Skeleton w="80%" h={16} /> : failed ? "This stage could not be read. The other stages are unaffected." : note}
      </td>
      <td className="ck-stage-action">
        <Link to={to} aria-label={`${linkLabel}: ${title}`}>
          {linkLabel}
        </Link>
      </td>
    </tr>
  );
}

function Gate({ pass, title, evidence, loading }: { pass: boolean | null; title: string; evidence: string; loading?: boolean }) {
  if (loading) {
    return (
      <li className="ck-check ck-check-loading" aria-hidden="true">
        <Skeleton w={20} h={20} />
        <div className="ck-check-skel">
          <Skeleton w="55%" h={20} />
          <Skeleton w="35%" h={16} />
        </div>
      </li>
    );
  }
  const state = pass === null ? "unknown" : pass ? "pass" : "fail";
  return (
    <li className={`ck-check ck-check-${state === "unknown" ? "info" : state}`}>
      <Icon name={pass === null ? "info" : pass ? "check" : "cross"} size={20} />
      <div>
        <p className="ck-check-title">
          {title}: <span>{pass === null ? "not known" : pass ? "met" : "not met"}</span>
        </p>
        <p className="ck-check-detail">{evidence}</p>
      </div>
    </li>
  );
}

function label(k: string): string {
  const t = k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_.]/g, " ").toLowerCase();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function OverviewPage() {
  const qc = useQueryClient();
  const alloc = useQuery({ queryKey: ["alloc", "runs"], queryFn: ({ signal }) => allocation.runs(signal), refetchInterval: 5000 });
  const cards = useQuery({ queryKey: ["cards", "runs"], queryFn: ({ signal }) => admitcards.runs(signal), refetchInterval: 5000 });
  const review = useQuery({ queryKey: ["review", "queue"], queryFn: ({ signal }) => scanning.queue(signal), refetchInterval: 5000 });
  const intake = useQuery({
    queryKey: ["scan", "intake"],
    queryFn: async ({ signal }) => Promise.all(SHIFTS.map((s) => scanning.intake(s, signal))),
    refetchInterval: 5000,
  });
  const pipe = useQuery({ queryKey: ["scoring", "pipeline"], queryFn: ({ signal }) => scoring.pipeline(signal), refetchInterval: 5000 });
  const revs = useQuery({ queryKey: ["scoring", "revisions"], queryFn: ({ signal }) => scoring.revisions(signal), refetchInterval: 5000 });
  const alerts = useQuery({ queryKey: ["ops", "alerts"], queryFn: ({ signal }) => lookup.alerts(signal), refetchInterval: 5000 });
  const overview = useQuery({ queryKey: ["lookup", "overview"], queryFn: ({ signal }) => lookup.overview(signal), refetchInterval: 5000 });

  const a = alloc.data?.items[0];
  const c = cards.data?.items[0];
  const openReviews = review.data?.items.length ?? 0;
  const closed = intake.data?.filter((i) => i.status === "closed").length ?? 0;
  const scoreable = intake.data?.reduce((n, i) => n + i.scoreable, 0) ?? 0;
  const runningPipe = pipe.data?.items.filter((r) => r.status === "running").length ?? 0;
  const failedPipe = pipe.data?.items.filter((r) => r.status === "failed").length ?? 0;
  const latestRev = [...(revs.data?.items ?? [])].sort((x, y) => y.revisionNo - x.revisionNo)[0];
  const top: AlertView[] = (alerts.data?.items ?? []).filter((x) => !x.acknowledged).slice(0, 5);
  const updated = Math.max(alloc.dataUpdatedAt, cards.dataUpdatedAt, pipe.dataUpdatedAt, review.dataUpdatedAt);
  const anyFetching = alloc.isFetching || cards.isFetching || pipe.isFetching || review.isFetching;
  const nothing = alloc.data && !a && cards.data && !c && pipe.data && pipe.data.items.length === 0;

  return (
    <div className="ck-main ck-fade">
      <ConsoleHead
       
        title="Pipeline overview"
        lead="Every stage from allocation to published results, and the conditions that must hold before results go out."
      >
        <LiveStamp updatedAt={updated} everySec={5} fetching={anyFetching} onRefresh={() => void qc.invalidateQueries()} />
      </ConsoleHead>

      {nothing ? (
        <EmptyState icon="info" title="No activity yet.">
          Load demo data with the seed command in the README, then start an allocation run.
        </EmptyState>
      ) : null}

      <h2 className="sr-only">Pipeline stages</h2>
      <DataTable label="Pipeline stages" caption="Pipeline stages" hideCaption fixed>
        <colgroup>
          <col style={{ width: 200 }} />
          <col style={{ width: 150 }} />
          <col style={{ width: 230 }} />
          <col />
          <col style={{ width: 150 }} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Stage</th>
            <th scope="col">Status</th>
            <th scope="col">Progress</th>
            <th scope="col">Detail</th>
            <th scope="col">
              <span className="sr-only">Action</span>
            </th>
          </tr>
        </thead>
        <tbody>
        <Stage
          n={1}
          title="Allocation"
          loading={alloc.isPending}
          failed={alloc.isError}
          badge={a ? <StatusTag status={a.status} /> : <StatusTag status="queued" />}
          count={a ? fmtInt(a.assigned) : "No run"}
          note={a ? `seats assigned, ${a.unplaced ? `${fmtInt(a.unplaced)} unplaced` : "everyone placed"}` : "Start a run to assign seats."}
          to="/admin/allocation"
          linkLabel="Open"
        />
        <Stage
          n={2}
          title="Admit cards"
          loading={cards.isPending}
          failed={cards.isError}
          badge={c ? <StatusTag status={c.status} /> : <StatusTag status="queued" />}
          count={c ? fmtInt(c.done) : "No run"}
          {...(c ? { note: `cards generated, ${fmtInt(c.pending)} pending` } : {})}
          {...(c ? { progress: { value: c.done, max: c.total, label: "Admit cards generated", tone: c.status === "completed" ? ("success" as const) : ("primary" as const) } } : {})}
          to="/admin/admit-cards"
          linkLabel="Open"
        />
        <Stage
          n={3}
          title="Intake and review"
          loading={review.isPending || intake.isPending}
          failed={review.isError && intake.isError}
          badge={openReviews > 0 ? <Badge look={LOOK["open"]!} label={`${fmtInt(openReviews)} to review`} /> : <StatusTag status={closed === SHIFTS.length ? "closed" : "open"} />}
          count={`${closed} of ${SHIFTS.length}`}
          note={`shifts closed, ${fmtInt(scoreable)} sheets ready, ${fmtInt(openReviews)} waiting for a reviewer`}
          to="/review"
          linkLabel="Open review queue"
        />
        <Stage
          n={4}
          title="Scoring"
          loading={pipe.isPending}
          failed={pipe.isError}
          badge={failedPipe ? <StatusTag status="failed" /> : runningPipe ? <StatusTag status="running" /> : <StatusTag status={pipe.data?.items.length ? "completed" : "queued"} />}
          count={fmtInt(pipe.data?.items.length ?? 0)}
          note={failedPipe ? `runs, ${failedPipe} failed: retry from the pipeline page` : runningPipe ? `runs, ${runningPipe} running now` : "runs, none in progress"}
          to="/admin/pipeline"
          linkLabel="Open"
        />
        <Stage
          n={5}
          title="Results"
          loading={revs.isPending}
          failed={revs.isError}
          badge={latestRev ? <StatusTag status={latestRev.status} /> : <StatusTag status="queued" />}
          count={latestRev ? `Revision ${latestRev.revisionNo}` : "No revision"}
          note={latestRev ? (latestRev.status === "draft" ? "Waiting for approval." : "Approved and scheduled.") : "A draft appears when the pipeline finishes."}
          to={latestRev ? `/admin/revisions/${latestRev.revisionNo}` : "/admin/revisions"}
          linkLabel="Open"
        />
        </tbody>
      </DataTable>

      <div className="ck-two">
        <section aria-labelledby="gate-h" className="stack">
          <h2 id="gate-h">Publication gate</h2>
          <ul className="ck-checklist" aria-label="Conditions before results are published" aria-busy={intake.isPending || review.isPending || pipe.isPending || revs.isPending}>
            <Gate
              loading={intake.isPending}
              pass={intake.data ? closed === SHIFTS.length : null}
              title="Intake closed for every shift"
              evidence={intake.data ? `${closed} of ${SHIFTS.length} shifts closed` : "Intake status could not be read."}
            />
            <Gate
              loading={review.isPending}
              pass={review.data ? openReviews === 0 : null}
              title="Review queue empty"
              evidence={review.data ? (openReviews ? `${fmtInt(openReviews)} sheets open` : "No sheet is waiting for a person") : "Review queue could not be read."}
            />
            <Gate
              loading={pipe.isPending}
              pass={pipe.data ? runningPipe === 0 && failedPipe === 0 && pipe.data.items.length > 0 : null}
              title="Scoring pipeline finished"
              evidence={pipe.data ? `${runningPipe} running, ${failedPipe} failed, ${pipe.data.items.length} total` : "Pipeline could not be read."}
            />
            <Gate
              loading={revs.isPending}
              pass={revs.data ? !!latestRev : null}
              title="A revision is built"
              evidence={revs.data ? (latestRev ? `Revision ${latestRev.revisionNo} is ${latestRev.status}` : "No revision exists yet") : "Revisions could not be read."}
            />
          </ul>
        </section>

        <section aria-labelledby="al-h" className="stack">
          <div className="ck-panel-head">
            <h2 id="al-h">Open alerts</h2>
            <Link to="/admin/ops?tab=alerts">All alerts</Link>
          </div>
          {alerts.isPending ? (
            <SkeletonRegion label="Loading alerts">
              <Skeleton h={48} />
              <Skeleton h={48} />
              <Skeleton h={48} />
            </SkeletonRegion>
          ) : alerts.isError ? (
            <Banner tone="warning" title="Alerts are not available right now.">
              The lookup service did not answer. Everything else on this page is unaffected.
            </Banner>
          ) : top.length === 0 ? (
            <EmptyState icon="check" title="No open alerts.">
              Nothing needs attention.
            </EmptyState>
          ) : (
            <ul className="ck-checklist" aria-label="Open alerts">
              {top.map((x) => (
                <li key={x.eventId} className={`ck-check ck-check-${x.severity === "critical" ? "fail" : x.severity === "warning" ? "warn" : "info"}`}>
                  <Icon name={x.severity === "info" ? "info" : "alert"} size={20} />
                  <div>
                    <p className="ck-check-title">
                      <span className="mono">{x.code}</span>
                    </p>
                    <p className="ck-check-detail">{x.message}</p>
                  </div>
                  <span className="mono ck-hint">{fmtAgo(x.occurredAt)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {overview.data && Object.keys(overview.data.counts).length > 0 ? (
        <section aria-labelledby="ct-h" className="stack">
          <h2 id="ct-h">Platform counts</h2>
          <dl className="ck-stats">
            {Object.entries(overview.data.counts).slice(0, 8).map(([k, v]) => (
              <div key={k} className="ck-stat">
                <dt>{label(k)}</dt>
                <dd>
                  <span className="ck-stat-value mono">{fmtInt(v)}</span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </div>
  );
}
