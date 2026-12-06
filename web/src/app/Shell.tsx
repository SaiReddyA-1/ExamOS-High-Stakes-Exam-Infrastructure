import { useEffect, useState } from "react";
import { Link, NavLink, Outlet } from "react-router-dom";
import { Mark } from "../design";
import { useAuth, ROLE_HOME } from "../lib/auth";
import { serverNowMs } from "../lib/api";
import { fmtClockIst } from "../lib/format";
import { buttonClass } from "../design";
import type { Role } from "../lib/types";
import "./shell.css";

const ROLE_LABEL: Record<Role, string> = {
  candidate: "Candidate",
  controller: "Controller",
  reviewer: "Reviewer",
  helpdesk: "Help desk",
  department: "Department",
};

function ServerClock() {
  const [now, setNow] = useState<number | null>(serverNowMs());
  useEffect(() => {
    const id = window.setInterval(() => setNow(serverNowMs()), 15000);
    return () => window.clearInterval(id);
  }, []);
  return now === null ? null : <span className="mono footer-time">Server time {fmtClockIst(now)}</span>;
}

export function Shell() {
  const { session, signOut } = useAuth();
  const staff = session !== null && session.role !== "candidate";
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <header className={`topbar${staff ? " topbar-staff on-inverse" : ""}`}>
        <div className="topbar-inner">
          <Link to="/" className="wordmark" aria-label="ExamOS home">
            <Mark size={28} />
            <span>ExamOS</span>
          </Link>
          {staff && session ? (
            <>
              <nav aria-label="Main" className="topnav">
                <NavLink to={ROLE_HOME[session.role]}>{ROLE_LABEL[session.role]} area</NavLink>
                <NavLink to="/" end>
                  Result lookup
                </NavLink>
              </nav>
              <div className="whoami">
                <span className="whoami-role">{ROLE_LABEL[session.role]}</span>
                {session.subject ? <span className="mono whoami-id">{session.subject}</span> : null}
                <button type="button" className={buttonClass("ghost", true)} onClick={signOut}>
                  Sign out
                </button>
              </div>
            </>
          ) : (
            <>
              <nav aria-label="Main" className="topnav">
                <NavLink to="/" end>
                  Result lookup
                </NavLink>
                {session ? <NavLink to={ROLE_HOME[session.role]}>My status</NavLink> : <NavLink to="/login">Sign in</NavLink>}
              </nav>
              {session ? (
                <div className="whoami">
                  {session.subject ? <span className="mono whoami-id">{session.subject}</span> : null}
                  <button type="button" className={buttonClass("ghost", true)} onClick={signOut}>
                    Sign out
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </header>
      <main id="main" className="main">
        <Outlet />
      </main>
      <footer className="footer">
        <div className={`footer-inner${staff ? " footer-wide" : ""}`}>
          <p>ExamOS examination records</p>
          <ServerClock />
          <p>Every answer on this site carries a trace id you can quote to the help desk.</p>
        </div>
      </footer>
    </>
  );
}
