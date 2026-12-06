import { Navigate, useLocation } from "react-router-dom";
import type { Role } from "../lib/types";
import type { ReactNode } from "react";
import { ROLE_HOME, useAuth } from "../lib/auth";

export function RequireRole({ role, children }: { role: Role; children: ReactNode }) {
  const { session } = useAuth();
  const loc = useLocation();
  if (!session) {
    const next = encodeURIComponent(loc.pathname + loc.search);
    return <Navigate to={`/login?next=${next}`} replace />;
  }
  if (session.role !== role) return <Navigate to={ROLE_HOME[session.role]} replace />;
  return <>{children}</>;
}
