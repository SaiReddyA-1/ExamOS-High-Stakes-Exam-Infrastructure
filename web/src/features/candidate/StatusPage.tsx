import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type MyStatus, type TimelineItem } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDateTime } from "../../lib/format";
import {
  EmptyState,
  ErrorState,
  KeyValue,
  MonoId,
  PageHeading,
  Panel,
  STATUS,
  Skeleton,
  SkeletonRegion,
  Stepper,
  TableWrap,
  type Step,
} from "../../design";
import "../public/public.css";
import { CandidatePage } from "./parts";

const LABELS: Record<string, string> = {
  "application.submitted": "Application submitted",
  "application.confirmed": "Application confirmed",
  "photo.updated": "Photo updated",
  "fee.paid": "Fee paid",
  "seat.assigned": "Seat assigned",
  "centre.cancelled": "Centre cancelled",
  "admitcard.issued": "Admit card issued",
  "admitcard.invalidated": "Admit card replaced",
  "sheet.received": "Answer sheet received",
  "sheet.read": "Answer sheet read",
  "result.revision.approved": "Result revision approved",
  "objection.created": "Objection filed",
  "objection.resolved": "Objection decided",
  "refund.completed": "Refund completed",
  "notification.delivered": "Message delivered",
};

function str(item: TimelineItem | undefined, ...keys: string[]): string | null {
  if (!item) return null;
  for (const k of keys) {
    const v = item.summary[k];
    if (typeof v === "string" || typeof v === "number") return String(v);
  }
  return null;
}

/** Derive the stepper from timeline facts only; the UI holds no business rule. */
export function deriveSteps(timeline: TimelineItem[]): Step[] {
  const sorted = [...timeline].sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const last = (...types: string[]) => [...sorted].reverse().find((t) => types.includes(t.type));
  const applied = last("application.confirmed");
  const fee = last("fee.paid");
  const seat = last("seat.assigned");
  const issued = last("admitcard.issued");
  const invalidated = last("admitcard.invalidated");
  const replaced = !!issued && !!invalidated && Date.parse(invalidated.occurredAt) >= Date.parse(issued.occurredAt);
  const sheet = last("sheet.received", "sheet.read");
  const results = sorted.filter((t) => t.type === "result.revision.approved");
  const provisional = results[0];
  const final = results.find((t) => str(t, "kind") === "final");
  const at = (t?: TimelineItem) => (t ? `Recorded ${fmtDateTime(t.occurredAt)}` : "");

  const raw: Array<{ key: string; title: string; done: boolean; blocked?: boolean; fact: string; waitFact: string; badge?: string }> = [
    { key: "applied", title: "Applied", done: !!applied, fact: at(applied), waitFact: "Your application has not been confirmed yet." },
    { key: "fee", title: "Fee", done: !!fee, fact: at(fee), waitFact: "No fee payment has been recorded yet." },
    {
      key: "seat",
      title: "Seat",
      done: !!seat,
      fact: [str(seat, "centreName", "centre"), str(seat, "shiftId", "shift"), str(seat, "seatNo", "seat") ? `seat ${str(seat, "seatNo", "seat")}` : null]
        .filter(Boolean)
        .join(", ") || at(seat),
      waitFact: "Seats are allocated after applications close.",
    },
    {
      key: "card",
      title: "Admit card",
      done: !!issued && !replaced,
      blocked: replaced,
      fact: replaced
        ? "Your earlier card was replaced. The new card is queued."
        : `${str(issued, "version", "cardVersion") ? `Version ${str(issued, "version", "cardVersion")}. ` : ""}${at(issued)}`,
      waitFact: "Cards are issued after seats are allocated.",
      badge: replaced ? "superseded" : undefined as unknown as string,
    },
    { key: "exam", title: "Exam", done: !!sheet, fact: `Answer sheet received. ${at(sheet)}`, waitFact: "Your answer sheet has not reached the scanner yet." },
    { key: "prov", title: "Provisional result", done: !!provisional, fact: at(provisional), waitFact: "Published at the announced minute." },
    { key: "final", title: "Final result", done: !!final, fact: at(final), waitFact: "Published after objections are decided." },
  ];

  let currentSet = false;
  return raw.map((r) => {
    if (r.done) return { key: r.key, title: r.title, state: "done", badge: STATUS.done!, fact: r.fact };
    if (r.blocked)
      return { key: r.key, title: r.title, state: "blocked", badge: STATUS.superseded!, fact: r.fact };
    if (!currentSet) {
      currentSet = true;
      return { key: r.key, title: r.title, state: "current", badge: STATUS.current!, fact: r.waitFact };
    }
    return { key: r.key, title: r.title, state: "waiting", badge: STATUS.waiting!, fact: r.waitFact };
  });
}

function StatusSkeleton() {
  return (
    <div style={{ "--skel-min": "560px" } as CSSProperties}>
    <SkeletonRegion label="Loading your status">
      <div className="panel">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} style={{ display: "flex", gap: 16, alignItems: "center" }}>
            <Skeleton w={28} h={28} />
            <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
              <Skeleton w="30%" h={16} />
              <Skeleton w="60%" h={14} />
            </div>
          </div>
        ))}
      </div>
      <div className="panel">
        <Skeleton w="35%" h={20} />
        <Skeleton h={18} />
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function StatusPage() {
  const { session } = useAuth();
  const q = useQuery({
    queryKey: ["me", "status"],
    queryFn: ({ signal }) => api.myStatus(signal),
    refetchInterval: (query) => {
      const d = query.state.data as MyStatus | undefined;
      if (!d) return false;
      const done = deriveSteps(d.timeline).every((s) => s.state === "done");
      return done ? false : 5000;
    },
  });

  const steps = q.data ? deriveSteps(q.data.timeline) : [];
  const [announce, setAnnounce] = useState("");
  const prev = useRef<Record<string, string>>({});
  useEffect(() => {
    if (!q.data) return;
    const was = prev.current;
    for (const s of steps) {
      if (was[s.key] && was[s.key] !== s.state && s.state === "done") setAnnounce(`${s.title}: done`);
    }
    prev.current = Object.fromEntries(steps.map((s) => [s.key, s.state]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data]);

  const current = steps.find((s) => s.state === "current" || s.state === "blocked");
  const events = q.data ? [...q.data.timeline].sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt)) : [];

  return (
    <CandidatePage>
      <PageHeading
        eyebrow="Candidate record"
        title="Where you are"
        documentTitle="My status"
        lead="One view of your application, from first step to final result. This page updates by itself while something is pending."
      >
        {session?.subject ? (
          <p className="status-id">
            Candidate id <MonoId value={session.subject} label="Copy candidate id" />
          </p>
        ) : null}
      </PageHeading>

      <p className="sr-only" role="status">
        {announce}
      </p>

      {q.isPending ? <StatusSkeleton /> : null}

      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : null}

      {q.data && q.data.timeline.length === 0 ? (
        <EmptyState icon="info" title="Nothing has been recorded for you yet.">
          Activity appears here after your application is confirmed. If you applied recently, this page updates by itself.
        </EmptyState>
      ) : null}

      {q.data && q.data.timeline.length > 0 ? (
        <div className="status-grid fade-in">
          <Panel title="Progress" headingLevel={2}>
            <Stepper steps={steps} label="Progress of your application" />
          </Panel>

          {current ? (
            <Panel title="Next for you" className="next-for-you">
              <p>
                <strong>{current.title}.</strong> {current.fact}
              </p>
            </Panel>
          ) : (
            <Panel title="Next for you" className="next-for-you">
              <p>Every step is complete. Nothing is needed from you.</p>
            </Panel>
          )}

          <Panel title="Record" headingLevel={2}>
            <KeyValue
              items={[
                { label: "Events recorded", value: String(q.data.timeline.length), mono: true },
                { label: "Latest event", value: fmtDateTime(events[0]!.occurredAt) },
              ]}
            />
          </Panel>

          <TableWrap stack label="Activity log, scroll sideways if the table is wider than the screen">
            <table className="table table-stack">
              <caption>Activity</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">What happened</th>
                  <th scope="col">Trace id</th>
                </tr>
              </thead>
              <tbody>
                {events.map((t) => (
                  <tr key={t.eventId}>
                    <td data-label="When" className="mono-cell">{fmtDateTime(t.occurredAt)}</td>
                    <td data-label="What happened">{LABELS[t.type] ?? t.type}</td>
                    <td data-label="Trace id">
                      <MonoId value={t.traceId} label={`Copy trace id for ${LABELS[t.type] ?? t.type}`} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        </div>
      ) : null}
    </CandidatePage>
  );
}
