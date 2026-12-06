import type { ComponentType } from "react";
import type { RouteObject } from "react-router-dom";
import { RequireRole } from "../../app/RequireRole";

/** Candidate and application routes, registered by the shell router. Each page is its own lazy chunk. */
function guarded(load: () => Promise<{ default: ComponentType }>): RouteObject["lazy"] {
  return async () => {
    const Page = (await load()).default;
    return {
      Component: () => (
        <RequireRole role="candidate">
          <Page />
        </RequireRole>
      ),
    };
  };
}

export const candidateRoutes: RouteObject[] = [
  { path: "apply", lazy: async () => ({ Component: (await import("./ApplicationPage")).ApplyPage }) },
  { path: "me/application", lazy: guarded(async () => ({ default: (await import("./ApplicationPage")).ApplicationPage })) },
  { path: "me/fee", lazy: guarded(async () => ({ default: (await import("./FeePage")).FeePage })) },
  { path: "me/photo", lazy: guarded(async () => ({ default: (await import("./PhotoPage")).PhotoPage })) },
  { path: "me/admit-card", lazy: guarded(async () => ({ default: (await import("./AdmitCardPage")).AdmitCardPage })) },
  { path: "me/objections", lazy: guarded(async () => ({ default: (await import("./ObjectionsPage")).ObjectionsPage })) },
  { path: "me/results", lazy: guarded(async () => ({ default: (await import("./ResultsPage")).ResultsPage })) },
  { path: "me/notifications", lazy: guarded(async () => ({ default: (await import("./NotificationsPage")).NotificationsPage })) },
];
