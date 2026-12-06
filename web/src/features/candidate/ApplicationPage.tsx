import type { CSSProperties } from "react";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useBlocker, useLocation, useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, newTraceId, request } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { fmtDateTime } from "../../lib/format";
import { browserNowMs, dateFromMs } from "../../lib/clock";
import {
  Banner,
  Button,
  DateFields,
  EMPTY_DOB,
  EmptyState,
  ErrorState,
  Field,
  KeyValue,
  MonoId,
  PageHeading,
  Panel,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  STATUS,
  buttonClass,
  dobToIso,
  type DobValue,
} from "../../design";
import { CandidatePage, CheckField, ConfirmDialog, SelectField } from "./parts";
import { DISTRICTS, POSTS, type MyApplication } from "./data";
import { sendJson } from "./http";
import { fmtDay } from "./data";

/* ---------- read-only view (/me/application) ---------- */

function ApplicationSkeleton() {
  return (
    <div style={{ "--skel-min": "400px" } as CSSProperties}>
    <SkeletonRegion label="Loading your application">
      <div className="panel">
        <Skeleton w="30%" h={20} />
        <div className="skel-kv2">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="skel-kv2-item">
              <Skeleton w="40%" h={14} />
              <Skeleton w={i % 2 ? "70%" : "55%"} h={18} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function ApplicationPage() {
  const loc = useLocation();
  const justApplied = (loc.state as { justApplied?: boolean } | null)?.justApplied === true;
  const q = useQuery({
    queryKey: ["me", "application"],
    queryFn: ({ signal }) => request<MyApplication>("registration", "/me/application", { signal }),
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status >= 400 && e.status < 500),
  });
  const notFound = q.error instanceof ApiError && q.error.status === 404;
  const a = q.data;

  return (
    <CandidatePage>
      <PageHeading
        eyebrow="Candidate record"
        title="Your application"
        documentTitle="Application"
        lead="What you submitted. Once an application is confirmed it is read-only here. To change your photo, use the Photo page."
      />

      {justApplied && a ? (
        <Banner tone="success" title="Application submitted." role="status">
          Keep your candidate id. You need it, with your date of birth, to check results later.
        </Banner>
      ) : null}

      {q.isPending ? <ApplicationSkeleton /> : null}
      {q.isError && !notFound ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {notFound ? (
        <EmptyState icon="info" title="You have not applied yet.">
          Your application appears here as soon as you submit it.{" "}
          <Link to="/apply" className={buttonClass("primary", true)}>
            Start application
          </Link>
        </EmptyState>
      ) : null}

      {a ? (
        <div className="fade-in stack">
          <Panel title="Application details">
            <div className="state-head">
              <span className="muted">Candidate id</span>
              <MonoId value={a.candidateId} label="Copy candidate id" />
            </div>
            <KeyValue
              columns={2}
              items={[
                { label: "Name", value: a.name },
                { label: "Date of birth", value: fmtDay(a.dob), mono: true },
                { label: "Phone", value: a.phone, mono: true },
                { label: "WhatsApp messages", value: a.whatsappOptIn ? "Yes, you opted in" : "No" },
                { label: "District choices", value: a.districtPrefs.map((d, i) => `${i + 1}. ${d}`).join(", ") },
                { label: "Post choices", value: a.postPrefs.length ? a.postPrefs.join(", ") : "None chosen" },
                {
                  label: "Seat needs",
                  value: [a.needs.groundFloor ? "Ground floor" : null, a.needs.scribe ? "Scribe" : null].filter(Boolean).join(" and ") || "None",
                },
                { label: "Fee category", value: a.feeCategory === "waived" ? "Fee waived" : "General" },
                { label: "Photo version", value: a.photoVersion === null ? "None" : String(a.photoVersion), mono: true },
                { label: "Submitted", value: fmtDateTime(a.appliedAt) },
                { label: "Confirmed", value: a.confirmedAt ? fmtDateTime(a.confirmedAt) : "Not confirmed yet" },
              ]}
            />
            <p>
              <StatusBadge look={a.status === "confirmed" ? STATUS.done! : STATUS.current!} label={a.status === "confirmed" ? "Confirmed" : "Submitted, awaiting confirmation"} />
            </p>
          </Panel>
        </div>
      ) : null}
    </CandidatePage>
  );
}

/* ---------- the form (/apply, public) ---------- */

interface FormState {
  name: string;
  dob: DobValue;
  phone: string;
  whatsappOptIn: boolean;
  d1: string;
  d2: string;
  d3: string;
  groundFloor: boolean;
  scribe: boolean;
  feeCategory: "general" | "waived";
  p1: string;
  p2: string;
  p3: string;
}
const INITIAL: FormState = {
  name: "",
  dob: EMPTY_DOB,
  phone: "",
  whatsappOptIn: false,
  d1: "",
  d2: "",
  d3: "",
  groundFloor: false,
  scribe: false,
  feeCategory: "general",
  p1: "",
  p2: "",
  p3: "",
};

type Errors = Partial<Record<"name" | "dob" | "phone" | "d1" | "d2" | "d3" | "p1" | "p2" | "p3", string>>;

function validate(f: FormState): Errors {
  const e: Errors = {};
  if (!f.name.trim()) e.name = "Enter your full name as it appears on your certificates.";
  const iso = dobToIso(f.dob);
  if (!iso) e.dob = "Enter a real date of birth, for example 07 / 03 / 2001.";
  else if (iso > dateFromMs(browserNowMs()).toISOString().slice(0, 10)) e.dob = "The date of birth cannot be in the future.";
  if (!/^\+?\d{10,13}$/.test(f.phone.replace(/[\s-]/g, ""))) e.phone = "Enter a phone number of 10 to 13 digits.";
  const ds = [f.d1, f.d2, f.d3];
  ds.forEach((d, i) => {
    const key = (["d1", "d2", "d3"] as const)[i]!;
    if (!d) e[key] = `Choose your ${["first", "second", "third"][i]} district.`;
    else if (ds.indexOf(d) !== i) e[key] = "Each district can be chosen once.";
  });
  const ps = [f.p1, f.p2, f.p3];
  if (!f.p1) e.p1 = "Choose at least one post.";
  ps.forEach((p, i) => {
    const key = (["p1", "p2", "p3"] as const)[i]!;
    if (p && ps.indexOf(p) !== i) e[key] = "Each post can be chosen once.";
  });
  return e;
}

const FIELD_ORDER: Array<keyof Errors> = ["name", "dob", "phone", "d1", "d2", "d3", "p1", "p2", "p3"];

export function ApplyPage() {
  const { signIn } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [f, setF] = useState<FormState>(INITIAL);
  const [errors, setErrors] = useState<Errors>({});
  const [showSummary, setShowSummary] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const dobRef = useRef<HTMLInputElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const keyRef = useRef<{ body: string; key: string } | null>(null);
  const dirty = useMemo(() => JSON.stringify(f) !== JSON.stringify(INITIAL), [f]);

  const blocker = useBlocker(() => dirty && !done.current);
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      if (!done.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [dirty]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((p) => ({ ...p, [k]: v }));

  const mutation = useMutation({
    mutationFn: async () => {
      const body = {
        name: f.name.trim(),
        dob: dobToIso(f.dob) as string,
        phone: f.phone.replace(/[\s-]/g, ""),
        whatsappOptIn: f.whatsappOptIn,
        districtPrefs: [f.d1, f.d2, f.d3],
        needs: { groundFloor: f.groundFloor, scribe: f.scribe },
        postPrefs: [f.p1, f.p2, f.p3].filter(Boolean),
        feeCategory: f.feeCategory,
      };
      // One key per distinct body: a double click or a retry replays the same application, an edited form gets a new key.
      const text = JSON.stringify(body);
      if (keyRef.current?.body !== text) keyRef.current = { body: text, key: newTraceId() };
      return sendJson<{ candidateId: string; token: string }>("registration", "/applications", {
        method: "POST",
        token: null,
        json: body,
        headers: { "Idempotency-Key": keyRef.current.key },
      });
    },
    onSuccess: (res) => {
      done.current = true;
      signIn(res.token, "candidate");
      void qc.invalidateQueries({ queryKey: ["me"] });
      navigate("/me/application", { replace: true, state: { justApplied: true } });
    },
  });

  const focusField = (key: keyof Errors) => {
    if (key === "dob") return dobRef.current?.focus();
    (formRef.current?.elements.namedItem(key) as HTMLElement | null)?.focus();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validate(f);
    setErrors(found);
    const first = FIELD_ORDER.find((k) => found[k]);
    if (first) {
      setShowSummary(true);
      window.setTimeout(() => summaryRef.current?.focus(), 0);
      return;
    }
    setShowSummary(false);
    mutation.mutate();
  };

  const serverErr = mutation.error instanceof ApiError ? mutation.error : null;
  const errorList = FIELD_ORDER.filter((k) => errors[k]);
  const opts = (chosen: string[], current: string, list: string[]) =>
    list.map((o) => (
      <option key={o} value={o} disabled={o !== current && chosen.includes(o)}>
        {o}
      </option>
    ));

  return (
    <div className="page page-narrow">
      <PageHeading
        eyebrow="Application"
        title="Apply for the examination"
        documentTitle="Apply"
        lead="One application per candidate. Submit it once: pressing the button twice, or retrying after a poor connection, never creates a second application."
      />

      <ConfirmDialog
        open={blocker.state === "blocked"}
        title="Leave without submitting?"
        confirmLabel="Leave and lose my answers"
        cancelLabel="Stay on this page"
        danger
        onConfirm={() => blocker.state === "blocked" && blocker.proceed()}
        onCancel={() => blocker.state === "blocked" && blocker.reset()}
      >
        <p>Your answers on this form have not been submitted. If you leave now they are lost.</p>
      </ConfirmDialog>

      <form ref={formRef} className="panel stack" onSubmit={submit} noValidate>
        {showSummary && errorList.length ? (
          <div ref={summaryRef} className="error-summary" role="alert" tabIndex={-1}>
            <h2>There {errorList.length === 1 ? "is 1 problem" : `are ${errorList.length} problems`} with this form</h2>
            <ul>
              {errorList.map((k) => (
                <li key={k}>
                  <a
                    href={`#${k}`}
                    onClick={(ev) => {
                      ev.preventDefault();
                      focusField(k);
                    }}
                  >
                    {errors[k]}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <fieldset className="form-section">
          <legend>Personal</legend>
          <div className="form-grid">
            <div className="span-2">
              <Field label="Full name" required name="name" autoComplete="name" value={f.name} error={errors.name} onChange={(e) => set("name", e.target.value)} />
            </div>
            <DateFields legend="Date of birth" value={f.dob} onChange={(v) => set("dob", v)} error={errors.dob} firstRef={dobRef} />
            <Field
              label="Mobile phone"
              required
              mono
              name="phone"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={f.phone}
              error={errors.phone}
              onChange={(e) => set("phone", e.target.value)}
            />
            <div className="span-2">
              <CheckField label="Send messages on WhatsApp too" hint="Messages go to the phone number above. Text messages are always sent; this adds a copy on WhatsApp." checked={f.whatsappOptIn} onChange={(e) => set("whatsappOptIn", e.target.checked)} />
            </div>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>Preferences</legend>
          <div className="form-grid form-grid-3">
            <SelectField label="First district" required name="d1" value={f.d1} error={errors.d1} onChange={(e) => set("d1", e.target.value)}>
              <option value="">Choose a district</option>
              {opts([f.d2, f.d3], f.d1, DISTRICTS)}
            </SelectField>
            <SelectField label="Second district" required name="d2" value={f.d2} error={errors.d2} onChange={(e) => set("d2", e.target.value)}>
              <option value="">Choose a district</option>
              {opts([f.d1, f.d3], f.d2, DISTRICTS)}
            </SelectField>
            <SelectField label="Third district" required name="d3" value={f.d3} error={errors.d3} onChange={(e) => set("d3", e.target.value)}>
              <option value="">Choose a district</option>
              {opts([f.d1, f.d2], f.d3, DISTRICTS)}
            </SelectField>
          </div>
          <div className="form-grid form-grid-3">
            <SelectField label="First post" hint="Your preferred post." required name="p1" value={f.p1} error={errors.p1} onChange={(e) => set("p1", e.target.value)}>
              <option value="">Choose a post</option>
              {opts([f.p2, f.p3], f.p1, POSTS)}
            </SelectField>
            <SelectField label="Second post" hint="Optional." name="p2" value={f.p2} error={errors.p2} onChange={(e) => set("p2", e.target.value)}>
              <option value="">None</option>
              {opts([f.p1, f.p3], f.p2, POSTS)}
            </SelectField>
            <SelectField label="Third post" hint="Optional." name="p3" value={f.p3} error={errors.p3} onChange={(e) => set("p3", e.target.value)}>
              <option value="">None</option>
              {opts([f.p1, f.p2], f.p3, POSTS)}
            </SelectField>
          </div>
        </fieldset>

        <fieldset className="form-section">
          <legend>Needs and fee</legend>
          <CheckField label="I need a ground floor seat" hint="A scribe seat also meets a ground floor need." checked={f.groundFloor} onChange={(e) => set("groundFloor", e.target.checked)} />
          <CheckField label="I need a scribe" hint="A writer is provided at your seat." checked={f.scribe} onChange={(e) => set("scribe", e.target.checked)} />
          <SelectField label="Fee category" name="feeCategory" value={f.feeCategory} onChange={(e) => set("feeCategory", e.target.value as FormState["feeCategory"])} hint="Fee waiver is checked against your category when you apply.">
            <option value="general">General, Rs 500 fee</option>
            <option value="waived">Fee waiver</option>
          </SelectField>
          <p className="muted">A placeholder photo is stored with your application. Add your own photo on the Photo page after you apply.</p>
        </fieldset>

        {serverErr ? (
          <Banner tone="danger" title={serverErr.status === 409 ? "This application was already used with different answers." : "The application was not submitted."} role="alert">
            <p>{serverErr.detail}</p>
            {serverErr.traceId ? (
              <p>
                Trace <MonoId value={serverErr.traceId} label="Copy trace id" />
              </p>
            ) : null}
          </Banner>
        ) : null}

        <div className="form-actions">
          <Button type="submit" loading={mutation.isPending}>
            {mutation.isPending ? "Submitting" : "Submit application"}
          </Button>
          <Link to="/" className={buttonClass("ghost")}>
            Back to result lookup
          </Link>
        </div>
      </form>
    </div>
  );
}
