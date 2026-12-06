import { useLocation } from "react-router-dom";
import { EmptyState, PageHeading } from "../../design";
import { useAuth } from "../../lib/auth";
import "./public.css";

export function StaffHome() {
  const { session } = useAuth();
  const { pathname } = useLocation();
  return (
    <div className="page page-narrow">
      <PageHeading eyebrow="Staff area" title={`Signed in as ${session?.role ?? "staff"}`} documentTitle="Staff area" />
      <EmptyState icon="lock" title="This console is not part of this release.">
        You are signed in and the session is valid for this tab. The screens for <span className="mono">{pathname}</span> are
        provided by their own work package.
      </EmptyState>
    </div>
  );
}
