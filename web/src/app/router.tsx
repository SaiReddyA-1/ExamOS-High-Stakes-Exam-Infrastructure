import { createBrowserRouter } from "react-router-dom";
import { Shell } from "./Shell";
import { RequireRole } from "./RequireRole";
import { RouteError } from "./RouteError";
import { controllerRoutes } from "../features/controller/routes";
import { reviewerRoutes } from "../features/reviewer/routes";
import { candidateRoutes } from "../features/candidate/routes";

export const router = createBrowserRouter([
  {
    element: <Shell />,
    errorElement: <RouteError />,
    hydrateFallbackElement: <p className="sr-only" role="status">Loading</p>,
    children: [
      { index: true, lazy: async () => ({ Component: (await import("../features/public/LookupPage")).LookupPage }) },
      { path: "verify/:token", lazy: async () => ({ Component: (await import("../features/public/VerifyPage")).VerifyPage }) },
      { path: "proof", lazy: async () => ({ Component: (await import("../features/proof/ProofPage")).ProofPage }) },
      { path: "login", lazy: async () => ({ Component: (await import("../features/public/LoginPage")).LoginPage }) },
      {
        path: "me",
        lazy: async () => {
          const { StatusPage } = await import("../features/candidate/StatusPage");
          return {
            Component: () => (
              <RequireRole role="candidate">
                <StatusPage />
              </RequireRole>
            ),
          };
        },
      },
      controllerRoutes,
      ...reviewerRoutes,
      ...candidateRoutes,
      ...(["helpdesk", "department"] as const).map((area) => ({
        path: `${area}/*`,
        lazy: async () => {
          const { StaffHome } = await import("../features/public/StaffHome");
          const role = area;
          return {
            Component: () => (
              <RequireRole role={role}>
                <StaffHome />
              </RequireRole>
            ),
          };
        },
      })),
      { path: "*", lazy: async () => ({ Component: (await import("../features/public/NotFoundPage")).NotFoundPage }) },
    ],
  },
]);
