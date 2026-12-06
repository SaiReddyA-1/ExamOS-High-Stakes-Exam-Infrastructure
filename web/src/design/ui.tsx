import { dateFromMs } from "../lib/clock";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ComponentProps,
  type ReactNode,
} from "react";
import { Icon, type IconName } from "./icons";
import type { StatusLook, Tone } from "./status";
import { ApiError } from "../lib/api";
import "./components.css";

/* ---------- Button ---------- */

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  dense?: boolean;
  loading?: boolean;
};

export function buttonClass(variant: ButtonProps["variant"] = "primary", dense = false): string {
  return `btn btn-${variant}${dense ? " btn-dense" : ""}`;
}

export function Button({ variant = "primary", dense, loading, className, children, onClick, ...rest }: ButtonProps) {
  return (
    <button
      {...rest}
      className={`${buttonClass(variant, dense)}${className ? ` ${className}` : ""}`}
      aria-busy={loading || undefined}
      onClick={(e) => {
        if (loading) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
    >
      {loading ? <span className="btn-spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

/* ---------- Field ---------- */

interface FieldProps extends Omit<ComponentProps<"input">, "id"> {
  label: string;
  hint?: string;
  error?: string | undefined;
  action?: ReactNode;
  mono?: boolean;
}

export function Field({ label, hint, error, required, action, mono, className, ...rest }: FieldProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [hint ? hintId : null, error ? errId : null].filter(Boolean).join(" ") || undefined;
  return (
    <div className="field">
      <label htmlFor={id} className="field-label">
        {label}
        {required ? <span className="field-req"> (required)</span> : null}
      </label>
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
      <div className="field-row">
        <input
          {...rest}
          id={id}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={`input${mono ? " input-mono" : ""}${error ? " input-error" : ""}${className ? ` ${className}` : ""}`}
        />
        {action}
      </div>
      {error ? (
        <p id={errId} className="field-error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

/* ---------- Day, month, year ---------- */

export interface DobValue {
  d: string;
  m: string;
  y: string;
}
export const EMPTY_DOB: DobValue = { d: "", m: "", y: "" };

/** Returns an ISO date (yyyy-mm-dd) or null when the parts are not a real calendar date. */
export function dobToIso(v: DobValue): string | null {
  if (!/^\d{1,2}$/.test(v.d) || !/^\d{1,2}$/.test(v.m) || !/^\d{4}$/.test(v.y)) return null;
  const d = Number(v.d);
  const m = Number(v.m);
  const y = Number(v.y);
  const dt = dateFromMs(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function DateFields({
  legend,
  value,
  onChange,
  error,
  firstRef,
}: {
  legend: string;
  value: DobValue;
  onChange: (v: DobValue) => void;
  error?: string | undefined;
  firstRef?: React.Ref<HTMLInputElement>;
}) {
  const id = useId();
  const errId = `${id}-err`;
  const part = (key: keyof DobValue, label: string, width: string, max: number, ac: string, ref?: React.Ref<HTMLInputElement>) => (
    <div className="date-part" style={{ width }}>
      <label htmlFor={`${id}-${key}`} className="field-label">
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        ref={ref}
        className={`input input-mono${error ? " input-error" : ""}`}
        inputMode="numeric"
        autoComplete={ac}
        maxLength={max}
        value={value[key]}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errId : undefined}
        onChange={(e) => onChange({ ...value, [key]: e.target.value.replace(/\D/g, "") })}
      />
    </div>
  );
  return (
    <fieldset className="fieldset">
      <legend className="field-label">
        {legend}
        <span className="field-req"> (required)</span>
      </legend>
      <div className="date-row">
        {part("d", "Day", "72px", 2, "bday-day", firstRef)}
        {part("m", "Month", "72px", 2, "bday-month")}
        {part("y", "Year", "96px", 4, "bday-year")}
      </div>
      {error ? (
        <p id={errId} className="field-error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </p>
      ) : null}
    </fieldset>
  );
}

/* ---------- Badge, banner, panel ---------- */

export function StatusBadge({ look, label }: { look: StatusLook; label?: string }) {
  return (
    <span className={`badge badge-${look.tone}`}>
      <Icon name={look.icon} size={14} />
      <span>{label ?? look.label}</span>
    </span>
  );
}

const TONE_ICON: Record<Tone, IconName> = {
  success: "check",
  warning: "alert",
  danger: "cross",
  info: "info",
  neutral: "info",
};

export function Banner({
  tone,
  title,
  children,
  role,
}: {
  tone: Tone;
  title?: string;
  children?: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div className={`banner banner-${tone}`} role={role}>
      <Icon name={TONE_ICON[tone]} size={20} />
      <div>
        {title ? <p className="banner-title">{title}</p> : null}
        {children ? <div className="banner-body">{children}</div> : null}
      </div>
    </div>
  );
}

export function Panel({
  title,
  eyebrow,
  headingLevel = 2,
  children,
  className,
}: {
  title?: string;
  eyebrow?: string;
  headingLevel?: 2 | 3;
  children: ReactNode;
  className?: string;
}) {
  const H = headingLevel === 2 ? "h2" : "h3";
  return (
    <section className={`panel${className ? ` ${className}` : ""}`}>
      {eyebrow ? <p className="overline">{eyebrow}</p> : null}
      {title ? <H className="panel-title">{title}</H> : null}
      {children}
    </section>
  );
}

/* ---------- Skeleton ---------- */

export function Skeleton({ w = "100%", h = 16 }: { w?: string | number; h?: number }) {
  return <span className="skel" style={{ width: w, height: h }} aria-hidden="true" />;
}

export function SkeletonRegion({ label = "Loading", children }: { label?: string; children: ReactNode }) {
  return (
    <div className="skel-region" aria-busy="true">
      <span className="sr-only" role="status">
        {label}
      </span>
      {children}
    </div>
  );
}

/* ---------- Key value ---------- */

export interface KvItem {
  label: string;
  value: ReactNode;
  mono?: boolean;
  large?: boolean;
}

/** Placeholder words never use the mono face; only figures and ids do. */
const WORD_VALUES = new Set(["Not recorded", "Not reported", "Not yet", "None", "Default", "Not printed on sheet"]);

export function KeyValue({ items, columns = 1 }: { items: KvItem[]; columns?: 1 | 2 }) {
  return (
    <dl className={`kv kv-${columns}`}>
      {items.map((it) => (
        <div key={it.label} className="kv-row">
          <dt>{it.label}</dt>
          <dd className={(it.large || it.mono) && !(typeof it.value === "string" && WORD_VALUES.has(it.value)) ? (it.large ? "mono kv-large" : "mono") : undefined}>{it.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ---------- Mono id with copy ---------- */

export function MonoId({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    });
  };
  return (
    <span className="monoid">
      <code className="mono monoid-value">{value}</code>
      <button type="button" className="monoid-copy" onClick={copy} aria-label={label}>
        <Icon name={copied ? "check" : "copy"} size={16} />
      </button>
      <span className="sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </span>
  );
}

/* ---------- Error and empty ---------- */

export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry?: () => void; title?: string }) {
  const e = error instanceof ApiError ? error : null;
  const heading = title ?? (e ? e.title : "This page could not load.");
  return (
    <div className="errorstate" role="alert">
      <Icon name="alert" size={24} />
      <div>
        <p className="errorstate-title">{heading}</p>
        <p className="errorstate-body">{e ? e.detail : "An unexpected problem stopped this page. Try again in a moment."}</p>
        {e ? (
          <p className="errorstate-meta">
            <span>
              {e.status > 0 ? `HTTP ${e.status}` : "No response"}
              {e.code ? ` · ${e.code}` : ""}
            </span>
            {e.traceId ? (
              <span className="errorstate-trace">
                Trace <MonoId value={e.traceId} label="Copy trace id" />
              </span>
            ) : null}
          </p>
        ) : null}
        {onRetry ? (
          <Button variant="secondary" dense onClick={onRetry}>
            Try again
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function EmptyState({ icon = "info", title, children }: { icon?: IconName; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <Icon name={icon} size={24} />
      <div>
        <p className="empty-title">{title}</p>
        {children ? <p className="empty-body">{children}</p> : null}
      </div>
    </div>
  );
}
