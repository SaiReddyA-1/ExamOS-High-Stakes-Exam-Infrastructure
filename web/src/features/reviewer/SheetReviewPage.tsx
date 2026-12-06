import type { CSSProperties } from "react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, EmptyState, ErrorState, Icon, KeyValue, PageHeading, Skeleton, SkeletonRegion, buttonClass } from "../../design";
import { ApiError } from "../../lib/api";
import { scanning, type ReviewSheet } from "../controller/api";
import { Badge, ConfirmDialog, ProgressBar, ToastProvider, fmtInt, useToast } from "../controller/kit";
import "./reviewer.css";

const OPTIONS = ["A", "B", "C", "D", "-"] as const;
type Val = (typeof OPTIONS)[number] | "";
const BLOCKS = [0, 1, 2, 3, 4];

function initial(sheet: ReviewSheet): { answers: Val[]; flagged: Set<number> } {
  const answers: Val[] = [];
  const flagged = new Set<number>(sheet.lowConfidence.filter((n) => n >= 1 && n <= 150));
  for (let i = 0; i < 150; i++) {
    const ch = sheet.partial?.[i] ?? "";
    if (ch === "A" || ch === "B" || ch === "C" || ch === "D" || ch === "-") answers.push(ch);
    else {
      answers.push("");
      flagged.add(i + 1);
    }
  }
  return { answers, flagged };
}

interface RowProps {
  q: number;
  value: Val;
  flagged: boolean;
  confirmed: boolean;
  onPick: (q: number, v: Val) => void;
}

const Row = memo(function Row({ q, value, flagged, confirmed, onPick }: RowProps) {
  const state = !flagged ? "plain" : confirmed ? "confirmed" : "check";
  return (
    <fieldset className={`rv-row rv-row-${state}`} data-q={q}>
      <legend className="sr-only">{flagged ? `Question ${q}, low confidence` : `Question ${q}`}</legend>
      <span className="rv-qno mono" aria-hidden="true">
        {q}
      </span>
      <span className="rv-bubbles">
        {OPTIONS.map((o) => (
          <label key={o} className="rv-bubble">
            <input
              type="radio"
              name={`q${q}`}
              value={o}
              checked={value === o}
              onChange={() => onPick(q, o)}
              aria-label={o === "-" ? `Question ${q}: blank` : `Question ${q}: ${o}`}
            />
            <span className="rv-dot" aria-hidden="true">
              {o === "-" ? "" : o}
            </span>
          </label>
        ))}
      </span>
      <span className="rv-flag">
        {state === "check" ? (
          <>
            <Icon name="alert" size={16} />
            <span>check</span>
          </>
        ) : state === "confirmed" ? (
          <>
            <Icon name="check" size={16} />
            <span>confirmed</span>
          </>
        ) : null}
      </span>
    </fieldset>
  );
});

function SheetEditor({ sheet }: { sheet: ReviewSheet }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const init = useMemo(() => initial(sheet), [sheet]);
  const [answers, setAnswers] = useState<Val[]>(init.answers);
  const [confirmed, setConfirmed] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [voidOpen, setVoidOpen] = useState(false);
  const [taken, setTaken] = useState(false);
  const [failure, setFailure] = useState<ApiError | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  const flaggedList = useMemo(() => [...init.flagged].sort((a, b) => a - b), [init]);
  const confirmedCount = flaggedList.filter((n) => confirmed.has(n)).length;
  const allConfirmed = confirmedCount === flaggedList.length;
  const nextFlagged = flaggedList.find((n) => !confirmed.has(n));

  const pick = useCallback((q: number, v: Val) => {
    setAnswers((a) => {
      const n = a.slice();
      n[q - 1] = v;
      return n;
    });
    setConfirmed((c) => (c.has(q) ? c : new Set(c).add(q)));
  }, []);

  const focusRow = useCallback((q: number) => {
    const row = grid.current?.querySelector<HTMLElement>(`[data-q="${q}"]`);
    const target = row?.querySelector<HTMLInputElement>("input:checked") ?? row?.querySelector<HTMLInputElement>("input");
    target?.focus();
    row?.scrollIntoView({ block: "center", behavior: "auto" });
  }, []);

  const resolve = useCallback(async () => {
    if (!allConfirmed || busy || answers.some((a) => a === "")) return;
    setBusy(true);
    setFailure(null);
    try {
      await scanning.resolve(sheet.sheetId, { answers: answers.join("") });
      toast("success", "Sheet resolved. Its answers go to scoring.");
      await qc.invalidateQueries({ queryKey: ["review", "queue"] });
      const queue = await scanning.queue().catch(() => null);
      const next = queue?.items.find((i) => i.sheetId !== sheet.sheetId);
      nav(next ? `/review/sheets/${next.sheetId}` : "/review");
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setTaken(true);
      else setFailure(e instanceof ApiError ? e : new ApiError(0, "NETWORK", "", ""));
    } finally {
      setBusy(false);
    }
  }, [allConfirmed, busy, answers, sheet.sheetId, qc, nav, toast]);

  const doVoid = useCallback(
    async (reason: string) => {
      setBusy(true);
      try {
        await scanning.resolve(sheet.sheetId, { void: true, reason });
        toast("success", "Sheet voided. It will not be scored.");
        setVoidOpen(false);
        await qc.invalidateQueries({ queryKey: ["review", "queue"] });
        nav("/review");
      } catch (e) {
        setVoidOpen(false);
        if (e instanceof ApiError && e.status === 409) setTaken(true);
        else setFailure(e instanceof ApiError ? e : new ApiError(0, "NETWORK", "", ""));
      } finally {
        setBusy(false);
      }
    },
    [sheet.sheetId, qc, nav, toast],
  );

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (e.ctrlKey && e.key === "Enter") {
      e.preventDefault();
      void resolve();
      return;
    }
    const row = target.closest<HTMLElement>("[data-q]");
    if (!row || e.altKey || e.metaKey || e.ctrlKey) return;
    const q = Number(row.dataset["q"]);
    const key = e.key;
    if (key === "ArrowUp" || key === "ArrowDown") {
      e.preventDefault();
      const n = Math.min(150, Math.max(1, q + (key === "ArrowDown" ? 1 : -1)));
      focusRow(n);
    } else if (/^[a-dA-D]$/.test(key)) {
      e.preventDefault();
      pick(q, key.toUpperCase() as Val);
    } else if (key === " " || key === "0") {
      e.preventDefault();
      pick(q, "-");
    } else if (key === "n" || key === "N") {
      e.preventDefault();
      const nxt = flaggedList.find((f) => f > q && !confirmed.has(f)) ?? nextFlagged;
      if (nxt) focusRow(nxt);
    }
  };

  useEffect(() => {
    setAnswers(init.answers);
    setConfirmed(new Set());
    setTaken(false);
    setFailure(null);
  }, [init]);

  return (
    <div className="rv-layout">
      <aside className="rv-side" aria-label="Sheet facts and actions">
        <div className="panel">
          <h2 className="panel-title">This sheet</h2>
          <KeyValue
            items={[
              { label: "Sheet", value: sheet.sheetId.slice(0, 13), mono: true },
              { label: "Candidate", value: sheet.candidateId ?? "Not printed on sheet", mono: true },
              { label: "Shift", value: sheet.shiftId, mono: true },
            ]}
          />
          <p className="rv-why">
            <span className="rv-why-label">Why it is here</span>
            <Badge look={sheet.reason === "conflict" ? { tone: "danger", icon: "cross", label: "Conflicting readings" } : { tone: "warning", icon: "alert", label: "Unreadable marks" }} />
          </p>
          <ProgressBar
            value={confirmedCount}
            max={Math.max(1, flaggedList.length)}
            label="Flagged questions confirmed"
            tone={allConfirmed ? "success" : "primary"}
            hideText
          />
          <p className="rv-progress-line" role="status">
            <strong className="mono">
              {fmtInt(confirmedCount)} of {fmtInt(flaggedList.length)}
            </strong>{" "}
            flagged questions confirmed
          </p>
          <Button variant="secondary" onClick={() => nextFlagged && focusRow(nextFlagged)} aria-disabled={!nextFlagged || undefined} disabled={!nextFlagged}>
            Next flagged{nextFlagged ? ` (question ${nextFlagged})` : ""}
          </Button>
          <Button onClick={() => void resolve()} loading={busy} disabled={!allConfirmed || busy} aria-describedby="rv-resolve-hint">
            Resolve sheet
          </Button>
          <p id="rv-resolve-hint" className="ck-hint">
            {allConfirmed ? "Every flagged question is confirmed. Ctrl and Enter also resolve." : "Resolve is available once every flagged question is confirmed."}
          </p>
          <Button variant="danger" className="rv-void" onClick={() => setVoidOpen(true)} disabled={busy}>
            Void sheet
          </Button>
        </div>
        {taken ? (
          <Banner tone="warning" title="This sheet was resolved by another reviewer." role="alert">
            <Link to="/review">Back to the review queue</Link>
          </Banner>
        ) : null}
        {failure ? <ErrorState error={failure} title="The sheet was not saved. Your answers are still here." onRetry={() => void resolve()} /> : null}
      </aside>

      <div className="rv-grid-wrap">
        <details className="rv-legend" open>
          <summary>Keyboard</summary>
          <p>
            <kbd>Up</kbd> <kbd>Down</kbd> move between questions. <kbd>A</kbd> <kbd>B</kbd> <kbd>C</kbd> <kbd>D</kbd> set the answer. <kbd>Space</kbd> or <kbd>0</kbd> sets blank (the last bubble).{" "}
            <kbd>N</kbd> jumps to the next flagged question. <kbd>Ctrl</kbd> + <kbd>Enter</kbd> resolves.
          </p>
        </details>
        <div ref={grid} className="rv-blocks" onKeyDown={onKeyDown}>
          {BLOCKS.map((b) => (
            <section key={b} className="rv-block" aria-label={`Questions ${b * 30 + 1} to ${b * 30 + 30}`}>
              <h3 className="rv-block-head">
                Questions <span className="mono">{b * 30 + 1} to {b * 30 + 30}</span>
              </h3>
              <div className={`rv-rows${b === BLOCKS.length - 1 ? " rv-rows-split" : ""}`}>
                {[0, 1].map((half) => (
                  <Fragment key={half}>
                    <div className={`rv-letters${half === 1 ? " rv-letters-2" : ""}`} aria-hidden="true">
                      <span />
                      <span className="rv-bubbles">
                        <span>A</span>
                        <span>B</span>
                        <span>C</span>
                        <span>D</span>
                        <span>0</span>
                      </span>
                    </div>
                    {Array.from({ length: 15 }, (_, i) => b * 30 + half * 15 + i + 1).map((q) => (
                      <Row key={q} q={q} value={answers[q - 1] ?? ""} flagged={init.flagged.has(q)} confirmed={confirmed.has(q)} onPick={pick} />
                    ))}
                  </Fragment>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>

      <ConfirmDialog
        open={voidOpen}
        title="Void this sheet"
        tone="danger"
        confirmLabel="Void sheet"
        reasonLabel="Reason (kept in the audit trail)"
        busy={busy}
        onConfirm={(reason) => void doVoid(reason)}
        onClose={() => setVoidOpen(false)}
      >
        <p>A voided sheet is not scored. Use this when the sheet cannot be keyed, for example when it carries no candidate id or the candidate already has another sheet.</p>
      </ConfirmDialog>
    </div>
  );
}

function SheetSkeleton() {
  return (
    <div style={{ "--skel-min": "900px" } as CSSProperties}>
    <SkeletonRegion label="Loading the sheet">
      <div className="rv-layout">
        <div className="panel">
          <Skeleton w="40%" h={20} />
          <Skeleton h={16} />
          <Skeleton h={16} />
          <Skeleton h={44} />
        </div>
        <div className="rv-blocks">
          {BLOCKS.map((b) => (
            <div key={b} className="rv-block">
              {Array.from({ length: 12 }, (_, i) => (
                <Skeleton key={i} h={28} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function SheetReviewPage() {
  const { sheetId = "" } = useParams();
  const q = useQuery({
    queryKey: ["review", "sheet", sheetId],
    queryFn: ({ signal }) => scanning.sheet(sheetId, signal),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return (
    <ToastProvider>
      <div className="rv-page rv-fade">
        <div className="ck-head">
          <PageHeading
            title="Review a sheet"
            lead="The machine reading is filled in. Confirm every flagged question against the paper, then resolve."
          />
          <div className="ck-head-actions">
            <Link to="/review" className={buttonClass("secondary", true)}>
              Back to the queue
            </Link>
          </div>
        </div>
        {q.isPending ? (
          <SheetSkeleton />
        ) : q.isError ? (
          q.error instanceof ApiError && q.error.status === 404 ? (
            <EmptyState icon="alert" title="This sheet is not in the review queue.">
              It may already have been resolved. <Link to="/review">Back to the queue</Link>
            </EmptyState>
          ) : (
            <ErrorState error={q.error} onRetry={() => void q.refetch()} />
          )
        ) : q.data.status === "resolved" ? (
          <Banner tone="warning" title="This sheet was resolved by another reviewer.">
            <Link to="/review">Back to the review queue</Link>
          </Banner>
        ) : (
          <SheetEditor key={q.data.sheetId} sheet={q.data} />
        )}
      </div>
    </ToastProvider>
  );
}

