import { useRef, useState, type FormEvent } from "react";
import { Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { api, ApiError } from "../../lib/api";
import { ROLE_HOME, useAuth } from "../../lib/auth";
import { safeNext } from "../../lib/format";
import {
  Banner,
  Button,
  DateFields,
  EMPTY_DOB,
  Field,
  Icon,
  Mark,
  PageHeading,
  dobToIso,
  type DobValue,
} from "../../design";
import "./public.css";

type Mode = "candidate" | "staff";

const DEMO = [
  { username: "controller", password: "dev-only-controller", label: "Controller" },
  { username: "reviewer", password: "dev-only-reviewer", label: "Reviewer" },
  { username: "helpdesk", password: "dev-only-helpdesk", label: "Help desk" },
  { username: "dept1", password: "dev-only-dept1", label: "Department 1" },
  { username: "dept2", password: "dev-only-dept2", label: "Department 2" },
];

const FACTS: Array<[string, string]> = [
  ["Sealed", "Results stay hidden for everyone, staff included, until the published minute."],
  ["Verifiable", "Every admit card carries a QR code that says whether that exact card is still valid."],
  ["Traceable", "Every request carries a trace id, so any answer can be followed back to its source."],
];

function OmrMotif() {
  const rows = [1, 3, 0, 2, 1, 0, 3];
  return (
    <svg className="omr" viewBox="0 0 120 150" aria-hidden="true" focusable="false">
      {rows.map((filled, r) =>
        [0, 1, 2, 3].map((c) => (
          <circle
            key={`${r}-${c}`}
            cx={14 + c * 26}
            cy={14 + r * 20}
            r="7"
            fill={c === filled ? "#a9c7ff" : "none"}
            stroke="#7c8490"
            strokeWidth="1.5"
          />
        )),
      )}
    </svg>
  );
}

export function LoginPage() {
  const { session, signIn } = useAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const next = safeNext(params.get("next"));

  const [mode, setMode] = useState<Mode>("candidate");
  const [candidateId, setCandidateId] = useState("");
  const [dob, setDob] = useState<DobValue>(EMPTY_DOB);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [errors, setErrors] = useState<{ id?: string; dob?: string; user?: string; pass?: string }>({});
  const idRef = useRef<HTMLInputElement>(null);
  const dobRef = useRef<HTMLInputElement>(null);
  const userRef = useRef<HTMLInputElement>(null);
  const passRef = useRef<HTMLInputElement>(null);

  const mutation = useMutation({
    mutationFn: api.login,
    onSuccess: (res) => {
      signIn(res.token, res.role);
      navigate(next ?? ROLE_HOME[res.role], { replace: true });
    },
  });

  if (session && !mutation.isPending && !mutation.isSuccess) {
    return <Navigate to={next ?? ROLE_HOME[session.role]} replace />;
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    let focus: HTMLInputElement | null = null;
    if (mode === "candidate") {
      const id = candidateId.trim().toUpperCase();
      if (!/^C\d{7}$/.test(id)) {
        found.id = "Enter your candidate id: the letter C followed by 7 digits.";
        focus = idRef.current;
      }
      const iso = dobToIso(dob);
      if (!iso) {
        found.dob = "Enter a real date of birth, for example 07 / 03 / 2001.";
        focus ??= dobRef.current;
      }
      setErrors(found);
      if (focus) return focus.focus();
      mutation.mutate({ candidateId: id, dob: iso as string });
    } else {
      if (!username.trim()) {
        found.user = "Enter your username.";
        focus = userRef.current;
      }
      if (!password) {
        found.pass = "Enter your password.";
        focus ??= passRef.current;
      }
      setErrors(found);
      if (focus) return focus.focus();
      mutation.mutate({ username: username.trim(), password });
    }
  };

  const err = mutation.error instanceof ApiError ? mutation.error : null;
  let banner: { title: string; body: string } | null = null;
  if (err) {
    if (err.status === 401 || err.status === 400 || err.status === 404) {
      banner = {
        title: mode === "candidate" ? "Candidate id or date of birth is not correct." : "Username or password is not correct.",
        body: "Check both and try again. The message is the same whichever one is wrong, on purpose.",
      };
    } else if (err.status === 429) {
      banner = {
        title: "Too many failed attempts for this account.",
        body: "Wait 15 minutes, then try again. Attempts before that are not counted against you again.",
      };
    } else {
      banner = { title: err.title, body: `${err.detail} Trace id ${err.traceId}.` };
    }
  } else if (mutation.error) {
    banner = { title: "Sign in failed.", body: "Try again in a moment." };
  }

  const fillDemo = (u: string, p: string) => {
    setMode("staff");
    setUsername(u);
    setPassword(p);
    setErrors({});
  };

  return (
    <div className="login">
      <aside className="login-side on-inverse" aria-label="About ExamOS">
        <div className="login-brand">
          <Mark size={36} />
          <span>ExamOS</span>
        </div>
        <p className="login-tagline">
          High-stakes exam infrastructure,
          <br />
          Engineered for proof, not promises.
        </p>
        <ul className="login-facts">
          {FACTS.map(([k, v]) => (
            <li key={k}>
              <span className="login-fact-k">{k}</span>
              <span className="login-fact-v">{v}</span>
            </li>
          ))}
        </ul>
        <OmrMotif />
      </aside>

      <section className="login-main">
        <div className="login-card">
          <PageHeading title="Sign in" lead="Candidates sign in with their candidate id and date of birth. Staff use their username." />

          <div className="seg" role="radiogroup" aria-label="Account type">
            {(["candidate", "staff"] as const).map((m) => (
              <label key={m} className={`seg-item${mode === m ? " seg-on" : ""}`}>
                <input
                  type="radio"
                  name="mode"
                  value={m}
                  checked={mode === m}
                  onChange={() => {
                    setMode(m);
                    setErrors({});
                    mutation.reset();
                  }}
                />
                <span>{m === "candidate" ? "Candidate" : "Staff"}</span>
              </label>
            ))}
          </div>

          <form onSubmit={submit} noValidate className="stack" aria-describedby={banner ? "login-err" : undefined}>
            {banner ? (
              <div id="login-err">
                <Banner tone="danger" title={banner.title} role="alert">
                  {banner.body}
                </Banner>
              </div>
            ) : null}

            {mode === "candidate" ? (
              <>
                <Field
                  label="Candidate id"
                  hint="Printed on your confirmation, for example C0001234."
                  required
                  mono
                  autoComplete="username"
                  autoCapitalize="characters"
                  spellCheck={false}
                  value={candidateId}
                  error={errors.id}
                  onChange={(e) => setCandidateId(e.target.value)}
                  ref={idRef}
                />
                <DateFields legend="Date of birth" value={dob} onChange={setDob} error={errors.dob} firstRef={dobRef} />
              </>
            ) : (
              <>
                <Field
                  label="Username"
                  required
                  autoComplete="username"
                  spellCheck={false}
                  autoCapitalize="none"
                  value={username}
                  error={errors.user}
                  onChange={(e) => setUsername(e.target.value)}
                  ref={userRef}
                />
                <Field
                  label="Password"
                  required
                  type={show ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  error={errors.pass}
                  onChange={(e) => setPassword(e.target.value)}
                  ref={passRef}
                  action={
                    <button
                      type="button"
                      className="show-toggle"
                      aria-pressed={show}
                      onClick={() => setShow((s) => !s)}
                    >
                      {show ? "Hide" : "Show"}
                      <span className="sr-only"> password</span>
                    </button>
                  }
                />
              </>
            )}

            <div className="form-actions">
              <Button type="submit" loading={mutation.isPending}>
                {mutation.isPending ? "Signing in" : "Sign in"}
              </Button>
              <span className="login-note">
                <Icon name="lock" size={16} /> Signed in for this tab only.
              </span>
            </div>
          </form>

          {mode === "staff" ? (
            <details className="demo">
              <summary>Demo accounts</summary>
              <p className="field-hint">Local demo values only. Choose one to fill the form.</p>
              <ul className="demo-list">
                {DEMO.map((d) => (
                  <li key={d.username}>
                    <button type="button" className="demo-btn" onClick={() => fillDemo(d.username, d.password)}>
                      {d.label}
                      <span className="mono"> {d.username}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
      </section>
    </div>
  );
}
