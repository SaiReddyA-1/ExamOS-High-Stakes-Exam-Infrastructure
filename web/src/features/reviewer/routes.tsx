import type { RouteObject } from "react-router-dom";
import { RequireRole } from "../../app/RequireRole";

import type { ReactNode } from "react";

const guard = (el: ReactNode) => <RequireRole role="reviewer">{el}</RequireRole>;

/** Reviewer routes: `/review` and `/review/sheets/:sheetId`. */
export const reviewerRoutes: RouteObject[] = [
  {
    path: "review",
    lazy: async () => {
      const { ReviewQueuePage } = await import("./ReviewQueuePage");
      return { Component: () => guard(<ReviewQueuePage />) };
    },
  },
  {
    path: "review/sheets/:sheetId",
    lazy: async () => {
      const { SheetReviewPage } = await import("./SheetReviewPage");
      return { Component: () => guard(<SheetReviewPage />) };
    },
  },
];
