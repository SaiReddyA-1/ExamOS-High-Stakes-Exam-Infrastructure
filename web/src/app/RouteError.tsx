import { useMemo } from "react";
import { Link, isRouteErrorResponse, useRouteError } from "react-router-dom";
import { ErrorState, Icon, MonoId, PageHeading, buttonClass } from "../design";
import { ApiError, newTraceId } from "../lib/api";
import "./shell.css";

/** A specific cause for the failure, never a generic apology. */
function describe(err: unknown): { title: string; body: string } {
  if (isRouteErrorResponse(err)) {
    return err.status === 404
      ? { title: "This address does not exist.", body: "There is no page at this address. Check the link or go back to result lookup." }
      : { title: `The server answered ${err.status}.`, body: "The page could not be built from that answer. Try again in a moment." };
  }
  const msg = err instanceof Error ? err.message : "";
  if (/dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i.test(msg)) {
    return {
      title: "A part of this page did not download.",
      body: "Your connection dropped, or the site was updated while this tab was open. Reload the page to fetch the current files.",
    };
  }
  if (msg) return { title: "This page hit an error while drawing.", body: "Reload the page. If it happens again, quote the trace id below to the help desk." };
  return { title: "This page could not be shown.", body: "The page stopped without a reason being sent. Reload the page. If it happens again, quote the trace id below to the help desk." };
}

export function RouteError() {
  const err = useRouteError();
  const trace = useMemo(() => newTraceId(), []);
  const known = err instanceof ApiError;
  const { title, body } = describe(err);
  return (
    <main id="main" className="main">
      <div className="page page-narrow">
        <PageHeading title="This page could not be shown" />
        {known ? (
          <ErrorState error={err} />
        ) : (
          <div className="errorstate" role="alert">
            <Icon name="alert" size={24} />
            <div>
              <p className="errorstate-title">{title}</p>
              <p className="errorstate-body">{body}</p>
              <p className="errorstate-meta">
                <span className="errorstate-trace">
                  Trace <MonoId value={trace} label="Copy trace id" />
                </span>
              </p>
            </div>
          </div>
        )}
        <p>
          <Link to="/" className={buttonClass("secondary")}>
            Back to result lookup
          </Link>
        </p>
      </div>
    </main>
  );
}
