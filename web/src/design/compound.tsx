import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";
import type { StatusLook } from "./status";
import { StatusBadge } from "./ui";
import { browserNowMs } from "../lib/clock";

/* ---------- Page heading: one h1, focus moves here on route change ---------- */

let firstPage = true;

export function PageHeading({
  title,
  eyebrow,
  lead,
  documentTitle,
  children,
}: {
  title: string;
  eyebrow?: string;
  lead?: ReactNode;
  documentTitle?: string;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    document.title = `${documentTitle ?? title}: ExamOS`;
  }, [title, documentTitle]);
  useEffect(() => {
    if (firstPage) {
      firstPage = false;
      return;
    }
    ref.current?.focus({ preventScroll: false });
  }, []);
  return (
    <header className="page-head">
      {eyebrow ? <p className="overline">{eyebrow}</p> : null}
      <h1 ref={ref} tabIndex={-1} className="page-title">
        {title}
      </h1>
      {lead ? <p className="page-lead">{lead}</p> : null}
      {children}
    </header>
  );
}

/* ---------- Countdown ---------- */

function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60, total: s };
}
const two = (n: number) => String(n).padStart(2, "0");

/**
 * Counts to `targetIso` using the server's clock: `serverNowIso` (from the response) fixes the offset from this
 * device's clock, so a moved test clock or a wrong laptop clock cannot show the wrong time.
 * Digits tick every second; the live region speaks only at 10 minutes, 1 minute and zero.
 */
export function Countdown({
  targetIso,
  serverNowIso,
  onZero,
  label = "Time left",
}: {
  targetIso: string;
  serverNowIso: string;
  onZero?: () => void;
  label?: string;
}) {
  const offset = useRef(Date.parse(serverNowIso) - browserNowMs());
  const target = Date.parse(targetIso);
  const remaining = () => target - (browserNowMs() + offset.current);
  const [left, setLeft] = useState(remaining);
  const [spoken, setSpoken] = useState("");
  const fired = useRef(false);
  const said = useRef(new Set<string>());

  useEffect(() => {
    offset.current = Date.parse(serverNowIso) - browserNowMs();
    fired.current = false;
    said.current = new Set();
    setLeft(target - (browserNowMs() + offset.current));
  }, [serverNowIso, target]);

  useEffect(() => {
    const id = window.setInterval(() => {
      const r = target - (browserNowMs() + offset.current);
      setLeft(r);
      const sec = Math.floor(r / 1000);
      const say = (k: string, text: string) => {
        if (!said.current.has(k)) {
          said.current.add(k);
          setSpoken(text);
        }
      };
      if (sec <= 600 && sec > 60) say("10", "Ten minutes left.");
      if (sec <= 60 && sec > 0) say("1", "One minute left.");
      if (sec <= 0 && !fired.current) {
        fired.current = true;
        say("0", "The time has arrived. Checking now.");
        onZero?.();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [target, onZero]);

  const p = parts(left);
  const cells: Array<[string, string]> = [
    [two(p.d), "days"],
    [two(p.h), "hours"],
    [two(p.m), "minutes"],
    [two(p.s), "seconds"],
  ];
  return (
    <div className="countdown">
      <p className="overline">{label}</p>
      <div className="countdown-cells" aria-hidden="true">
        {cells.map(([v, l], i) => (
          <Fragment key={l}>
            <span className="countdown-digit mono" style={{ gridColumn: 2 * i + 1, gridRow: 1 }}>
              {v}
            </span>
            <span className="countdown-unit" style={{ gridColumn: 2 * i + 1, gridRow: 2 }}>
              {l}
            </span>
            {i < 3 ? (
              <span className="countdown-sep mono" style={{ gridColumn: 2 * i + 2, gridRow: 1 }}>
                :
              </span>
            ) : null}
          </Fragment>
        ))}
      </div>
      <p className="sr-only">
        {p.d} days, {p.h} hours and {p.m} minutes left, to the minute.
      </p>
      <p className="sr-only" role="status">
        {spoken}
      </p>
    </div>
  );
}

/* ---------- Stepper ---------- */

export type StepState = "done" | "current" | "waiting" | "blocked";
export interface Step {
  key: string;
  title: string;
  state: StepState;
  badge: StatusLook;
  badgeLabel?: string;
  fact: ReactNode;
}

export function Stepper({ steps, label }: { steps: Step[]; label: string }) {
  return (
    <ol className="stepper" aria-label={label}>
      {steps.map((s, i) => (
        <li key={s.key} className={`step step-${s.state}`} aria-current={s.state === "current" ? "step" : undefined}>
          <span className="step-marker" aria-hidden="true">
            {s.state === "done" ? <Icon name="check" size={16} /> : s.state === "blocked" ? <Icon name="cross" size={16} /> : <span>{i + 1}</span>}
          </span>
          <div className="step-body">
            <div className="step-head">
              <h3 className="step-title">{s.title}</h3>
              <StatusBadge look={s.badge} {...(s.badgeLabel ? { label: s.badgeLabel } : {})} />
            </div>
            <p className="step-fact">{s.fact}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

/* ---------- Table wrapper: scrolls inside a focusable region ---------- */

/**
 * Wide tables scroll inside a focusable region with edge shadows and a hint line.
 * Pass `stack` and give the table class "table-stack" plus data-label on each td: below 640 px every row becomes a
 * labelled block instead of scrolling sideways.
 */
export function TableWrap({ label, children, stack }: { label: string; children: ReactNode; stack?: boolean }) {
  return (
    <div className={`table-wrap${stack ? " table-wrap-stack" : ""}`} role="region" aria-label={label} tabIndex={0}>
      {children}
      {stack ? null : (
        <p className="scroll-hint" aria-hidden="true">
          Scroll sideways to see all columns
        </p>
      )}
    </div>
  );
}
