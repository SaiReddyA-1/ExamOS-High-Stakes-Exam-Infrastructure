import { useId, useMemo, type CSSProperties, type ReactNode } from "react";
import { ErrorState, Panel, Skeleton, SkeletonRegion, StatusBadge, TableWrap } from "../../design";
import { fmtDateTime, fmtInt } from "../../lib/format";
import { useLedger, useScenarioRuns } from "./data";
import { bucketRuns } from "./History";
import { VERDICT } from "./verdict";
import type { LedgerFile, ScenarioRun, ScenarioRunsFile } from "./types";

const NAME: Record<string, string> = { "1": "S1", "2": "S2", "4": "S4", "7": "S7", "10": "S10", chaos: "Chaos" };
const ORDER = ["1", "2", "4", "7", "10", "chaos"];
const sName = (id: string) => NAME[id] ?? `S${id}`;
const sec = (v: number | null) => (v === null ? "none" : v >= 100 ? `${Math.round(v)} s` : `${v.toFixed(1)} s`);

/** The newest run of every scenario and seed pair. Runs arrive oldest first. */
function latestPerPair(runs: ScenarioRun[]): ScenarioRun[] {
  const m = new Map<string, ScenarioRun>();
  for (const r of runs) m.set(`${r.scenario}|${r.seed}`, r);
  return [...m.values()];
}

function Patterns({ uid }: { uid: string }) {
  return (
    <defs>
      <pattern id={`${uid}f`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="var(--danger-tint)" />
        <rect width="3" height="6" fill="var(--danger-edge)" />
      </pattern>
      <pattern id={`${uid}b`} width="6" height="6" patternUnits="userSpaceOnUse">
        <rect width="6" height="6" fill="var(--warning-tint)" />
        <circle cx="3" cy="3" r="1.4" fill="var(--warning-edge)" />
      </pattern>
    </defs>
  );
}

function Figure({ title, desc, uid, children, w, h }: { title: string; desc: string; uid: string; children: ReactNode; w: number; h: number }) {
  return (
    <div className="proof-chart-wrap" role="region" aria-label={`${title}, chart`} tabIndex={0}>
      <svg className="proof-chart" style={{ maxWidth: w < 600 ? 520 : undefined }} viewBox={`0 0 ${w} ${h}`} role="img" aria-labelledby={`${uid}t ${uid}d`}>
        <title id={`${uid}t`}>{title}</title>
        <desc id={`${uid}d`}>{desc}</desc>
        {children}
      </svg>
    </div>
  );
}

function Key({ items }: { items: { label: string; kind: "pass" | "fail" | "blocked" | "none" }[] }) {
  return (
    <ul className="proof-legend" aria-label="Chart key">
      {items.map((i) => (
        <li key={i.label}>
          <svg width="16" height="16" aria-hidden="true">
            <defs>
              <pattern id={`k${i.kind}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect width="6" height="6" fill="var(--danger-tint)" />
                <rect width="3" height="6" fill="var(--danger-edge)" />
              </pattern>
            </defs>
            {i.kind === "pass" ? <rect width="16" height="16" fill="var(--success-edge)" /> : null}
            {i.kind === "fail" ? <rect width="16" height="16" fill={`url(#k${i.kind})`} stroke="var(--danger-edge)" /> : null}
            {i.kind === "blocked" ? <rect width="16" height="16" fill="var(--warning-tint)" stroke="var(--warning-edge)" /> : null}
            {i.kind === "none" ? <rect width="16" height="16" fill="var(--sunken)" stroke="var(--neutral-edge)" /> : null}
          </svg>
          {i.label}
        </li>
      ))}
    </ul>
  );
}

function Alt({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className="proof-details">
      <summary>Show the numbers behind the chart</summary>
      <TableWrap label={`${label}, table`}>{children}</TableWrap>
    </details>
  );
}

/* ---------- 1. result matrix ---------- */

function Matrix({ runs }: { runs: ScenarioRun[] }) {
  const uid = useId().replaceAll(":", "");
  const latest = latestPerPair(runs);
  const seeds = [...new Set(runs.map((r) => r.seed).filter((s): s is number => s !== null))].sort((a, b) => a - b);
  const scenarios = ORDER.filter((id) => runs.some((r) => r.scenario === id));
  const count = (sc: string, seed: number) => runs.filter((r) => r.scenario === sc && r.seed === seed).length;
  const cell = (sc: string, seed: number) => latest.find((r) => r.scenario === sc && r.seed === seed) ?? null;
  const LW = 190, CW = 150, RH = 56, T = 36;
  const W = LW + CW * seeds.length + 12;
  const H = T + RH * scenarios.length + 8;
  return (
    <>
      <Figure uid={uid} w={W} h={H} title="Result of each scenario for each seed" desc="A grid with one row per scenario and one column per seed. Each cell holds the word PASS, FAIL, BLOCKED or not run, the run time, and how many runs were made. The table below the chart has the same data.">
        <Patterns uid={uid} />
        {seeds.map((s, ci) => (
          <text key={s} x={LW + ci * CW + CW / 2} y={22} textAnchor="middle" className="proof-axis">{`Seed ${s}`}</text>
        ))}
        {scenarios.map((sc, ri) => {
          const y = T + ri * RH;
          const title = runs.find((r) => r.scenario === sc)?.title ?? "";
          return (
            <g key={sc}>
              <text x={0} y={y + 24} className="proof-axis proof-axis-ink">{sName(sc)}</text>
              <text x={0} y={y + 42} className="proof-axis">{title.length > 26 ? `${title.slice(0, 25)}...` : title}</text>
              {seeds.map((s, ci) => {
                const c = cell(sc, s);
                const x = LW + ci * CW + 4;
                const fill = !c ? "var(--sunken)" : c.verdict === "PASS" ? "var(--success-tint)" : c.verdict === "FAIL" ? `url(#${uid}f)` : "var(--warning-tint)";
                const edge = !c ? "var(--neutral-edge)" : c.verdict === "PASS" ? "var(--success-edge)" : c.verdict === "FAIL" ? "var(--danger-edge)" : "var(--warning-edge)";
                return (
                  <g key={s}>
                    <rect x={x} y={y + 3} width={CW - 8} height={RH - 8} fill={fill} stroke={edge} strokeWidth="1" />
                    <rect x={x + 6} y={y + 9} width={c ? 70 : 78} height={20} fill="var(--surface)" />
                    <text x={x + 10} y={y + 24} className="proof-cell-word">{c ? c.verdict : "NOT RUN"}</text>
                    <text x={x + 10} y={y + 44} className="proof-axis proof-axis-ink">{c ? `${sec(c.durationS)}, ${count(sc, s)} ${count(sc, s) === 1 ? "run" : "runs"}` : "no run"}</text>
                  </g>
                );
              })}
            </g>
          );
        })}
      </Figure>
      <Key items={[{ label: "Pass", kind: "pass" }, { label: "Fail", kind: "fail" }, { label: "Blocked", kind: "blocked" }, { label: "Not run", kind: "none" }]} />
      <p className="proof-note">Each cell shows the newest run of that scenario and seed. Earlier red runs of the same pair are listed in the table.</p>
      <Alt label="Scenario by seed">
        <table className="table">
          <caption className="sr-only">Scenario runs, oldest first</caption>
          <thead>
            <tr>
              <th scope="col">Scenario</th>
              <th scope="col" className="num">Seed</th>
              <th scope="col">When (IST)</th>
              <th scope="col">Commit</th>
              <th scope="col">Verdict</th>
              <th scope="col" className="num">Time</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={`${r.scenario}${r.seed}${r.at}`}>
                <td>{sName(r.scenario)}</td>
                <td className="num">{r.seed ?? "none"}</td>
                <td className="mono-cell">{fmtDateTime(r.at)}</td>
                <td className="mono-cell">{r.commit ?? "none"}</td>
                <td><StatusBadge look={VERDICT[r.verdict]} /></td>
                <td className="num">{sec(r.durationS)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Alt>
    </>
  );
}

/* ---------- horizontal bars (duration, faults, rows) ---------- */

interface Bar {
  key: string;
  label: string;
  value: number;
  text: string;
  mark?: "fail" | "blocked" | "none";
}

function HBars({ bars, title, desc, unit, empty }: { bars: Bar[]; title: string; desc: string; unit: string; empty?: string }) {
  const uid = useId().replaceAll(":", "");
  const LW = 150, RW = 150, RH = 30, W = 720;
  const max = Math.max(1, ...bars.map((b) => b.value));
  const iw = W - LW - RW;
  const H = bars.length * RH + 24;
  return (
    <Figure uid={uid} w={W} h={H} title={title} desc={desc}>
      <Patterns uid={uid} />
      <line x1={LW} x2={LW} y1={4} y2={H - 16} stroke="var(--border-strong)" />
      {bars.map((b, i) => {
        const y = 8 + i * RH;
        const w = Math.max(b.value > 0 ? 3 : 0, (b.value / max) * iw);
        const fill = b.mark === "fail" ? `url(#${uid}f)` : b.mark === "blocked" ? `url(#${uid}b)` : "var(--success-edge)";
        const stroke = b.mark === "fail" ? "var(--danger-edge)" : b.mark === "blocked" ? "var(--warning-edge)" : "none";
        return (
          <g key={b.key}>
            <text x={LW - 8} y={y + 15} textAnchor="end" className="proof-axis proof-axis-ink">{b.label}</text>
            <rect x={LW} y={y} width={w} height={20} fill={fill} stroke={stroke} className="proof-hbar" style={{ "--i": i } as CSSProperties} />
            <text x={LW + w + 8} y={y + 15} className="proof-axis proof-axis-ink">{b.text}</text>
          </g>
        );
      })}
      <text x={LW} y={H - 2} className="proof-axis proof-axis-dim">{empty ?? `Bar length: ${unit}`}</text>
    </Figure>
  );
}

function Durations({ runs }: { runs: ScenarioRun[] }) {
  const latest = latestPerPair(runs).filter((r) => r.durationS !== null).sort((a, b) => ORDER.indexOf(a.scenario) - ORDER.indexOf(b.scenario) || (a.seed ?? 0) - (b.seed ?? 0));
  const bars: Bar[] = latest.map((r) => ({
    key: `${r.scenario}${r.seed}`, label: `${sName(r.scenario)}, seed ${r.seed ?? "none"}`, value: r.durationS ?? 0,
    text: `${sec(r.durationS)} ${r.verdict}`, ...(r.verdict === "FAIL" ? { mark: "fail" as const } : r.verdict === "BLOCKED" ? { mark: "blocked" as const } : {}),
  }));
  return (
    <>
      <HBars bars={bars} unit="seconds" title="Run time of each scenario and seed" desc="Horizontal bars, one per scenario and seed, for the newest run of each. Bar length is the run time in seconds. A failed run is hatched and is labelled FAIL. The table below has the same numbers." />
      <Key items={[{ label: "Pass", kind: "pass" }, { label: "Fail", kind: "fail" }]} />
      <Alt label="Run time">
        <table className="table">
          <caption className="sr-only">Run time of the newest run of each scenario and seed</caption>
          <thead>
            <tr><th scope="col">Scenario</th><th scope="col" className="num">Seed</th><th scope="col" className="num">Seconds</th><th scope="col">Verdict</th></tr>
          </thead>
          <tbody>
            {latest.map((r) => (
              <tr key={`${r.scenario}${r.seed}`}>
                <td>{sName(r.scenario)}</td>
                <td className="num">{r.seed ?? "none"}</td>
                <td className="num">{r.durationS}</td>
                <td><StatusBadge look={VERDICT[r.verdict]} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Alt>
    </>
  );
}

/* ---------- pass and fail over time ---------- */

function OverTime({ ledger }: { ledger: LedgerFile }) {
  const uid = useId().replaceAll(":", "");
  const { buckets, stepMin } = useMemo(() => bucketRuns(ledger.runs, 16), [ledger.runs]);
  const W = 720, H = 260, M = { l: 48, r: 12, t: 12, b: 44 };
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const slot = iw / Math.max(1, buckets.length);
  const bw = Math.max(8, Math.min(40, slot * 0.7));
  const y = (p: number) => M.t + ih - p * ih;
  const hm = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const dm = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
  const every = Math.ceil(buckets.length / 8);
  const pct = (b: { pass: number; fail: number; infra: number }) => Math.round((b.pass / Math.max(1, b.pass + b.fail + b.infra)) * 100);
  return (
    <>
      <Figure uid={uid} w={W} h={H} title="Share of passing runs over time" desc={`One column per ${stepMin >= 60 ? `${stepMin / 60} hour` : `${stepMin} minute`} period. Each column is full height; the solid part is the share of runs that passed and the hatched part is the share that did not. The table below has the counts.`}>
        <Patterns uid={uid} />
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} stroke="var(--border)" />
            <text x={M.l - 8} y={y(t) + 4} textAnchor="end" className="proof-axis">{`${t * 100}%`}</text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const total = b.pass + b.fail + b.infra;
          const x = M.l + i * slot + (slot - bw) / 2;
          const p = total ? b.pass / total : 0;
          return (
            <g key={b.start}>
              {total ? (
                <>
                  <rect x={x} y={y(1)} width={bw} height={(1 - p) * ih} fill={`url(#${uid}f)`} stroke="var(--danger-edge)" strokeWidth={p < 1 ? 1 : 0} className="proof-seg" style={{ "--i": i } as CSSProperties} />
                  <rect x={x} y={y(p)} width={bw} height={p * ih} fill="var(--success-edge)" className="proof-seg" style={{ "--i": i } as CSSProperties} />
                </>
              ) : null}
              {i % every === 0 ? (
                <>
                  <text x={x + bw / 2} y={H - M.b + 18} textAnchor="middle" className="proof-axis">{hm.format(b.start)}</text>
                  <text x={x + bw / 2} y={H - M.b + 34} textAnchor="middle" className="proof-axis proof-axis-dim">{dm.format(b.start)}</text>
                </>
              ) : null}
            </g>
          );
        })}
      </Figure>
      <Key items={[{ label: "Passed", kind: "pass" }, { label: "Failed or infrastructure", kind: "fail" }]} />
      <Alt label="Pass and fail over time">
        <table className="table">
          <caption className="sr-only">Passing share per period</caption>
          <thead>
            <tr><th scope="col">Period starting (IST)</th><th scope="col" className="num">Pass</th><th scope="col" className="num">Fail</th><th scope="col" className="num">Infra</th><th scope="col" className="num">Pass share</th></tr>
          </thead>
          <tbody>
            {buckets.map((b) => (
              <tr key={b.start}>
                <td className="mono-cell">{`${dm.format(b.start)} ${hm.format(b.start)}`}</td>
                <td className="num">{b.pass}</td>
                <td className="num">{b.fail}</td>
                <td className="num">{b.infra}</td>
                <td className="num">{b.pass + b.fail + b.infra ? `${pct(b)}%` : "none"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Alt>
    </>
  );
}

/* ---------- invariants by rows checked ---------- */

function Invariants({ runs }: { runs: ScenarioRun[] }) {
  const latest = latestPerPair(runs);
  const ids = Array.from({ length: 10 }, (_, i) => `INV${i + 1}`);
  const rows = ids.map((id) => {
    let checked = 0, viol = 0, fail = false, titleText = "";
    for (const r of latest)
      for (const inv of r.invariants)
        if (inv.id === id) {
          checked += inv.rowsChecked;
          viol += inv.violations;
          titleText = titleText || inv.title;
          if (inv.status === "fail" || inv.violations > 0) fail = true;
        }
    const state = fail ? "Failing" : checked > 0 ? "Holds" : "Not checked";
    return { id, checked, viol, state, title: titleText };
  });
  const bars: Bar[] = rows.map((r) => ({
    key: r.id, label: r.id, value: r.checked, text: `${fmtInt(r.checked)} rows, ${r.state}`,
    ...(r.state === "Failing" ? { mark: "fail" as const } : r.state === "Not checked" ? { mark: "none" as const } : {}),
  }));
  return (
    <>
      <HBars bars={bars} unit="rows checked, newest run of each scenario and seed added together" title="Rows checked by each invariant" desc="Horizontal bars, one per invariant. Bar length is the number of rows the checks read, added across the newest run of every scenario and seed. The word after the number says whether the invariant held, failed or was not checked. The table below has the same numbers." />
      <p className="proof-note">An invariant holds only when its checks read at least one row and found no violation. A bar of zero means the scenarios run so far did not exercise it.</p>
      <Alt label="Invariants by rows checked">
        <table className="table">
          <caption className="sr-only">Invariants, rows checked and violations</caption>
          <thead>
            <tr><th scope="col">Invariant</th><th scope="col">What it says</th><th scope="col" className="num">Rows checked</th><th scope="col" className="num">Violations</th><th scope="col">State</th></tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="mono-cell">{r.id}</td>
                <td>{r.title || "Not exercised by any recorded scenario"}</td>
                <td className="num">{fmtInt(r.checked)}</td>
                <td className="num">{fmtInt(r.viol)}</td>
                <td>{r.state}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Alt>
    </>
  );
}

/* ---------- faults per scenario ---------- */

function Faults({ runs }: { runs: ScenarioRun[] }) {
  const byScenario = ORDER.filter((id) => runs.some((r) => r.scenario === id)).map((id) => {
    const mine = runs.filter((r) => r.scenario === id);
    const withFaults = [...mine].reverse().find((r) => r.faults.length > 0) ?? mine[mine.length - 1]!;
    return { id, run: withFaults, total: withFaults.faults.reduce((a, f) => a + f.count, 0) };
  });
  const bars: Bar[] = byScenario.map((s) => ({ key: s.id, label: sName(s.id), value: s.total, text: `${fmtInt(s.total)} injected` }));
  return (
    <>
      <HBars bars={bars} unit="faults injected in the newest run that reported them" title="Faults injected in each scenario" desc="Horizontal bars, one per scenario. Bar length is the number of faults the scenario injected, counted from the numbers the run itself reported. The table below names each kind." />
      <p className="proof-note">Counts come from the run's own evidence. A scenario that reports no count shows zero here and the text it printed in the table.</p>
      <Alt label="Faults injected">
        <table className="table">
          <caption className="sr-only">Faults injected per scenario</caption>
          <thead>
            <tr><th scope="col">Scenario</th><th scope="col">Kind</th><th scope="col" className="num">Count</th><th scope="col">Run</th></tr>
          </thead>
          <tbody>
            {byScenario.flatMap((s) =>
              s.run.faults.length
                ? s.run.faults.map((f) => (
                    <tr key={`${s.id}${f.name}`}>
                      <td>{sName(s.id)}</td><td>{f.name}</td><td className="num">{fmtInt(f.count)}</td>
                      <td className="mono-cell">{`seed ${s.run.seed ?? "none"}, ${fmtDateTime(s.run.at)}`}</td>
                    </tr>
                  ))
                : [
                    <tr key={s.id}>
                      <td>{sName(s.id)}</td><td>{s.run.faultsText || "none reported"}</td><td className="num">0</td>
                      <td className="mono-cell">{`seed ${s.run.seed ?? "none"}, ${fmtDateTime(s.run.at)}`}</td>
                    </tr>,
                  ],
            )}
          </tbody>
        </table>
      </Alt>
    </>
  );
}

/* ---------- section ---------- */

function Content({ ledger, scen }: { ledger: LedgerFile; scen: ScenarioRunsFile }) {
  const runs = scen.runs;
  const t = scen.totals;
  return (
    <Panel>
      <p className="proof-blurb">
        The scenario runs behind this page, read from the runner's own output: {fmtInt(t.runs)} runs, {fmtInt(t.pass)} passed, {fmtInt(t.fail + t.blocked)} did not. Red runs stay in, because they are how the faults were found.
      </p>
      <h3 className="proof-sub">Scenario by seed</h3>
      <Matrix runs={runs} />
      <h3 className="proof-sub">Run time per scenario</h3>
      <Durations runs={runs} />
      <h3 className="proof-sub">Pass and fail over time, from red to green</h3>
      <OverTime ledger={ledger} />
      <h3 className="proof-sub">Invariants by rows checked</h3>
      <Invariants runs={runs} />
      <h3 className="proof-sub">Faults injected per scenario</h3>
      <Faults runs={runs} />
    </Panel>
  );
}

export function Analytics() {
  const s = useScenarioRuns();
  const l = useLedger();
  if (s.isPending || l.isPending)
    return (
      <div style={{ "--skel-min": "520px" } as CSSProperties}>
        <SkeletonRegion label="Loading the analytics">
          <div className="panel">
            <Skeleton h={14} w="60%" />
            <Skeleton h={240} />
            <Skeleton h={180} />
          </div>
        </SkeletonRegion>
      </div>
    );
  if (s.isError) return <ErrorState error={s.error} onRetry={() => void s.refetch()} title="The scenario run data could not load." />;
  if (l.isError) return <ErrorState error={l.error} onRetry={() => void l.refetch()} title="The test ledger could not load." />;
  return (
    <div className="fade-in">
      <Content ledger={l.data} scen={s.data} />
    </div>
  );
}
