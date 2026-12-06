import { useEffect, useRef } from "react";
import { useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { VerifyResponse } from "../../lib/types";
import { api } from "../../lib/api";
import { NOT_YET, fmtInt } from "../../lib/format";
import {
  ErrorState,
  Icon,
  KeyValue,
  PageHeading,
  Panel,
  Skeleton,
  SkeletonRegion,
  type Tone,
} from "../../design";
import "./public.css";

function verdictOf(v: VerifyResponse): { tone: Tone; title: string; sub: string } {
  if (v.valid) return { tone: "success", title: "Valid admit card", sub: "This is the current card for this candidate." };
  const why = v.reason ? ` ${v.reason}` : "";
  if (v.status === "superseded") return { tone: "danger", title: "Not valid: card replaced", sub: `A newer card was issued; this one must be refused.${why}` };
  if (v.status === "withdrawn") return { tone: "danger", title: "Not valid: card withdrawn", sub: `This card was withdrawn and must be refused.${why}` };
  return { tone: "neutral", title: "No matching admit card", sub: "This code does not match any admit card." };
}

export function VerifyPage() {
  const { token = "" } = useParams();
  const q = useQuery({ queryKey: ["verify", token], queryFn: ({ signal }) => api.verify(token, signal), staleTime: 0 });

  if (q.isPending) {
    return (
      <div className="page page-narrow">
        <PageHeading title="Checking admit card" documentTitle="Verify admit card" />
        <SkeletonRegion label="Checking this admit card">
          <div className="panel">
            <Skeleton w="70%" h={40} />
            <Skeleton w="50%" h={18} />
          </div>
          <div className="panel">
            {[0, 1, 2, 3, 4].map((i) => (
              <Skeleton key={i} h={20} />
            ))}
          </div>
        </SkeletonRegion>
      </div>
    );
  }

  if (q.isError) {
    return (
      <div className="page page-narrow">
        <PageHeading title="Admit card could not be checked" documentTitle="Verify admit card" />
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </div>
    );
  }

  const v = q.data;
  const verdict = verdictOf(v);
  const dash = NOT_YET;
  return (
    <div className="page page-narrow fade-in">
      <div className={`verdict verdict-${verdict.tone}`}>
        <Icon name={verdict.tone === "success" ? "check" : verdict.tone === "danger" ? "cross" : "info"} size={44} />
        <div>
          <VerdictHeading title={verdict.title} />
          <p className="verdict-sub">{verdict.sub}</p>
        </div>
      </div>
      {v.status === "unknown" ? null : (
        <Panel title="Card details">
          <KeyValue
            items={[
              { label: "Status", value: v.status === "valid" ? "Valid" : v.status === "superseded" ? "Replaced by a newer card" : "Withdrawn" },
              { label: "Card version", value: v.cardVersion === null ? dash : `Version ${v.cardVersion}`, mono: v.cardVersion !== null },
              { label: "Candidate id", value: v.candidateId ?? dash, mono: v.candidateId !== null },
              { label: "Name", value: v.maskedName ?? dash },
              { label: "Centre", value: v.centreName ?? dash },
              { label: "Shift", value: v.shiftId ?? dash, mono: v.shiftId !== null },
              { label: "Seat", value: v.seatNo === null ? dash : fmtInt(v.seatNo), mono: v.seatNo !== null },
            ]}
          />
        </Panel>
      )}
      <p className="privacy-note">
        This check shows no photo, date of birth, phone number or address. Only the current card for a candidate is valid.
      </p>
    </div>
  );
}

/** The verdict is the page's one h1; it takes focus so it is the first thing read. */
function VerdictHeading({ title }: { title: string }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${title}: ExamOS`;
    ref.current?.focus();
  }, [title]);
  return (
    <h1 ref={ref} tabIndex={-1}>
      {title}
    </h1>
  );
}
