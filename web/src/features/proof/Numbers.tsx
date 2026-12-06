import type { CSSProperties } from "react";
import { ErrorState, Panel, Skeleton, SkeletonRegion, StatusBadge } from "../../design";
import type { StatusLook } from "../../design";
import { useRequirements } from "./data";
import type { ProofNumber } from "./types";

const MET: StatusLook = { tone: "success", icon: "check", label: "Within target" };
const MISSED: StatusLook = { tone: "danger", icon: "cross", label: "Target missed" };
const NONE: StatusLook = { tone: "neutral", icon: "info", label: "Measured, no fixed target" };

const fmt = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(n);

function judge(n: ProofNumber): StatusLook {
  if (typeof n.cap === "number") return n.value <= n.cap ? MET : MISSED;
  if (typeof n.target === "number") return n.value === n.target ? MET : MISSED;
  return NONE;
}

function Row({ n, i }: { n: ProofNumber; i: number }) {
  const look = judge(n);
  const pct = typeof n.cap === "number" ? Math.min(100, Math.round((n.value / n.cap) * 100)) : null;
  return (
    <li className="proof-num">
      <div className="proof-num-head">
        <h3 className="proof-num-label">{n.label}</h3>
        <StatusBadge look={look} />
      </div>
      <p className="proof-num-value">
        <span className="mono-big">{fmt(n.value)}</span> <span className="proof-num-unit">{n.unit}</span>
        {typeof n.cap === "number" ? <span className="proof-num-of"> of {fmt(n.cap)} {n.unit} allowed</span> : null}
      </p>
      {pct !== null ? (
        <div className="proof-bar" role="img" aria-label={`${pct} percent of the ${fmt(n.cap ?? 0)} ${n.unit} cap`}>
          <span className="proof-bar-fill" style={{ width: `${pct}%`, "--i": i } as CSSProperties} />
        </div>
      ) : null}
      <p className="proof-num-target">
        <span className="proof-dim">Target: </span>
        {n.targetText}
      </p>
      {n.context ? <p className="proof-num-context">{n.context}</p> : null}
      <p className="proof-num-source">Source: {n.source}</p>
    </li>
  );
}

export function NumbersVsTargets() {
  const q = useRequirements();
  if (q.isPending) {
    return (
      <div style={{ "--skel-min": "460px" } as CSSProperties}>
      <SkeletonRegion label="Loading the numbers">
        <div className="proof-num-grid">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="panel">
              <Skeleton w="60%" h={18} />
              <Skeleton w="40%" h={36} />
              <Skeleton h={8} />
              <Skeleton w="80%" h={14} />
            </div>
          ))}
        </div>
      </SkeletonRegion>
      </div>
    );
  }
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="The measured numbers could not load." />;
  return (
    <Panel>
      <p className="proof-blurb">
        Measured on one 16 GB laptop, not projected. Where a number came from host processes rather than containers, the source line says so.
      </p>
      <ul className="proof-num-grid fade-in">
        {q.data.numbers.map((n, i) => (
          <Row key={n.id} n={n} i={i} />
        ))}
      </ul>
    </Panel>
  );
}
