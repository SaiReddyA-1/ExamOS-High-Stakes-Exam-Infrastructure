import { useState, type CSSProperties } from "react";
import { Link, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Countdown, EmptyState, ErrorState, Field, Icon, KeyValue, Panel, Skeleton, SkeletonRegion, buttonClass } from "../../design";
import { requestMeta } from "../../lib/api";
import { browserNowMs, dateFromMs } from "../../lib/clock";
import { fmtDateTime, fmtPublishAt } from "../../lib/format";
import { useAuth } from "../../lib/auth";
import { approveRevision, scoring, type GateBlocker, type RevisionDetail } from "./api";
import { ConsoleHead } from "./ConsoleLayout";
import { ConfirmDialog, DataTable, LiveStamp, ShortHash, StatusTag, TableSkeleton, fmtInt, useToast } from "./kit";

const KIND: Record<string, string> = { provisional: "Provisional", final: "Final", correction: "Correction" };

/* ---------- list ---------- */

export function RevisionsPage() {
  const q = useQuery({ queryKey: ["scoring", "revisions"], queryFn: ({ signal }) => scoring.revisions(signal), refetchInterval: 8000 });
  const items = q.data?.items ?? [];
  const sorted = [...items].sort((a, b) => b.revisionNo - a.revisionNo);
  return (
    <div className="ck-main ck-fade">
      <ConsoleHead
       
        title="Result revisions"
        lead="Each revision is a full set of results built from one answer key. Approving one schedules when candidates can see it."
      >
        <LiveStamp updatedAt={q.dataUpdatedAt} everySec={8} fetching={q.isFetching} onRefresh={() => void q.refetch()} />
      </ConsoleHead>
      {q.isPending ? (
        <TableSkeleton cols={[8, 14, 30, 12, 18, 10]} label="Loading revisions" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : sorted.length === 0 ? (
        <EmptyState icon="clock" title="No revision yet.">
          A draft appears when the pipeline finishes.
        </EmptyState>
      ) : (
        <DataTable label="Result revisions, scroll sideways if the table is wider than the screen" caption="Revision history, newest first">
          <thead>
            <tr>
              <th scope="col">Revision</th>
              <th scope="col">Kind</th>
              <th scope="col">Reason</th>
              <th scope="col">Status</th>
              <th scope="col">Publishes</th>
              <th scope="col" className="num">
                Entries
              </th>
              <th scope="col">Replaces</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.revisionNo}>
                <td className="mono-cell">
                  <Link to={`/admin/revisions/${r.revisionNo}`} aria-label={`Open revision ${r.revisionNo}`}>
                    Revision {r.revisionNo}
                  </Link>
                </td>
                <td>{KIND[r.kind] ?? r.kind}</td>
                <td className="ck-wrap">{r.reason}</td>
                <td>
                  <StatusTag status={r.status} />
                </td>
                <td className={r.publishAt ? "mono-cell" : "nowrap-cell"}>{r.publishAt ? fmtDateTime(r.publishAt) : <span className="ck-muted">Not scheduled</span>}</td>
                <td className="num">{fmtInt(r.entryCount)}</td>
                <td className={r.supersedes ? "mono-cell" : "nowrap-cell"}>{r.supersedes ? `Revision ${r.supersedes}` : <span className="ck-muted">None</span>}</td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
    </div>
  );
}

/* ---------- detail ---------- */

interface Check {
  title: string;
  detail: string;
  pass: boolean;
}

/** Gate evidence is stored as free-form JSON; show it as a checklist without guessing business rules. */
function evidenceChecks(ev: unknown): Check[] {
  if (ev === null || ev === undefined) return [];
  if (Array.isArray(ev)) {
    return ev.map((e, i) => {
      const o = (e ?? {}) as Record<string, unknown>;
      const pass = o["ok"] === false || o["passed"] === false || o["pass"] === false ? false : true;
      return { title: String(o["gate"] ?? o["name"] ?? `Check ${i + 1}`), detail: String(o["detail"] ?? o["evidence"] ?? ""), pass };
    });
  }
  if (typeof ev === "object") {
    return Object.entries(ev as Record<string, unknown>).map(([k, v]) => {
      const text = typeof v === "object" && v !== null ? JSON.stringify(v) : String(v);
      const pass = v === false ? false : true;
      return { title: k.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " "), detail: text, pass };
    });
  }
  return [{ title: "Gate evidence", detail: String(ev), pass: true }];
}

function Checklist({ checks, label }: { checks: Check[]; label: string }) {
  return (
    <ul className="ck-checklist" aria-label={label}>
      {checks.map((c, i) => (
        <li key={`${c.title}-${i}`} className={`ck-check ck-check-${c.pass ? "pass" : "fail"}`}>
          <Icon name={c.pass ? "check" : "cross"} size={20} />
          <div>
            <p className="ck-check-title">
              {c.title}: <span>{c.pass ? "met" : "not met"}</span>
            </p>
            {c.detail ? <p className="ck-check-detail">{c.detail}</p> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

const GATE_LABEL: Record<string, string> = {
  order: "Order of approval",
  base: "Built on the latest approved revision",
  key: "Answer key is current",
  review: "Review queue",
  scores: "Scores cover every scoreable sheet",
  intake: "Intake closed",
};

const GATE_MATCH: Record<string, RegExp> = {
  order: /order/i,
  base: /base|latest approved/i,
  key: /key/i,
  review: /review/i,
  scores: /score/i,
  intake: /intake/i,
};

/** One list: a refusal's blockers replace the matching stored row, or are added when the evidence has none. */
function mergeBlockers(checks: Check[], blockers: GateBlocker[] | null): Check[] {
  if (!blockers || blockers.length === 0) return checks;
  const out = [...checks];
  for (const b of blockers) {
    const title = GATE_LABEL[b.gate] ?? b.gate;
    const re = GATE_MATCH[b.gate];
    const at = re ? out.findIndex((c) => re.test(c.title)) : out.findIndex((c) => c.title === title);
    const row: Check = { title: at >= 0 ? out[at]!.title : title, detail: b.detail, pass: false };
    if (at >= 0) out[at] = row;
    else out.push(row);
  }
  return out;
}

function toIso(local: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) return null;
  const t = Date.parse(`${local}:00+05:30`);
  return Number.isNaN(t) ? null : dateFromMs(t).toISOString();
}
function defaultLocal(): string {
  const t = dateFromMs(browserNowMs() + 10 * 60000 + 30 * 60000 * 11);
  return t.toISOString().slice(0, 16);
}

export function RevisionDetailPage() {
  const { no } = useParams();
  const n = Number(no);
  const qc = useQueryClient();
  const toast = useToast();
  const { session } = useAuth();
  const valid = Number.isInteger(n) && n > 0;
  const q = useQuery({
    queryKey: ["scoring", "revision", n],
    enabled: valid,
    queryFn: ({ signal }) => requestMeta<RevisionDetail>("scoring", `/admin/revisions/${n}`, { signal }),
    refetchInterval: 8000,
  });
  const [local, setLocal] = useState(defaultLocal);
  const [dialog, setDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [blockers, setBlockers] = useState<GateBlocker[] | null>(null);
  const [refusal, setRefusal] = useState<{ code: string; message: string; traceId: string } | null>(null);
  const [timeError, setTimeError] = useState<string | undefined>();

  const rev = q.data?.data;
  const serverNow = q.data?.serverTime ?? browserNowMs();
  const approved = rev?.status === "approved";
  const stored = evidenceChecks(rev?.gateEvidence);
  const checks = approved ? stored : mergeBlockers(stored, blockers);

  const askApprove = () => {
    const iso = toIso(local);
    if (!iso) {
      setTimeError("Enter the date and time to publish, for example 20 Dec 2026, 10:00.");
      return;
    }
    if (Date.parse(iso) < serverNow + 60_000) {
      setTimeError("Publication must be at least 60 seconds after the platform clock.");
      return;
    }
    setTimeError(undefined);
    setDialog(true);
  };

  const doApprove = async () => {
    const iso = toIso(local);
    if (!iso) return;
    setBusy(true);
    const out = await approveRevision(session?.token ?? null, n, iso);
    setBusy(false);
    setDialog(false);
    if (out.ok) {
      setBlockers(null);
      setRefusal(null);
      toast("success", `Revision ${n} approved. Candidates see it at ${fmtPublishAt(iso)}.`);
      void qc.invalidateQueries({ queryKey: ["scoring"] });
    } else if (out.status === 409) {
      setBlockers(out.blockers);
      setRefusal({ code: out.code, message: out.message, traceId: out.traceId });
    } else {
      toast("danger", out.status === 0 ? "The server could not be reached. Nothing was changed." : `Approval was not accepted (${out.status}). ${out.message}`);
    }
  };

  return (
    <div className="ck-main ck-fade">
      <ConsoleHead eyebrow="Result revisions" title={valid ? `Revision ${n}` : "Revision not found"} documentTitle={valid ? `Revision ${n}` : "Revision"}>
        <Link to="/admin/revisions" className={buttonClass("secondary", true)}>
          All revisions
        </Link>
        <LiveStamp updatedAt={q.dataUpdatedAt} everySec={8} fetching={q.isFetching} />
      </ConsoleHead>

      {!valid ? (
        <EmptyState icon="alert" title="This is not a revision number.">
          Open a revision from the list.
        </EmptyState>
      ) : q.isPending ? (
        <div style={{ "--skel-min": "420px" } as CSSProperties}>
        <SkeletonRegion label="Loading revision">
          <div className="panel">
            <Skeleton w="30%" h={20} />
            <Skeleton h={18} />
            <Skeleton w="70%" h={18} />
          </div>
          <div className="panel">
            <Skeleton w="25%" h={20} />
            <Skeleton h={44} />
            <Skeleton h={44} />
          </div>
        </SkeletonRegion>
        </div>
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : rev ? (
        <>
          <Panel title="Summary">
            <div className="ck-panel-head">
              <StatusTag status={rev.status} />
              <span className="ck-hint">{KIND[rev.kind] ?? rev.kind} revision</span>
            </div>
            <KeyValue
              columns={2}
              items={[
                { label: "Reason", value: rev.reason },
                { label: "Entries", value: fmtInt(rev.entryCount), large: true },
                { label: "Changed against the previous revision", value: rev.changedCount === undefined ? "Not reported" : fmtInt(rev.changedCount), mono: true },
                { label: "Replaces", value: rev.supersedes ? `Revision ${rev.supersedes}` : "Nothing" },
                {
                  label: "Key versions",
                  value: rev.keyVersions ? Object.entries(rev.keyVersions).map(([s, v]) => `${s} v${v}`).join(", ") : "Not reported",
                  mono: true,
                },
                { label: "Normalisation version", value: rev.normalisationVersion ? `v${rev.normalisationVersion}` : "Not reported", mono: true },
                { label: "Snapshot sha256", value: <ShortHash value={rev.snapshot?.sha256 ?? null} label="Copy snapshot hash" /> },
              ]}
            />
          </Panel>

          <section aria-labelledby="ev-h" className="stack">
            <h2 id="ev-h">{approved ? "Gate evidence at approval" : "Gate evidence"}</h2>
            {checks.length > 0 ? (
              <Checklist checks={checks} label={approved ? "Gate evidence stored at approval" : "Gate evidence for this revision"} />
            ) : (
              <EmptyState icon="info" title="No gate evidence is stored for this revision.">
                Evidence is written when the gate runs at approval time. A refusal lists exactly what blocks it.
              </EmptyState>
            )}
          </section>

          {rev.status === "approved" && rev.publishAt ? (
            <Panel title="Publication">
              <p>
                Approved. Candidates see this revision at <strong>{fmtPublishAt(rev.publishAt)}</strong>.
              </p>
              {Date.parse(rev.publishAt) > serverNow ? (
                <Countdown targetIso={rev.publishAt} serverNowIso={dateFromMs(serverNow).toISOString()} label="Until publication" onZero={() => void q.refetch()} />
              ) : (
                <Banner tone="success" title="Published." />
              )}
            </Panel>
          ) : (
            <Panel title="Approve and schedule">
              <p className="ck-hint">
                The reason is fixed when the revision is built: <strong>{rev.reason}</strong>. The publication time is in Indian Standard Time and must be at least
                60 seconds after the platform clock.
              </p>
              {refusal && !approved ? (
                <div role="alert">
                  <Banner tone="danger" title={blockers && blockers.length > 0 ? `Approval refused: ${blockers.length === 1 ? "1 condition" : `${blockers.length} conditions`} not met.` : refusal.message || "The platform refused this approval."}>
                    Nothing was changed. Fix the conditions marked not met above, then approve again. Trace id <ShortHash value={refusal.traceId} label="Copy trace id" />
                  </Banner>
                </div>
              ) : null}
              <div className="ck-inline-field">
                <Field
                  label="Publish at (IST)"
                  type="datetime-local"
                  lang="en-IN"
                  mono
                  value={local}
                  error={timeError}
                  onChange={(e) => setLocal(e.target.value)}
                  action={
                    <output className="ck-echo">
                      {toIso(local) ? fmtDateTime(toIso(local)!) : "Enter a date and time"}
                    </output>
                  }
                />
                <Button onClick={askApprove}>Approve revision {n}</Button>
              </div>
            </Panel>
          )}

          <ConfirmDialog
            open={dialog}
            title={`Approve revision ${n}`}
            confirmLabel={`Approve revision ${n}`}
            typed={String(n)}
            typedLabel={`Type ${n} to confirm`}
            busy={busy}
            onConfirm={() => void doApprove()}
            onClose={() => setDialog(false)}
          >
            <p>
              Candidates will be able to read this revision at <strong>{toIso(local) ? fmtPublishAt(toIso(local)!) : local}</strong>. An approved revision cannot be
              edited, only replaced by a later one.
            </p>
          </ConfirmDialog>
        </>
      ) : null}
    </div>
  );
}
