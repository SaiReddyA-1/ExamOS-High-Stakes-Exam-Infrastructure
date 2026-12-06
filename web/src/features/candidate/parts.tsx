import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import { Button, Icon } from "../../design";
import "./candidate.css";

/* ---------- section navigation (the shell has no candidate sub-nav, so each page carries it) ---------- */

const SECTIONS: Array<[string, string, boolean]> = [
  ["/me", "Status", true],
  ["/me/application", "Application", false],
  ["/me/fee", "Fee", false],
  ["/me/photo", "Photo", false],
  ["/me/admit-card", "Admit card", false],
  ["/me/objections", "Objections", false],
  ["/me/results", "Results", false],
  ["/me/notifications", "Messages", false],
];

export function CandidateNav() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // on a phone the strip scrolls sideways: bring the current tab into view
    ref.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, []);
  return (
    <nav className="cnav" aria-label="Your record" ref={ref}>
      <ul>
        {SECTIONS.map(([to, label, end]) => (
          <li key={to}>
            <NavLink to={to} end={end} data-label={label}>
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The strip spans the 1040 px container. Dashboards use the full width; forms (`narrow`) keep a 720 px column. */
export function CandidatePage({ children, narrow }: { children: ReactNode; narrow?: boolean }) {
  return (
    <div className="page">
      <CandidateNav />
      <div className={narrow ? "cbody cbody-narrow" : "cbody"}>{children}</div>
    </div>
  );
}

/* ---------- form pieces the design system does not have ---------- */

function useFieldIds(hint?: string, error?: string) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errId = `${id}-err`;
  const describedBy = [hint ? hintId : null, error ? errId : null].filter(Boolean).join(" ") || undefined;
  return { id, hintId, errId, describedBy };
}

function FieldShell({
  id,
  label,
  required,
  hint,
  hintId,
  error,
  errId,
  children,
}: {
  id: string;
  label: string;
  required?: boolean | undefined;
  hint?: string | undefined;
  hintId: string;
  error?: string | undefined;
  errId: string;
  children: ReactNode;
}) {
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
      {children}
      {error ? (
        <p id={errId} className="field-error">
          <Icon name="alert" size={16} />
          <span>{error}</span>
        </p>
      ) : null}
    </div>
  );
}

interface BaseProps {
  label: string;
  hint?: string;
  error?: string | undefined;
}

export function SelectField({
  label,
  hint,
  error,
  required,
  children,
  ...rest
}: BaseProps & Omit<ComponentProps<"select">, "id" | "className">) {
  const { id, hintId, errId, describedBy } = useFieldIds(hint, error);
  return (
    <FieldShell id={id} label={label} required={required} hint={hint} hintId={hintId} error={error} errId={errId}>
      <div className="select-wrap">
        <select {...rest} id={id} required={required} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={`input select${error ? " input-error" : ""}`}>
          {children}
        </select>
        <span className="select-chevron" aria-hidden="true">
          <Icon name="chevronDown" size={16} />
        </span>
      </div>
    </FieldShell>
  );
}

export function TextAreaField({ label, hint, error, required, ...rest }: BaseProps & Omit<ComponentProps<"textarea">, "id" | "className">) {
  const { id, hintId, errId, describedBy } = useFieldIds(hint, error);
  return (
    <FieldShell id={id} label={label} required={required} hint={hint} hintId={hintId} error={error} errId={errId}>
      <textarea {...rest} id={id} required={required} aria-invalid={error ? true : undefined} aria-describedby={describedBy} className={`input textarea${error ? " input-error" : ""}`} />
    </FieldShell>
  );
}

export function CheckField({ label, hint, ...rest }: { label: string; hint?: string } & Omit<ComponentProps<"input">, "id" | "className" | "type">) {
  const { id, hintId } = useFieldIds(hint);
  return (
    <div className="check">
      <input {...rest} id={id} type="checkbox" aria-describedby={hint ? hintId : undefined} />
      <label htmlFor={id}>
        <span className="check-label">{label}</span>
        {hint ? (
          <span id={hintId} className="check-hint">
            {hint}
          </span>
        ) : null}
      </label>
    </div>
  );
}

/* ---------- confirm dialog on the native <dialog> (focus trap, Escape and focus return come with it) ---------- */

export function ConfirmDialog({
  open,
  title,
  confirmLabel,
  cancelLabel = "Cancel",
  danger,
  busy,
  onConfirm,
  onCancel,
  children,
}: {
  open: boolean;
  title: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="dialog" aria-labelledby={titleId} onCancel={(e) => { e.preventDefault(); onCancel(); }} onClose={() => open && onCancel()}>
      <div className="dialog-body">
        <h2 id={titleId} className="dialog-title">
          {title}
        </h2>
        <div className="dialog-text">{children}</div>
        <div className="form-actions">
          <Button variant={danger ? "danger" : "primary"} loading={!!busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
          <Button variant="secondary" onClick={onCancel}>
            {cancelLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
