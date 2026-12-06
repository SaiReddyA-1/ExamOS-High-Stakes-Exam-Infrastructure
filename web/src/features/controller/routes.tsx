import type { ComponentType } from "react";
import type { RouteObject } from "react-router-dom";
import { RequireRole } from "../../app/RequireRole";

const page = <T extends string>(load: () => Promise<Record<T, ComponentType>>, name: T) => async () => ({
  Component: (await load())[name],
});

/** Controller console routes: `/admin/*`. Pages load on demand, one chunk per page. */
export const controllerRoutes: RouteObject = {
  path: "admin",
  lazy: async () => {
    const { ConsoleLayout } = await import("./ConsoleLayout");
    return {
      Component: () => (
        <RequireRole role="controller">
          <ConsoleLayout />
        </RequireRole>
      ),
    };
  },
  children: [
    { index: true, lazy: page(() => import("./OverviewPage"), "OverviewPage") },
    { path: "allocation", lazy: page(() => import("./AllocationPage"), "AllocationPage") },
    { path: "admit-cards", lazy: page(() => import("./AdmitCardsPage"), "AdmitCardsPage") },
    { path: "pipeline", lazy: page(() => import("./PipelinePage"), "PipelinePage") },
    { path: "revisions", lazy: page(() => import("./RevisionsPage"), "RevisionsPage") },
    { path: "revisions/:no", lazy: page(() => import("./RevisionsPage"), "RevisionDetailPage") },
    { path: "ops", lazy: page(() => import("./OpsPage"), "OpsPage") },
    { path: "*", lazy: async () => ({ Component: (await import("../public/NotFoundPage")).NotFoundPage }) },
  ],
};
