import { Link, NavLink, Outlet, useLocation } from "react-router-dom";
import { Mark } from "../design";
import { useAuth, ROLE_HOME } from "../lib/auth";
import { buttonClass } from "../design";
import "./shell.css";

export function Shell() {
  const { session, signOut } = useAuth();
  const loc = useLocation();
  return (
    <>
      <a className="skip-link" href="#main">
        Skip to main content
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to="/" className="wordmark" aria-label="ExamOS home">
            <Mark size={28} />
            <span>ExamOS</span>
          </Link>
          <nav aria-label="Main" className="topnav">
            <NavLink to="/" end>
              Result lookup
            </NavLink>
            {session ? (
              <NavLink to={ROLE_HOME[session.role]}>{session.role === "candidate" ? "My status" : "My area"}</NavLink>
            ) : (
              <NavLink to="/login">Sign in</NavLink>
            )}
          </nav>
          {session ? (
            <div className="whoami">
              {session.subject ? <span className="mono whoami-id">{session.subject}</span> : null}
              <button type="button" className={buttonClass("ghost", true)} onClick={signOut}>
                Sign out
              </button>
            </div>
          ) : null}
        </div>
      </header>
      <main id="main" className="main">
        <div key={loc.pathname} className="route-enter">
          <Outlet />
        </div>
      </main>
      <footer className="footer">
        <div className="footer-inner">
          <p className="footer-tag">
            <strong>High-stakes exam infrastructure.</strong> Engineered for proof, not promises.
          </p>
          <p className="footer-small">Every answer on this site carries a trace id you can quote to the help desk.</p>
        </div>
      </footer>
    </>
  );
}
