import { Link, useRouteError } from "react-router-dom";
import { ErrorState, PageHeading, buttonClass } from "../design";
import "./shell.css";

export function RouteError() {
  const err = useRouteError();
  return (
    <main id="main" className="main">
      <div className="page page-narrow">
        <PageHeading title="This page could not be shown" />
        <ErrorState error={err} title="Something stopped this page from loading." />
        <p>
          <Link to="/" className={buttonClass("secondary")}>
            Back to result lookup
          </Link>
        </p>
      </div>
    </main>
  );
}
