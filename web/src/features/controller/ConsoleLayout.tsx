import type { ReactNode } from "react";
import { NavLink, Outlet } from "react-router-dom";
import { PageHeading } from "../../design";
import { ToastProvider } from "./kit";
import "./kit.css";

const NAV: Array<{ to: string; label: string; end?: boolean }> = [
  { to: "/admin", label: "Overview", end: true },
  { to: "/admin/allocation", label: "Allocation" },
  { to: "/admin/admit-cards", label: "Admit cards" },
  { to: "/admin/pipeline", label: "Scoring pipeline" },
  { to: "/admin/revisions", label: "Revisions" },
  { to: "/admin/ops", label: "Operations" },
];

export function ConsoleLayout() {
  return (
    <ToastProvider>
      <div className="ck-console">
        <nav className="ck-nav" aria-label="Controller">
          <p className="overline ck-nav-title">Controller console</p>
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} {...(n.end ? { end: true } : {})}>
              {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="ck-main">
          <Outlet />
        </div>
      </div>
    </ToastProvider>
  );
}

/** Page title row: one h1, a lead sentence, and the live stamp or actions on the right. */
export function ConsoleHead({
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
  return (
    <div className="ck-head">
      <PageHeading title={title} {...(eyebrow ? { eyebrow } : {})} {...(lead ? { lead } : {})} {...(documentTitle ? { documentTitle } : {})} />
      {children ? <div className="ck-head-actions">{children}</div> : null}
    </div>
  );
}
