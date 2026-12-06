import type { CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { request } from "../../lib/api";
import { EmptyState, ErrorState, PageHeading, Skeleton, SkeletonRegion, StatusBadge, TableWrap, type StatusLook } from "../../design";
import { CandidatePage } from "./parts";
import type { NotificationView } from "./data";

const ABOUT: Record<string, string> = {
  result: "Result published",
  result_corrected: "Corrected result",
  admit_card_reissued: "Admit card reissued",
};
const CHANNEL: Record<string, string> = { sms: "SMS", whatsapp: "WhatsApp" };

const DELIVERY: Record<string, StatusLook> = {
  delivered: { tone: "success", icon: "check", label: "Delivered" },
  accepted: { tone: "info", icon: "clock", label: "Sent, awaiting confirmation" },
  unconfirmed: { tone: "warning", icon: "clock", label: "Sent, not confirmed" },
  sending: { tone: "info", icon: "progress", label: "Sending" },
  queued: { tone: "neutral", icon: "clock", label: "Queued" },
  failed: { tone: "danger", icon: "cross", label: "Not delivered" },
};

function Skel() {
  return (
    <div style={{ "--skel-min": "300px" } as CSSProperties}>
    <SkeletonRegion label="Loading your messages">
      <div className="panel">
        <Skeleton w="22%" h={20} />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} style={{ display: "flex", gap: 24 }}>
            <Skeleton w="28%" h={16} />
            <Skeleton w="18%" h={16} />
            <Skeleton w="30%" h={16} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function NotificationsPage() {
  const q = useQuery({
    queryKey: ["me", "notifications"],
    queryFn: ({ signal }) => request<{ items: NotificationView[] }>("notifications", "/me/notifications", { signal }),
    select: (d) => d.items,
  });
  return (
    <CandidatePage>
      <PageHeading
        eyebrow="Candidate record"
        title="Messages sent to you"
        documentTitle="Messages"
        lead="Every text and WhatsApp message about your record, and whether it reached you. If a text does not arrive we try WhatsApp."
      />
      {q.isPending ? <Skel /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data && q.data.length === 0 ? (
        <EmptyState icon="info" title="No messages have been sent to you yet.">
          A message is sent when your result is published, corrected, or your admit card is reissued.
        </EmptyState>
      ) : null}
      {q.data && q.data.length > 0 ? (
        <div className="fade-in">
          <TableWrap stack label="Messages, scroll sideways if the table is wider than the screen">
            <table className="table table-stack">
              <caption>Messages</caption>
              <thead>
                <tr>
                  <th scope="col">About</th>
                  <th scope="col">Channel</th>
                  <th scope="col">Status</th>
                  <th scope="col">Message id</th>
                </tr>
              </thead>
              <tbody>
                {q.data.flatMap((n) => {
                  const smsFailed = n.deliveries.some((d) => d.channel === "sms" && d.status === "failed");
                  const list = n.deliveries.length ? n.deliveries : [null];
                  return list.map((d, i) => (
                    <tr key={`${n.notificationId}-${d?.channel ?? "none"}-${i}`}>
                      <td data-label="About">{ABOUT[n.kind] ?? n.kind}</td>
                      <td data-label="Channel">{d ? CHANNEL[d.channel] : "Not sent yet"}</td>
                      <td data-label="Status">
                        {d ? (
                          <StatusBadge
                            look={DELIVERY[d.status] ?? DELIVERY.queued!}
                            {...(d.channel === "whatsapp" && smsFailed ? { label: d.status === "delivered" ? "Delivered on WhatsApp" : "Resent on WhatsApp" } : {})}
                          />
                        ) : (
                          <StatusBadge look={DELIVERY.queued!} />
                        )}
                      </td>
                      <td data-label="Message id" className="mono-cell">{n.notificationId}</td>
                    </tr>
                  ));
                })}
              </tbody>
            </table>
          </TableWrap>
        </div>
      ) : null}
    </CandidatePage>
  );
}
