import { useId, useMemo, useState, type CSSProperties } from "react";
import { Button, ErrorState, Panel, Skeleton, SkeletonRegion, StatusBadge, TableWrap } from "../../design";
import { fmtDateTime, fmtInt } from "../../lib/format";
import { useLedger } from "./data";
import { RUN_LOOK } from "./verdict";
import type { LedgerFile, LedgerRun } from "./types";

interface Bucket {
  start: number;
  pass: number;
  fail: number;
  infra: number;
}

const STEPS_MIN = [15, 30, 60, 180, 360, 1440];
const IST = "Asia/Kolkata";
const hm = new Intl.DateTimeFormat("en-GB", { timeZone: IST, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dm = new Intl.DateTimeFormat("en-GB", { timeZone: IST, day: "numeric", month: "short" });
const label = (t: number) => `${dm.format(t)} ${hm.format(t)}`;

export function bucketRuns(runs: LedgerRun[], maxBars = 14): { buckets: Bucket[]; stepMin: number } {
  if (!runs.length) return { buckets: [], stepMin: 60 };
  const first = Date.parse(runs[0]!.at);
  const last = Date.parse(runs[runs.length - 1]!.at);
  const stepMin = STEPS_MIN.find((m) => (last - first) / (m * 60_000) + 1 <= maxBars) ?? 1440;
  const step = stepMin * 60_000;
  const origin = Math.floor(first / step) * step;
  const n = Math.floor((last - origin) / step) + 1;
  const buckets: Bucket[] = Array.from({ length: n }, (_, i) => ({ start: origin + i * step, pass: 0, fail: 0, infra: 0 }));
  for (const r of runs) {
    const b = buckets[Math.floor((Date.parse(r.at) - origin) / step)]!;
    if (r.result === "PASS") b.pass += 1;
    else if (r.result === "FAIL") b.fail += 1;
    else b.infra += 1;
  }
  return { buckets, stepMin };
}

const W = 720;
const H = 280;
const M = { l: 44, r: 12, t: 12, b: 44 };

function Chart({ buckets, stepMin }: { buckets: Bucket[]; stepMin: number }) {
  const uid = useId().replaceAll(":", "");
  const max = Math.max(1, ...buckets.map((b) => b.pass + b.fail + b.infra));
  const niceMax = max <= 5 ? 5 : Math.ceil(max / 5) * 5;
  const iw = W - M.l - M.r;
  const ih = H - M.t - M.b;
  const slot = iw / buckets.length;
  const bw = Math.max(8, Math.min(44, slot * 0.7));
  const y = (v: number) => M.t + ih - (v / niceMax) * ih;
  const ticks = [0, 1, 2, 3, 4].map((i) => Math.round((niceMax / 4) * i));
  const every = Math.ceil(buckets.length / 7);
  return (
    <div className="proof-chart-wrap" role="region" aria-label="Runs over time, chart" tabIndex={0}>
      <svg className="proof-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${uid}t ${uid}d`}>
        <title id={`${uid}t`}>Test runs over time</title>
        <desc id={`${uid}d`}>
          Stacked columns of passing, failing and infrastructure runs per {stepMin >= 60 ? `${stepMin / 60} hour` : `${stepMin} minute`} period. The same numbers are in the table below the chart.
        </desc>
        <defs>
          <pattern id={`${uid}f`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--danger-tint)" />
            <rect width="3" height="6" fill="var(--danger-edge)" />
          </pattern>
          <pattern id={`${uid}i`} width="6" height="6" patternUnits="userSpaceOnUse">
            <rect width="6" height="6" fill="var(--warning-tint)" />
            <circle cx="3" cy="3" r="1.4" fill="var(--warning-edge)" />
          </pattern>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={M.l - 8} y={y(t) + 4} textAnchor="end" className="proof-axis">
              {t}
            </text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const x = M.l + i * slot + (slot - bw) / 2;
          let top = 0;
          const seg = (n: number, fill: string, key: string) => {
            if (!n) return null;
            const h = (n / niceMax) * ih;
            top += n;
            return <rect key={key} x={x} y={y(top)} width={bw} height={h} fill={fill} stroke="var(--bg)" strokeWidth="1" className="proof-seg" style={{ "--i": i } as CSSProperties} />;
          };
          return (
            <g key={b.start}>
              {seg(b.fail, `url(#${uid}f)`, "f")}
              {seg(b.infra, `url(#${uid}i)`, "i")}
              {seg(b.pass, "var(--success-edge)", "p")}
              {i % every === 0 ? (
                <text x={x + bw / 2} y={H - M.b + 18} textAnchor="middle" className="proof-axis">
                  {hm.format(b.start)}
                </text>
              ) : null}
              {i % every === 0 && (i === 0 || dm.format(b.start) !== dm.format(buckets[i - every]?.start ?? 0)) ? (
                <text x={x + bw / 2} y={H - M.b + 34} textAnchor="middle" className="proof-axis proof-axis-dim">
                  {dm.format(b.start)}
                </text>
              ) : null}
            </g>
          );
        })}
        <text x={12} y={M.t + ih / 2} className="proof-axis" textAnchor="middle" transform={`rotate(-90 12 ${M.t + ih / 2})`}>
          Runs
        </text>
      </svg>
    </div>
  );
}

function Legend() {
  return (
    <ul className="proof-legend" aria-label="Chart key">
      <li>
        <svg width="16" height="16" aria-hidden="true">
          <rect width="16" height="16" fill="var(--success-edge)" />
        </svg>
        Pass
      </li>
      <li>
        <svg width="16" height="16" aria-hidden="true">
          <defs>
            <pattern id="lg-f" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--danger-tint)" />
              <rect width="3" height="6" fill="var(--danger-edge)" />
            </pattern>
          </defs>
          <rect width="16" height="16" fill="url(#lg-f)" stroke="var(--danger-edge)" />
        </svg>
        Fail (a bug or a wrong expectation found)
      </li>
      <li>
        <svg width="16" height="16" aria-hidden="true">
          <defs>
            <pattern id="lg-i" width="6" height="6" patternUnits="userSpaceOnUse">
              <rect width="6" height="6" fill="var(--warning-tint)" />
              <circle cx="3" cy="3" r="1.4" fill="var(--warning-edge)" />
            </pattern>
          </defs>
          <rect width="16" height="16" fill="url(#lg-i)" stroke="var(--warning-edge)" />
        </svg>
        Infra (machine or stack was down, not a code result)
      </li>
    </ul>
  );
}

function actual(r: LedgerRun): string {
  if (r.total === null || r.passed === null) return "no test count (a scenario verdict)";
  return `${fmtInt(r.passed)} of ${fmtInt(r.total)} passed${r.failed ? `, ${fmtInt(r.failed)} failed` : ""}`;
}

const STORY_FOLD = 5;

function Story({ runs }: { runs: LedgerRun[] }) {
  const [all, setAll] = useState(false);
  const reds = runs.filter((r) => r.result !== "PASS");
  const folded = !all && reds.length > STORY_FOLD;
  const items = (folded ? reds.slice(0, STORY_FOLD) : reds).map((r) => {
    const next = runs.find((x) => x.suite === r.suite && x.result === "PASS" && Date.parse(x.at) > Date.parse(r.at));
    return { r, next };
  });
  return (
    <>
    <ol className="proof-story">
      {items.map(({ r, next }) => (
        <li key={r.at + r.suite} className="proof-story-item">
          <div className="proof-story-head">
            <StatusBadge look={RUN_LOOK[r.result]} />
            <span className="mono proof-id">{r.suite}</span>
            <time className="proof-dim" dateTime={r.at}>
              {fmtDateTime(r.at)}
            </time>
          </div>
          <p className="proof-story-line">
            Expected {r.expected ?? "no stated expectation"}. Got {actual(r)}.
          </p>
          {r.note ? <p className="proof-story-note">{r.note}</p> : null}
          {r.failures.length ? (
            <p className="proof-story-fails mono">
              {r.failures.slice(0, 3).join("; ")}
              {r.failures.length > 3 ? ` and ${r.failures.length - 3} more` : ""}
            </p>
          ) : null}
          <p className="proof-story-next">
            {next ? (
              <>
                <StatusBadge look={RUN_LOOK.PASS} label="Green again" /> <time dateTime={next.at}>{fmtDateTime(next.at)}</time>
                {next.commit ? <span className="mono"> commit {next.commit}</span> : null}
              </>
            ) : (
              <span className="proof-open">No green run of this suite yet.</span>
            )}
          </p>
        </li>
      ))}
    </ol>
      {reds.length > STORY_FOLD ? (
        <Button variant="secondary" dense aria-expanded={all} onClick={() => setAll((v) => !v)}>
          {all ? `Show the first ${STORY_FOLD} only` : `Show all ${fmtInt(reds.length)} red runs`}
        </Button>
      ) : null}
    </>
  );
}

function SuiteState({ runs }: { runs: LedgerRun[] }) {
  const latest = new Map<string, LedgerRun>();
  for (const r of runs) latest.set(r.suite, r);
  const all = [...latest.values()];
  const green = all.filter((r) => r.result === "PASS").length;
  const red = all.filter((r) => r.result !== "PASS");
  return (
    <p className="proof-blurb">
      Latest run of each suite: <span className="mono">{green}</span> of <span className="mono">{all.length}</span> suites are green
      {red.length ? (
        <>
          . Not green: <span className="mono">{red.map((r) => r.suite).join(", ")}</span>.
        </>
      ) : (
        "."
      )}
    </p>
  );
}

function Content({ data }: { data: LedgerFile }) {
  const { buckets, stepMin } = useMemo(() => bucketRuns(data.runs), [data.runs]);
  const { totals } = data;
  return (
    <Panel>
      <p className="proof-blurb">
        Every test run of any kind is written to a ledger, failures included. They are the story of what was found and fixed.
      </p>
      <dl className="proof-totals">
        <div>
          <dt>Runs</dt>
          <dd className="mono-big">{fmtInt(totals.runs)}</dd>
        </div>
        <div>
          <dt>Pass</dt>
          <dd className="mono-big">{fmtInt(totals.pass)}</dd>
        </div>
        <div>
          <dt>Fail</dt>
          <dd className="mono-big">{fmtInt(totals.fail)}</dd>
        </div>
        <div>
          <dt>Infra</dt>
          <dd className="mono-big">{fmtInt(totals.infra)}</dd>
        </div>
        <div>
          <dt>Span</dt>
          <dd className="proof-span">{data.first && data.last ? `${label(Date.parse(data.first))} to ${label(Date.parse(data.last))} IST` : "None"}</dd>
        </div>
      </dl>
      <SuiteState runs={data.runs} />
      {buckets.length ? (
        <>
          <Chart buckets={buckets} stepMin={stepMin} />
          <Legend />
          <details className="proof-details">
            <summary>Show the numbers behind the chart</summary>
            <TableWrap label="Runs per period, table">
              <table className="table">
                <caption className="sr-only">Runs per period</caption>
                <thead>
                  <tr>
                    <th scope="col">Period starting (IST)</th>
                    <th scope="col" className="num">Pass</th>
                    <th scope="col" className="num">Fail</th>
                    <th scope="col" className="num">Infra</th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((b) => (
                    <tr key={b.start}>
                      <td className="mono-cell">{label(b.start)}</td>
                      <td className="num">{b.pass}</td>
                      <td className="num">{b.fail}</td>
                      <td className="num">{b.infra}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableWrap>
          </details>
        </>
      ) : null}
      <h3 className="proof-sub">Red runs and how they ended</h3>
      <Story runs={data.runs} />
      <details className="proof-details">
        <summary>Show all {fmtInt(data.runs.length)} runs</summary>
        <TableWrap label="All runs, table">
          <table className="table">
            <caption className="sr-only">All runs, oldest first</caption>
            <thead>
              <tr>
                <th scope="col">When (IST)</th>
                <th scope="col">Suite</th>
                <th scope="col">Commit</th>
                <th scope="col">Expected</th>
                <th scope="col">Actual</th>
                <th scope="col">Result</th>
              </tr>
            </thead>
            <tbody>
              {data.runs.map((r) => (
                <tr key={r.at + r.suite + (r.commit ?? "")}>
                  <td className="mono-cell">{fmtDateTime(r.at)}</td>
                  <td className="mono-cell">{r.suite}</td>
                  <td className="mono-cell">{r.commit ?? "none"}</td>
                  <td>{r.expected ?? "none"}</td>
                  <td className="mono-cell">{actual(r)}</td>
                  <td>
                    <StatusBadge look={RUN_LOOK[r.result]} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableWrap>
      </details>
    </Panel>
  );
}

export function TestHistory() {
  const q = useLedger();
  if (q.isPending)
    return (
      <div style={{ "--skel-min": "520px" } as CSSProperties}>
      <SkeletonRegion label="Loading the test history">
        <div className="panel">
          <Skeleton h={14} w="60%" />
          <div className="proof-skel-totals">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} h={44} />
            ))}
          </div>
          <Skeleton h={240} />
        </div>
      </SkeletonRegion>
      </div>
    );
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="The test history could not load." />;
  return <div className="fade-in"><Content data={q.data} /></div>;
}
