import type { CSSProperties } from "react";
import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ApiError } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Icon,
  KeyValue,
  PageHeading,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  STATUS,
  TableWrap,
} from "../../design";
import { CandidatePage } from "./parts";
import { cardRows, sentence, seatFact, useMyStatus, when, type CardRow } from "./data";
import { saveBlob, sendBlob } from "./http";

function CardSkeleton() {
  return (
    <div style={{ "--skel-min": "420px" } as CSSProperties}>
    <SkeletonRegion label="Loading your admit card">
      <div className="panel">
        <Skeleton w="40%" h={24} />
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} style={{ display: "flex", gap: 24 }}>
            <Skeleton w="20%" h={14} />
            <Skeleton w="38%" h={14} />
          </div>
        ))}
        <Skeleton w={190} h={40} />
      </div>
      <div className="panel">
        <Skeleton w="28%" h={18} />
        <Skeleton h={34} />
        <Skeleton h={34} />
      </div>
    </SkeletonRegion>
    </div>
  );
}

const rowLook = (s: CardRow["status"]) => (s === "ready" ? STATUS.ready! : s === "superseded" ? STATUS.superseded! : STATUS.withdrawn!);

export function AdmitCardPage() {
  const { session } = useAuth();
  const q = useMyStatus((t) => !cardRows(t).some((c) => c.status === "ready"));
  const timeline = q.data?.timeline ?? [];
  const rows = cardRows(timeline);
  const seat = seatFact(timeline);
  const ready = rows.find((c) => c.status === "ready");
  const newest = rows[0];
  const replaced = !ready && newest && newest.status !== "ready" ? newest : null;
  const [announce, setAnnounce] = useState("");
  const was = useRef<string | null>(null);
  const shown = ready ? `ready-${ready.version}` : "none";
  useEffect(() => {
    if (!q.data) return;
    if (was.current !== null && was.current !== shown && ready) setAnnounce(`Admit card: ready, version ${ready.version}`);
    was.current = shown;
  }, [q.data, shown, ready]);

  const download = useMutation({
    mutationFn: async () => {
      const blob = await sendBlob("lookup", "/me/admit-card/download", { token: session?.token ?? null });
      saveBlob(blob, `admit-card-${session?.subject || "candidate"}${ready ? `-v${ready.version}` : ""}.pdf`);
    },
  });
  const dErr = download.error instanceof ApiError ? download.error : null;

  return (
    <CandidatePage>
      <PageHeading
        title="Admit card"
        documentTitle="Admit card"
        lead="Your card carries a QR code the invigilator scans at the gate. Only the newest version is accepted."
      />
      <p className="sr-only" role="status">
        {announce}
      </p>

      {q.isPending ? <CardSkeleton /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}

      {q.data && !rows.length && !seat ? (
        <EmptyState icon="clock" title="No admit card yet.">
          Cards are issued after seats are allocated. This page updates by itself when yours is ready.
        </EmptyState>
      ) : null}

      {q.data && (rows.length > 0 || seat) ? (
        <div className="fade-in stack">
          {replaced ? (
            <Banner tone="warning" title={`Version ${replaced.version} ${replaced.status === "withdrawn" ? "was withdrawn" : "was replaced"}.`} role="status">
              {replaced.reason ? `Reason: ${sentence(replaced.reason).replace(/[.]$/, "")}. ` : ""}It will be refused at the gate. Do not print or carry it.
            </Banner>
          ) : null}

          {ready ? (
            <section className="panel state-panel state-success" aria-labelledby="card-title">
              <div className="state-head">
                <h2 id="card-title" className="panel-title">
                  Version {ready.version}
                </h2>
                <StatusBadge look={STATUS.ready!} />
              </div>
              <KeyValue
                columns={2}
                items={[
                  { label: "Issued", value: when(ready.issuedAt) },
                  { label: "Centre", value: ready.centre ?? seat?.centre ?? "Not recorded" },
                  { label: "Shift", value: ready.shift ?? seat?.shift ?? "Not recorded", mono: true },
                  { label: "Seat", value: ready.seat ?? seat?.seat ?? "Not recorded", mono: true },
                  ...(seat?.date ? [{ label: "Exam date", value: seat.date, mono: true }] : []),
                  ...(seat?.reporting ? [{ label: "Report by", value: seat.reporting, mono: true }] : []),
                ]}
              />
              <div className="form-actions">
                <Button loading={download.isPending} onClick={() => download.mutate()}>
                  <Icon name="external" size={16} />
                  {download.isPending ? "Preparing" : "Download admit card"}
                </Button>
                <span className="muted">The file is fetched with your sign-in. It has no public link.</span>
              </div>
              {download.isSuccess ? (
                <p role="status" className="state-sub">
                  Download started. Check your downloads folder.
                </p>
              ) : null}
              {dErr ? <ErrorState error={dErr} onRetry={() => download.mutate()} /> : null}
            </section>
          ) : (
            <section className="panel state-panel state-info" aria-labelledby="card-title" role="status">
              <div className="state-head">
                <h2 id="card-title" className="panel-title">
                  {replaced ? "Your new card is being prepared" : "Your card is queued"}
                </h2>
                <StatusBadge look={STATUS.queued!} />
              </div>
              <p className="state-sub">
                {replaced ? "A new card is generated first in the queue. " : "Cards are generated in batches. "}You do not need to stay on this page. It updates by itself and the download appears here when the card is ready.
              </p>
              {seat ? (
                <KeyValue
                  columns={2}
                  items={[
                    { label: "Centre", value: seat.centre ?? "Not recorded" },
                    { label: "Shift", value: seat.shift ?? "Not recorded", mono: true },
                    { label: "Seat", value: seat.seat ?? "Not recorded", mono: true },
                  ]}
                />
              ) : null}
            </section>
          )}

          {rows.length ? (
            <TableWrap stack label="Admit card versions, scroll sideways if the table is wider than the screen">
              <table className="table table-stack">
                <caption>Version history</caption>
                <thead>
                  <tr>
                    <th scope="col" className="num">
                      Version
                    </th>
                    <th scope="col">Status</th>
                    <th scope="col">Reason</th>
                    <th scope="col">Issued</th>
                    <th scope="col">Invalidated</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.version} className={r.status !== "ready" ? "row-flag" : undefined}>
                      <td data-label="Version" className="num">{r.version}</td>
                      <td data-label="Status">
                        <StatusBadge look={rowLook(r.status)} />
                      </td>
                      <td data-label="Reason" className="col-reason">{r.reason ? sentence(r.reason) : r.status === "ready" ? "Current card" : "Not yet"}</td>
                      <td data-label="Issued" className="mono-cell">{when(r.issuedAt)}</td>
                      <td data-label="Invalidated" className={r.invalidatedAt ? "mono-cell" : "nowrap-cell"}>{r.invalidatedAt ? when(r.invalidatedAt) : "Still valid"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          ) : null}
        </div>
      ) : null}
    </CandidatePage>
  );
}
