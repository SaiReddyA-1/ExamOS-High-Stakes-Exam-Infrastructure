import type { CSSProperties } from "react";
import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "../../lib/api";
import { fmtInt, fmtPublishAt } from "../../lib/format";
import {
  Countdown,
  EmptyState,
  ErrorState,
  KeyValue,
  MonoId,
  PageHeading,
  Panel,
  STATUS,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  TableWrap,
} from "../../design";
import { CandidatePage } from "./parts";
import { signedDelta, when } from "./data";
import type { RevisionView } from "../../lib/types";
import "../public/public.css";

type Sealed = { published: false; publishAt: string | null; now: string };
type Body = { revisions: RevisionView[] } | Sealed;

const KIND: Record<RevisionView["kind"], string> = { provisional: "Provisional", final: "Final", correction: "Correction" };

function ResultsSkeleton() {
  return (
    <div style={{ "--skel-min": "560px" } as CSSProperties}>
    <SkeletonRegion label="Loading your results">
      <div className="panel">
        <Skeleton w="30%" h={14} />
        <Skeleton w="40%" h={56} />
        <Skeleton h={18} />
        <Skeleton h={18} />
      </div>
      <div className="panel">
        <Skeleton w="26%" h={20} />
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} h={34} />
        ))}
      </div>
    </SkeletonRegion>
    </div>
  );
}

function Delta({ value }: { value: string }) {
  const d = signedDelta(value);
  return (
    <span className={`delta-sign ${d.tone === "up" ? "delta-up" : d.tone === "down" ? "delta-down" : ""}`}>
      <span aria-hidden="true">
        {d.text}
      </span>
      <span className="sr-only">{d.words}</span>
    </span>
  );
}

function dec(v: string | null): string {
  return v ?? "Not yet";
}

export function ResultsPage() {
  const q = useQuery({
    queryKey: ["me", "results"],
    queryFn: ({ signal }) => request<Body>("lookup", "/me/results", { signal }),
  });
  const refetch = q.refetch;
  const again = useCallback(() => void refetch(), [refetch]);

  const data = q.data;
  const sealed = data && "published" in data && data.published === false ? data : null;
  const revisions = data && "revisions" in data ? [...data.revisions].sort((a, b) => b.revisionNo - a.revisionNo) : [];
  const latest = revisions[0];
  const explained = revisions.find((r) => r.explanation);
  const ex = explained?.explanation ?? null;
  const prior = ex ? revisions.find((r) => r.revisionNo === ex.previousRevision) : undefined;
  const e = latest?.entry;

  return (
    <CandidatePage>
      <PageHeading
        eyebrow="Candidate record"
        title="Your results"
        documentTitle="Results"
        lead="Every published revision of your marks, with the reason each one changed. Marks are read from the published record only."
      />

      {q.isPending ? <ResultsSkeleton /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}

      {sealed ? (
        <Panel title="Results are not published yet" className="sealed fade-in">
          {sealed.publishAt ? (
            <>
              <Countdown targetIso={sealed.publishAt} serverNowIso={sealed.now} onZero={again} label="Published in" />
              <p>Results will be published at {fmtPublishAt(sealed.publishAt)}. Nothing is available before that minute, for anyone.</p>
            </>
          ) : (
            <p>No publication time has been announced yet.</p>
          )}
        </Panel>
      ) : null}

      {data && !sealed && !latest ? (
        <EmptyState icon="clock" title="No result has been published for you yet.">
          When a revision is published for your candidate id it appears here, and a message is sent to your phone.
        </EmptyState>
      ) : null}

      {latest && e ? (
        <div className="fade-in stack">
          <Panel eyebrow={`Revision ${latest.revisionNo} · ${KIND[latest.kind]}`} title="Latest result">
            <div className="result-head">
              <div className="marks">
                <span className="marks-value">{e.normalised ?? e.raw}</span>
                <span className="marks-label">{e.normalised ? "normalised marks" : "raw marks"}</span>
              </div>
              {e.selectedPost ? (
                <StatusBadge look={STATUS.selected!} label={`Selected: post ${e.selectedPost}`} />
              ) : e.rank !== null ? (
                <StatusBadge look={STATUS.notSelected!} />
              ) : (
                <StatusBadge look={STATUS.waiting!} label="Provisional: no rank yet" />
              )}
            </div>
            <KeyValue
              columns={2}
              items={[
                { label: "Raw marks", value: e.raw, mono: true },
                { label: "Normalised marks", value: e.normalised ?? "Not yet", mono: e.normalised !== null },
                { label: "Rank", value: e.rank === null ? "Not yet" : fmtInt(e.rank), mono: e.rank !== null },
                { label: "Shift", value: e.shiftId, mono: true },
                { label: "Correct", value: String(e.correct), mono: true },
                { label: "Wrong", value: String(e.wrong), mono: true },
                { label: "Left blank", value: String(e.blank), mono: true },
                { label: "Dropped questions", value: String(e.dropped), mono: true },
                { label: "Published", value: when(latest.publishAt) },
              ]}
            />
          </Panel>

          {ex ? (
            <section className="panel why" aria-labelledby="why-title">
              <h2 id="why-title" className="panel-title">
                Why did my marks change
              </h2>
              <p className="why-sentence">
                Revision {explained!.revisionNo} replaced revision {ex.previousRevision}
                {explained!.reason ? ` because: ${explained!.reason}` : ""}.{" "}
                {ex.rawBefore !== null ? (
                  <>
                    Your raw marks {ex.rawBefore === ex.rawAfter ? "stayed at" : "changed from"} <span className="mono">{ex.rawBefore}</span>
                    {ex.rawBefore === ex.rawAfter ? "" : <> to <span className="mono">{ex.rawAfter}</span></>}.
                  </>
                ) : (
                  <>
                    This is your first published mark: <span className="mono">{ex.rawAfter}</span>.
                  </>
                )}
                {ex.normalisedAfter !== null ? (
                  <>
                    {" "}
                    Normalised marks {ex.normalisedBefore === null ? "are" : ex.normalisedBefore === ex.normalisedAfter ? "stayed at" : "changed from"}{" "}
                    {ex.normalisedBefore !== null && ex.normalisedBefore !== ex.normalisedAfter ? <><span className="mono">{ex.normalisedBefore}</span> to </> : null}
                    <span className="mono">{ex.normalisedAfter}</span>.
                  </>
                ) : null}
              </p>

              {ex.questions.length ? (
                <TableWrap stack label="Questions whose marks changed, scroll sideways if the table is wider than the screen">
                  <table className="table table-stack">
                    <caption className="sr-only">Questions that changed</caption>
                    <thead>
                      <tr>
                        <th scope="col" className="num">
                          Question
                        </th>
                        <th scope="col">Your answer</th>
                        <th scope="col" className="num">
                          Mark before
                        </th>
                        <th scope="col" className="num">
                          Mark after
                        </th>
                        <th scope="col" className="num">
                          Difference
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {ex.questions.map((qn) => (
                        <tr key={qn.questionNo}>
                          <td data-label="Question" className="num">{qn.questionNo}</td>
                          <td data-label="Your answer" className="mono-cell">{qn.yourAnswer || "Blank"}</td>
                          <td data-label="Mark before" className="num">{qn.before}</td>
                          <td data-label="Mark after" className="num">{qn.after}</td>
                          <td data-label="Difference" className="num">
                            <Delta value={qn.delta} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableWrap>
              ) : (
                <p className="muted">No single question explains the change.</p>
              )}

              {ex.normalisationNote ? (
                <>
                  <hr className="divider" />
                  <KeyValue items={[{ label: "Normalisation", value: ex.normalisationNote }]} />
                </>
              ) : null}
              {prior ? (
                <p className="muted">
                  Revision {prior.revisionNo} ({KIND[prior.kind]}) was published {when(prior.publishAt)}.
                </p>
              ) : null}
            </section>
          ) : revisions.length > 1 ? (
            <Panel title="Why did my marks change">
              <p className="muted">A per-question explanation is not available for these revisions.</p>
            </Panel>
          ) : null}

          <TableWrap stack label="Revision history, scroll sideways if the table is wider than the screen">
            <table className="table table-stack">
              <caption>Revision history</caption>
              <thead>
                <tr>
                  <th scope="col" className="num">
                    Revision
                  </th>
                  <th scope="col">Kind</th>
                  <th scope="col">Published</th>
                  <th scope="col">Reason</th>
                  <th scope="col" className="num">
                    Raw
                  </th>
                  <th scope="col" className="num">
                    Normalised
                  </th>
                  <th scope="col" className="num">
                    Rank
                  </th>
                </tr>
              </thead>
              <tbody>
                {revisions.map((r) => (
                  <tr key={r.revisionNo}>
                    <td data-label="Revision" className="num">{r.revisionNo}</td>
                    <td data-label="Kind">{KIND[r.kind]}</td>
                    <td data-label="Published" className="mono-cell">{when(r.publishAt)}</td>
                    <td data-label="Reason" className="col-reason">{r.reason || "None given"}</td>
                    <td data-label="Raw" className="num">{r.entry.raw}</td>
                    <td data-label="Normalised" className="num">{dec(r.entry.normalised)}</td>
                    <td data-label="Rank" className="num">{r.entry.rank === null ? "Not yet" : fmtInt(r.entry.rank)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>

          <Panel title="Provenance" headingLevel={2}>
            <p className="muted">The versions this result was computed from, so it can be reproduced.</p>
            <div className="prov">
              <span>
                Key version <MonoId value={String(e.keyVersion)} label="Copy key version" />
              </span>
              <span>
                Normalisation version{" "}
                {e.normalisationVersion === null ? <span className="mono">Not yet</span> : <MonoId value={String(e.normalisationVersion)} label="Copy normalisation version" />}
              </span>
              <span>
                Shift <MonoId value={e.shiftId} label="Copy shift" />
              </span>
            </div>
          </Panel>
        </div>
      ) : null}
    </CandidatePage>
  );
}
