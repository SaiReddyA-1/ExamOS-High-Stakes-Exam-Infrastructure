import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useSearchParams } from "react-router-dom";
import { Button, Icon, Skeleton, SkeletonRegion, TableWrap, type StatusLook, type Tone } from "../../design";
import { browserNowMs } from "../../lib/clock";
import { fmtInt } from "../../lib/format";
import "./kit.css";

/* ---------- status vocabulary for the console ---------- */

export const LOOK: Record<string, StatusLook> = {
  queued: { tone: "neutral", icon: "clock", label: "Queued" },
  pending: { tone: "neutral", icon: "clock", label: "Pending" },
  running: { tone: "info", icon: "progress", label: "Running" },
  completed: { tone: "success", icon: "check", label: "Completed" },
  done: { tone: "success", icon: "check", label: "Done" },
  failed: { tone: "danger", icon: "cross", label: "Failed" },
  draft: { tone: "warning", icon: "clock", label: "Draft" },
  approved: { tone: "success", icon: "check", label: "Approved" },
  open: { tone: "warning", icon: "alert", label: "Open" },
  closed: { tone: "success", icon: "check", label: "Closed" },
  holds: { tone: "success", icon: "check", label: "Holds" },
  violated: { tone: "danger", icon: "cross", label: "Violated" },
  unchecked: { tone: "neutral", icon: "info", label: "Not checked" },
  info: { tone: "info", icon: "info", label: "Info" },
  warning: { tone: "warning", icon: "alert", label: "Warning" },
  critical: { tone: "danger", icon: "cross", label: "Critical" },
  unreachable: { tone: "danger", icon: "cross", label: "Not reachable" },
  full: { tone: "warning", icon: "alert", label: "Full" },
  match: { tone: "success", icon: "check", label: "Identical" },
  mismatch: { tone: "danger", icon: "cross", label: "Different" },
};

export function Badge({ look, label }: { look: StatusLook; label?: string }) {
  return (
    <span className={`badge badge-${look.tone}`}>
      <Icon name={look.icon} size={14} />
      <span>{label ?? look.label}</span>
    </span>
  );
}

export function StatusTag({ status }: { status: string }) {
  const look = LOOK[status] ?? { tone: "neutral" as Tone, icon: "info" as const, label: status };
  return <Badge look={look} />;
}

/* ---------- time and numbers ---------- */

const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
export const fmtClock = (ms: number): string => clock.format(ms);

export function fmtAgo(iso: string | null | undefined, now = browserNowMs()): string {
  if (!iso) return "never";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}

/** Server strings arrive in lower case ("centre cancelled"); show them capitalised, no added punctuation. */
export const cap = (s: string): string => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export const pct = (value: number, max: number): number => (max <= 0 ? 0 : Math.min(100, Math.round((value / max) * 100)));

/** Middle-truncated hash with a copy button (the full value is the copied text and the accessible name). */
export function ShortHash({ value, label }: { value: string | null; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!value) return <span className="ck-muted">None yet</span>;
  const short = value.length > 20 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;
  return (
    <span className="ck-hash">
      <code className="mono" title={value}>
        {short}
      </code>
      <button
        type="button"
        className="monoid-copy"
        aria-label={label}
        onClick={() => {
          void navigator.clipboard?.writeText(value).then(() => {
            setCopied(true);
            window.clearTimeout(timer.current);
            timer.current = window.setTimeout(() => setCopied(false), 2000);
          });
        }}
      >
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}

/* ---------- progress bar ---------- */

export function ProgressBar({
  value,
  max,
  label,
  tone = "primary",
  unit,
  hideText,
}: {
  value: number;
  max: number;
  /** Accessible name (what is being measured). */
  label: string;
  tone?: "primary" | "success" | "warning" | "danger";
  unit?: string;
  hideText?: boolean;
}) {
  const p = pct(value, max);
  const text = `${fmtInt(value)} of ${fmtInt(max)}${unit ? ` ${unit}` : ""} (${p}%)`;
  return (
    <div className="ck-progress">
      <div
        className="ck-track"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(value, max)}
        aria-valuetext={text}
      >
        <div className={`ck-fill ck-fill-${tone}`} style={{ width: `${p}%` }} />
      </div>
      {hideText ? null : <p className="ck-progress-text mono">{text}</p>}
    </div>
  );
}

/* ---------- stat ---------- */

export function Stat({ label, value, hint, tone, plain }: { label: string; value: ReactNode; hint?: ReactNode; tone?: Tone; plain?: boolean }) {
  return (
    <div className={`ck-stat${tone ? ` ck-stat-${tone}` : ""}`}>
      <dt>{label}</dt>
      <dd>
        <span className={plain ? "ck-stat-value ck-stat-word" : "ck-stat-value mono"}>{value}</span>
        {hint ? <span className="ck-stat-hint">{hint}</span> : null}
      </dd>
    </div>
  );
}

/* ---------- live stamp ---------- */

export function LiveStamp({ updatedAt, everySec, fetching, onRefresh }: { updatedAt: number; everySec?: number; fetching?: boolean; onRefresh?: () => void }) {
  return (
    <div className="ck-live">
      <span className={`ck-live-dot${updatedAt ? "" : " ck-live-idle"}${fetching ? " ck-live-on" : ""}`} aria-hidden="true" />
      <span className="ck-live-text">
        {updatedAt ? `Updated ${fmtClock(updatedAt)} IST` : "Waiting for data"}
        {everySec ? `, refreshes every ${everySec} s` : ""}
      </span>
      {onRefresh ? (
        <button type="button" className="ck-link-btn" onClick={onRefresh}>
          Refresh now
        </button>
      ) : null}
    </div>
  );
}

/* ---------- tabs (selected tab lives in the URL) ---------- */

export interface TabDef {
  id: string;
  label: string;
  count?: number | undefined;
}

export function Tabs({ tabs, active, label }: { tabs: TabDef[]; active: string; label: string }) {
  const [, setParams] = useSearchParams();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const go = (id: string) => {
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        n.set("tab", id);
        return n;
      },
      { replace: false },
    );
    refs.current[id]?.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex((t) => t.id === active);
    let n = -1;
    if (e.key === "ArrowRight") n = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") n = (i - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = tabs.length - 1;
    if (n >= 0) {
      e.preventDefault();
      go(tabs[n]!.id);
    }
  };
  return (
    <div className="ck-tabs" role="tablist" aria-label={label} onKeyDown={onKey}>
      {tabs.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[t.id] = el;
          }}
          type="button"
          role="tab"
          id={`tab-${t.id}`}
          aria-selected={t.id === active}
          aria-controls={`panel-${t.id}`}
          tabIndex={t.id === active ? 0 : -1}
          className="ck-tab"
          onClick={() => go(t.id)}
        >
          {t.label}
          {t.count !== undefined ? <span className="ck-tab-count mono">{fmtInt(t.count)}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function useTab(ids: string[]): string {
  const [params] = useSearchParams();
  const t = params.get("tab");
  return t && ids.includes(t) ? t : ids[0]!;
}

/* ---------- confirm dialog (native dialog: focus trap and Escape come for free) ---------- */

export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  tone = "primary",
  typed,
  typedLabel,
  reasonLabel,
  minReason = 10,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  tone?: "primary" | "danger";
  /** A word the person must type to enable the button (a revision number, a queue name). */
  typed?: string;
  typedLabel?: string;
  /** Ask for a written reason, at least `minReason` characters. */
  reasonLabel?: string;
  minReason?: number;
  busy?: boolean;
  error?: ReactNode;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const [word, setWord] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setWord("");
      setReason("");
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open]);
  const typedOk = typed === undefined || word.trim() === typed;
  const reasonOk = reasonLabel === undefined || reason.trim().length >= minReason;
  return (
    <dialog ref={ref} className="ck-dialog" aria-labelledby={`${id}-t`} onClose={onClose} onCancel={() => onClose()}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (typedOk && reasonOk && !busy) onConfirm(reason.trim());
        }}
      >
        <h2 id={`${id}-t`} className="ck-dialog-title">
          {title}
        </h2>
        <div className="ck-dialog-body">{children}</div>
        {reasonLabel ? (
          <div className="field">
            <label className="field-label" htmlFor={`${id}-r`}>
              {reasonLabel}
            </label>
            <textarea id={`${id}-r`} className="input ck-textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
            <p className="field-hint mono">
              {reason.trim().length} of at least {minReason} characters
            </p>
          </div>
        ) : null}
        {typed !== undefined ? (
          <div className="field">
            <label className="field-label" htmlFor={`${id}-w`}>
              {typedLabel ?? `Type ${typed} to confirm`}
            </label>
            <input id={`${id}-w`} className="input input-mono" value={word} autoComplete="off" onChange={(e) => setWord(e.target.value)} />
          </div>
        ) : null}
        {error ? <div className="ck-dialog-error">{error}</div> : null}
        <div className="ck-dialog-actions">
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant={tone === "danger" ? "danger" : "primary"} loading={!!busy} aria-disabled={!typedOk || !reasonOk || undefined}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  );
}

/* ---------- toasts ---------- */

interface ToastItem {
  id: number;
  tone: "success" | "danger" | "info";
  text: string;
  leaving?: boolean;
}
const ToastCtx = createContext<(tone: ToastItem["tone"], text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => {
    setItems((l) => l.map((t) => (t.id === id ? { ...t, leaving: true } : t)));
    window.setTimeout(() => setItems((l) => l.filter((t) => t.id !== id)), 150);
  }, []);
  const push = useCallback(
    (tone: ToastItem["tone"], text: string) => {
      const id = ++seq.current;
      setItems((l) => [...l.slice(-3), { id, tone, text }]);
      if (tone !== "danger") window.setTimeout(() => dismiss(id), 6000);
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);
  return (
    <ToastCtx.Provider value={value}>
      {children}
      <div className="ck-toasts on-inverse">
        {items.map((t) => (
          <div key={t.id} className={`ck-toast ck-toast-${t.tone}`} data-leaving={t.leaving ? "true" : undefined} role={t.tone === "danger" ? "alert" : "status"}>
            <Icon name={t.tone === "danger" ? "alert" : t.tone === "success" ? "check" : "info"} size={18} />
            <span>{t.text}</span>
            <button type="button" className="ck-toast-x" aria-label="Dismiss message" onClick={() => dismiss(t.id)}>
              <Icon name="cross" size={16} />
            </button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/* ---------- skeleton shaped like a table ---------- */

export function TableSkeleton({ rows = 8, cols, label }: { rows?: number; cols: number[]; label: string }) {
  return (
    <SkeletonRegion label={label}>
      <div className="ck-skel-table">
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="ck-skel-row">
            {cols.map((w, c) => (
              <Skeleton key={c} w={`${w}%`} h={r === 0 ? 14 : 16} />
            ))}
          </div>
        ))}
      </div>
    </SkeletonRegion>
  );
}

export function DataTable({ label, caption, hideCaption, fixed, stack, children }: { label: string; caption: string; hideCaption?: boolean; fixed?: boolean; stack?: boolean; children: ReactNode }) {
  return (
    <TableWrap label={label} {...(stack ? { stack: true } : {})}>
      <table className={`table ck-table${fixed ? " ck-table-fixed" : ""}${stack ? " table-stack" : ""}`}>
        <caption className={hideCaption ? "sr-only" : undefined}>{caption}</caption>
        {children}
      </table>
    </TableWrap>
  );
}

export { fmtInt };
