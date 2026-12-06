import { Link, useLocation } from "react-router-dom";
import { PageHeading, buttonClass } from "../../design";
import "./public.css";

export function NotFoundPage() {
  const { pathname } = useLocation();
  return (
    <div className="page page-narrow">
      <PageHeading eyebrow="Error 404" title="Page not found" lead="There is nothing at this address. Check the link, or start from result lookup." />
      <p className="notfound-code mono">{pathname}</p>
      <p>
        <Link to="/" className={buttonClass("primary")}>
          Go to result lookup
        </Link>
      </p>
    </div>
  );
}
