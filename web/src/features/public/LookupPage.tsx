import { useCallback, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import type { LookupRequest, LookupResponse, RevisionView } from "../../lib/types";
import { api, ApiError } from "../../lib/api";
import { NOT_YET, fmtDateTime, fmtInt, fmtPublishAt } from "../../lib/format";
import {
  Banner,
  Button,
  Countdown,
  DateFields,
  EMPTY_DOB,
  EmptyState,
  ErrorState,
  Field,
  KeyValue,
  PageHeading,
  Panel,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  STATUS,
  TableWrap,
  buttonClass,
  dobToIso,
  type DobValue,
} from "../../design";
import "./public.css";

function LookupSkeleton() {
  return (
    <SkeletonRegion label="Checking your result">
      <div className="panel">
        <Skeleton w="40%" h={14} />
        <Skeleton w="55%" h={56} />
        <Skeleton h={18} />
        <Skeleton h={18} />
      </div>
      <div className="panel">
        <Skeleton w="30%" h={20} />
        <Skeleton h={36} />
        <Skeleton h={36} />
        <Skeleton h={36} />
      </div>
    </SkeletonRegion>
  );
}

const KIND: Record<RevisionView["kind"], string> = { provisional: "Provisional", final: "Final", correction: "Correction" };

function ResultView({ data }: { data: Extract<LookupResponse, { published: true }> }) {
  const cur = data.current;
  const e = cur.entry;
  const headline = e.normalised ?? e.raw;
  const history = [...data.revisions].sort((a, b) => b.revisionNo - a.revisionNo);
  return (
    <div className="result-region fade-in">
      <Panel eyebrow={`Revision ${fmtInt(cur.revisionNo)} · ${KIND[cur.kind]}`} title="Your result">
        <div className="result-head">
          <div className="marks">
            <span className="marks-value">{headline}</span>
            <span className="marks-label">{e.normalised ? "normalised marks" : "marks"}</span>
          </div>
          {e.selectedPost ? (
            <StatusBadge look={STATUS.selected!} label={`Selected: post ${e.selectedPost}`} />
          ) : e.rank !== null ? (
            <StatusBadge look={STATUS.notSelected!} />
          ) : null}
        </div>
        <KeyValue
          items={[
            { label: "Raw marks", value: e.raw, mono: true },
            { label: "Normalised marks", value: e.normalised ?? NOT_YET, mono: e.normalised !== null },
            { label: "Rank", value: e.rank === null ? NOT_YET : fmtInt(e.rank), mono: e.rank !== null },
            { label: "Shift", value: e.shiftId, mono: true },
            { label: "Answers", value: `${fmtInt(e.correct)} correct, ${fmtInt(e.wrong)} wrong, ${fmtInt(e.blank)} blank` },
            { label: "Published", value: fmtDateTime(cur.publishAt) },
          ]}
        />
        {cur.reason ? <p className="privacy-note">Reason for this revision: {cur.reason}</p> : null}
      </Panel>

      <TableWrap stack label="Revision history">
        <table className="table table-stack">
          <caption>Revision history</caption>
          <thead>
            <tr>
              <th scope="col">Revision</th>
              <th scope="col">Published</th>
              <th scope="col">Reason</th>
              <th scope="col" className="num">
                Marks
              </th>
              <th scope="col" className="num">
                Rank
              </th>
            </tr>
          </thead>
          <tbody>
            {history.map((r) => (
              <tr key={r.revisionNo}>
                <td className="mono-cell" data-label="Revision">{fmtInt(r.revisionNo)} · {KIND[r.kind]}</td>
                <td className="mono-cell" data-label="Published">{fmtDateTime(r.publishAt)}</td>
                <td data-label="Reason">{r.reason || NOT_YET}</td>
                <td className="num" data-label="Marks">{r.entry.normalised ?? r.entry.raw}</td>
                <td className="num" data-label="Rank">{r.entry.rank === null ? NOT_YET : fmtInt(r.entry.rank)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>

      <p>
        <Link to="/login?next=%2Fme" className="link-plain">
          Sign in to see the per-question explanation
        </Link>
      </p>
    </div>
  );
}

export function LookupPage() {
  const [candidateId, setCandidateId] = useState("");
  const [dob, setDob] = useState<DobValue>(EMPTY_DOB);
  const [errors, setErrors] = useState<{ id?: string; dob?: string }>({});
  const idRef = useRef<HTMLInputElement>(null);
  const dobRef = useRef<HTMLInputElement>(null);
  const last = useRef<LookupRequest | null>(null);

  const mutation = useMutation({ mutationFn: (body: LookupRequest) => api.lookupResult(body) });
  const { mutate } = mutation;

  const run = useCallback(
    (body: LookupRequest) => {
      last.current = body;
      mutate(body);
    },
    [mutate],
  );
  const again = useCallback(() => {
    if (last.current) mutate(last.current);
  }, [mutate]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found: typeof errors = {};
    const id = candidateId.trim().toUpperCase();
    let focus: HTMLInputElement | null = null;
    if (!/^C\d{7}$/.test(id)) {
      found.id = "Enter your candidate id: the letter C followed by 7 digits.";
      focus = idRef.current;
    }
    const iso = dobToIso(dob);
    if (!iso) {
      found.dob = "Enter a real date of birth, for example 07 / 03 / 2001.";
      focus ??= dobRef.current;
    }
    setErrors(found);
    if (focus) return focus.focus();
    run({ candidateId: id, dob: iso as string });
  };

  const err = mutation.error instanceof ApiError ? mutation.error : null;
  const data = mutation.data;

  return (
    <div className="page">
      <PageHeading
        eyebrow="Public record"
        title="Check your result"
        documentTitle="Result lookup"
        lead="Enter your candidate id and date of birth. Nothing is shown before the published minute, to anyone."
      />

      <div className="lookup-grid">
        <form className="panel" onSubmit={submit} noValidate>
          <h2 className="panel-title">Your details</h2>
          <Field
            label="Candidate id"
            hint="The letter C and 7 digits, for example C0001234."
            required
            mono
            autoComplete="off"
            inputMode="text"
            spellCheck={false}
            value={candidateId}
            error={errors.id}
            onChange={(e) => setCandidateId(e.target.value)}
            ref={idRef}
          />
          <DateFields legend="Date of birth" value={dob} onChange={setDob} error={errors.dob} firstRef={dobRef} />
          <div className="form-actions">
            <Button type="submit" loading={mutation.isPending}>
              {mutation.isPending ? "Checking" : "Check result"}
            </Button>
          </div>
        </form>

        <div aria-live="polite" className="result-region">
          {mutation.isPending ? <LookupSkeleton /> : null}

          {mutation.isIdle ? (
            <EmptyState icon="search" title="No result is shown yet.">
              Fill in the form and choose Check result. Your marks, rank and every revision appear here once published.
            </EmptyState>
          ) : null}

          {!mutation.isPending && data && !data.published ? (
            <Panel title="Results are not published yet" className="sealed fade-in">
              {data.publishAt ? (
                <>
                  <Countdown targetIso={data.publishAt} serverNowIso={data.now} onZero={again} label="Published in" />
                  <p>
                    Results will be published at {fmtPublishAt(data.publishAt)}. Nothing is available before that minute,
                    for anyone.
                  </p>
                </>
              ) : (
                <p>No publication time has been announced yet. Check again after the board announces it.</p>
              )}
            </Panel>
          ) : null}

          {!mutation.isPending && data && data.published ? <ResultView data={data} /> : null}

          {!mutation.isPending && err && (err.status === 404 || err.status === 400) ? (
            <Banner tone="warning" title="No result matches this candidate id and date of birth." role="alert">
              Check both and try again. The same message is shown for an unknown id and a wrong date, so ids cannot be probed.
            </Banner>
          ) : null}
          {!mutation.isPending && err && err.status === 429 ? (
            <Banner tone="warning" title="Too many attempts for this candidate id." role="alert">
              Try again in 60 seconds.
            </Banner>
          ) : null}
          {!mutation.isPending && mutation.isError && !(err && [400, 404, 429].includes(err.status)) ? (
            <ErrorState error={mutation.error} onRetry={again} />
          ) : null}
        </div>
      </div>

      <p className="privacy-note">
        Want to see how your marks changed between revisions?{" "}
        <Link to="/login?next=%2Fme" className={buttonClass("ghost", true)}>
          Sign in
        </Link>
      </p>
    </div>
  );
}
