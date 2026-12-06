import type { CSSProperties } from "react";
import { ErrorState, Panel, Skeleton, SkeletonRegion, StatusBadge, TableWrap } from "../../design";
import { fmtDateTime } from "../../lib/format";
import { VERDICT } from "./verdict";
import { useRequirements } from "./data";
import type { ProofItem, Verdict } from "./types";

const GROUPS: { kind: ProofItem["kind"]; title: string; blurb: string }[] = [
  { kind: "scenario", title: "Scenarios", blurb: "End to end runs on the full stack, with faults injected on purpose. A scenario passes only when no invariant fails and every invariant it declares is proven." },
  { kind: "requirement", title: "Requirements", blurb: "Rules from the brief, each proven by the latest run of the suite that attacks it." },
  { kind: "invariant", title: "The ten invariants", blurb: "Judged from outside evidence the service cannot fake. NA means no run exercised it yet, never a pass." },
];

function Verdicts({ items }: { items: ProofItem[] }) {
  const n: Record<Verdict, number> = { PASS: 0, FAIL: 0, BLOCKED: 0, NA: 0 };
  for (const i of items) n[i.verdict] += 1;
  return (
    <ul className="proof-tally" aria-label="Verdict counts">
      {(Object.keys(n) as Verdict[]).map((v) => (
        <li key={v}>
          <StatusBadge look={VERDICT[v]} />
          <span className="mono proof-tally-n">{n[v]}</span>
        </li>
      ))}
    </ul>
  );
}

function When({ iso }: { iso: string | null }) {
  return iso ? <time dateTime={iso}>{fmtDateTime(iso)}</time> : <span className="proof-dim">Not run</span>;
}

function Detail({ item }: { item: ProofItem }) {
  return (
    <>
      <p className="proof-req-title">
        <span className="mono proof-id">{item.id}</span> {item.title}
        {item.level ? <span className="proof-level"> {item.level}</span> : null}
      </p>
      <p className="proof-req-expected">{item.expected}</p>
    </>
  );
}

function Group({ kind, title, blurb, items }: { kind: string; title: string; blurb: string; items: ProofItem[] }) {
  if (!items.length) return null;
  return (
    <Panel title={title} headingLevel={3}>
      <p className="proof-blurb">{blurb}</p>
      <Verdicts items={items} />
      <div className="proof-wide-only">
        <TableWrap label={`${title}, table`}>
          <table className="table proof-req-table">
            <caption className="sr-only">{title}</caption>
            <thead>
              <tr>
                <th scope="col">Requirement and expected outcome</th>
                <th scope="col">Latest verdict</th>
                <th scope="col">Evidence</th>
                <th scope="col">Seed</th>
                <th scope="col">Ran</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td className="proof-req-cell">
                    <Detail item={i} />
                  </td>
                  <td>
                    <StatusBadge look={VERDICT[i.verdict]} />
                  </td>
                  <td className="proof-evidence">
                    {i.evidence}
                    {i.note ? <span className="proof-note">{i.note}</span> : null}
                  </td>
                  <td className="mono-cell">{i.seed ?? "n/a"}</td>
                  <td className="mono-cell">
                    <When iso={i.ranAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </div>
      <ul className="proof-cards" aria-label={`${title}, list`} data-kind={kind}>
        {items.map((i) => (
          <li key={i.id} className="proof-card">
            <div className="proof-card-top">
              <StatusBadge look={VERDICT[i.verdict]} />
            </div>
            <Detail item={i} />
            <dl className="proof-card-meta">
              <div>
                <dt>Evidence</dt>
                <dd>
                  {i.evidence}
                  {i.note ? <span className="proof-note">{i.note}</span> : null}
                </dd>
              </div>
              <div>
                <dt>Seed</dt>
                <dd className="mono">{i.seed ?? "n/a"}</dd>
              </div>
              <div>
                <dt>Ran</dt>
                <dd className="mono">
                  <When iso={i.ranAt} />
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function BoardSkeleton() {
  return (
    <div style={{ "--skel-min": "420px" } as CSSProperties}>
    <SkeletonRegion label="Loading the requirements board">
      <div className="panel">
        <Skeleton w={160} h={24} />
        <Skeleton h={14} />
        <Skeleton w={220} h={24} />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="proof-skel-row">
            <Skeleton w="55%" h={40} />
            <Skeleton w={80} h={24} />
            <Skeleton w="20%" h={20} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function RequirementsBoard() {
  const q = useRequirements();
  if (q.isPending) return <BoardSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="The requirements board could not load." />;
  const items = q.data.items;
  return (
    <div className="proof-stack fade-in">
      {GROUPS.map((g) => (
        <Group key={g.kind} {...g} items={items.filter((i) => i.kind === g.kind)} />
      ))}
    </div>
  );
}
