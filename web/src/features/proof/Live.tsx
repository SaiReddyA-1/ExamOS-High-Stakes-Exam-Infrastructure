import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Icon, Panel, Skeleton, SkeletonRegion, StatusBadge, TableWrap } from "../../design";
import { ApiError, request } from "../../lib/api";
import type { Service } from "../../lib/api";
import { fmtInt } from "../../lib/format";
import { LIVE } from "./verdict";
import type { LiveState } from "./verdict";
import type { SelfCheckRow } from "./types";

/** Every service that exposes GET /ops/invariants. The edge routes all of them under /api/<name>. */
const SERVICES: { name: string; label: string }[] = [
  { name: "registration", label: "Registration" },
  { name: "payments", label: "Payments" },
  { name: "allocation", label: "Allocation" },
  { name: "admitcard", label: "Admit cards" },
  { name: "scanning", label: "Scanning" },
  { name: "scoring", label: "Scoring" },
  { name: "lookup", label: "Lookup" },
  { name: "notifications", label: "Notifications" },
];

const POLL_MS = 5000;

function parseRows(data: unknown): SelfCheckRow[] | null {
  if (!Array.isArray(data)) return null;
  const rows: SelfCheckRow[] = [];
  for (const r of data) {
    if (!r || typeof r !== "object") return null;
    const o = r as Record<string, unknown>;
    if (typeof o.id !== "string" || typeof o.name !== "string" || typeof o.checked !== "number") return null;
    rows.push({ id: o.id, name: o.name, ok: o.ok === true, checked: o.checked, violations: typeof o.violations === "number" ? o.violations : 0 });
  }
  return rows;
}

/** Holds needs rows actually checked. A check that looked at nothing is "not checked", never a pass. */
export function stateOf(r: SelfCheckRow): LiveState {
  if (r.violations > 0 || !r.ok) return "violated";
  if (r.checked === 0) return "unchecked";
  return "holds";
}

type Reach =
  | { kind: "loading" }
  | { kind: "unreachable"; detail: string }
  | { kind: "unchecked"; detail: string }
  | { kind: "rows"; rows: SelfCheckRow[] };

function useService(name: string): { reach: Reach; at: number } {
  const q = useQuery({
    queryKey: ["proof", "invariants", name],
    queryFn: async ({ signal }) => {
      const data = await request<unknown>(name as Service, "/ops/invariants", { signal });
      const rows = parseRows(data);
      if (!rows) throw new ApiError(200, "BAD_RESPONSE", "The answer was not a list of checks.", "");
      return rows;
    },
    refetchInterval: POLL_MS,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (q.isError) {
    const e = q.error instanceof ApiError ? q.error : null;
    const at = q.errorUpdatedAt;
    if (e && (e.status === 401 || e.status === 403))
      return { at, reach: { kind: "unchecked", detail: "The self-check list needs a controller sign-in, so nothing was read." } };
    if (e && e.status === 404) return { at, reach: { kind: "unchecked", detail: "This service has no self-check route yet." } };
    const detail = !e || e.status === 0 ? "No answer from the service." : `The service answered with an error (${e.status}).`;
    return { at, reach: { kind: "unreachable", detail } };
  }
  if (q.data) return { at: q.dataUpdatedAt, reach: { kind: "rows", rows: q.data } };
  return { at: 0, reach: { kind: "loading" } };
}

function serviceLook(reach: Reach): { state: LiveState; counts: string } | null {
  if (reach.kind === "loading") return null;
  if (reach.kind === "unreachable") return { state: "unreachable", counts: "" };
  if (reach.kind === "unchecked") return { state: "unchecked", counts: "" };
  const s = { holds: 0, violated: 0, unchecked: 0 };
  for (const r of reach.rows) {
    const st = stateOf(r);
    if (st === "holds") s.holds += 1;
    else if (st === "violated") s.violated += 1;
    else s.unchecked += 1;
  }
  const state: LiveState = s.violated ? "violated" : s.holds ? "holds" : "unchecked";
  return { state, counts: `${s.holds} hold, ${s.violated} violated, ${s.unchecked} not checked` };
}

const timeFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function ServicePanel({ name, label, onTally }: { name: string; label: string; onTally: (name: string, t: Tally) => void }) {
  const { reach, at } = useService(name);
  const look = serviceLook(reach);
  const tally = useMemo<Tally>(() => {
    if (reach.kind === "rows") {
      const t: Tally = { ...ZERO };
      for (const r of reach.rows) t[stateOf(r) === "holds" ? "holds" : stateOf(r) === "violated" ? "violated" : "unchecked"] += 1;
            return t;
    }
    if (reach.kind === "unreachable") return { ...ZERO, unreachable: 1 };
    if (reach.kind === "unchecked") return { ...ZERO, unread: 1 };
    return { ...ZERO };
  }, [reach]);
  useEffect(() => onTally(name, tally), [name, tally, onTally]);

  return (
    <section className="proof-svc" aria-labelledby={`svc-${name}`} data-state={look?.state ?? "loading"}>
      <header className="proof-svc-head">
        <h3 id={`svc-${name}`} className="proof-svc-name">
          {label}
        </h3>
        {look ? <StatusBadge look={LIVE[look.state]} /> : <Skeleton w={96} h={24} />}
      </header>
      {reach.kind === "loading" ? (
        <div style={{ "--skel-min": "240px" } as CSSProperties}>
        <SkeletonRegion label={`Reading ${label} self-checks`}>
          <Skeleton h={18} />
          <Skeleton w="85%" h={18} />
          <Skeleton w="70%" h={18} />
        </SkeletonRegion>
        </div>
      ) : reach.kind === "rows" ? (
        reach.rows.length ? (
          <TableWrap label={`${label} self-checks`}>
            <table className="table proof-inv-table">
              <caption className="sr-only">{label} self-checks</caption>
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col" className="num">
                    Rows checked
                  </th>
                  <th scope="col">State</th>
                </tr>
              </thead>
              <tbody>
                {reach.rows.map((r) => (
                  <tr key={r.id + r.name}>
                    <td>
                      <span className="mono proof-id">{r.id}</span> {r.name}
                    </td>
                    <td className="num">{fmtInt(r.checked)}</td>
                    <td>
                      <StatusBadge look={LIVE[stateOf(r)]} />
                      {r.violations > 0 ? <span className="proof-note">{fmtInt(r.violations)} violating rows</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableWrap>
        ) : (
          <p className="proof-svc-msg">
            <Icon name="info" size={16} /> This service registers no checks, so nothing is claimed for it.
          </p>
        )
      ) : (
        <p className="proof-svc-msg">
          <Icon name={reach.kind === "unreachable" ? "alert" : "info"} size={16} /> {reach.detail}
        </p>
      )}
      <p className="proof-svc-foot">
        {look?.counts ? `${look.counts}. ` : ""}
        {at ? `Last answer at ${timeFmt.format(at)} IST.` : "Waiting for the first answer."}
      </p>
    </section>
  );
}

interface Tally {
  holds: number;
  violated: number;
  unchecked: number;
  /** Services that did not answer. */
  unreachable: number;
  /** Services that answered but refused or have no self-check route, so nothing was read. */
  unread: number;
}
const ZERO: Tally = { holds: 0, violated: 0, unchecked: 0, unreachable: 0, unread: 0 };

export function LiveInvariants() {
  const [tallies, setTallies] = useState<Record<string, Tally>>({});
  const onTally = useMemo(
    () => (name: string, t: Tally) =>
      setTallies((prev) => {
        const p = prev[name];
        if (p && (Object.keys(ZERO) as (keyof Tally)[]).every((k) => p[k] === t[k])) return prev;
        return { ...prev, [name]: t };
      }),
    [],
  );
  const sum = Object.values(tallies).reduce(
    (a, t) => ({
      holds: a.holds + t.holds,
      violated: a.violated + t.violated,
      unchecked: a.unchecked + t.unchecked,
      unreachable: a.unreachable + t.unreachable,
      unread: a.unread + t.unread,
    }),
    { ...ZERO },
  );
  const ready = Object.keys(tallies).length === SERVICES.length;
  return (
    <Panel>
      <p className="proof-blurb">
        Each service checks its own data with SQL and reports how many rows it looked at. Refreshed every 5 seconds. A check that looked at no rows is
        shown as not checked, and a service that does not answer is shown as unreachable. This is the weakest kind of evidence: the outside checks are
        on the board above.
      </p>
      <p className="proof-live-summary" role="status">
        {ready ? (
          <>
            <span className="mono">{sum.holds}</span> checks hold, <span className="mono">{sum.violated}</span> violated,{" "}
            <span className="mono">{sum.unchecked}</span> not checked. <span className="mono">{sum.unreachable}</span> of {SERVICES.length} services unreachable,{" "}
            <span className="mono">{sum.unread}</span> not readable.
          </>
        ) : (
          "Reading the services."
        )}
      </p>
      <div className="proof-svc-grid">
        {SERVICES.map((s) => (
          <ServicePanel key={s.name} name={s.name} label={s.label} onTally={onTally} />
        ))}
      </div>
    </Panel>
  );
}
