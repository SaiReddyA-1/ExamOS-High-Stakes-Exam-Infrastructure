import type { CSSProperties } from "react";
import { useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../../lib/api";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Field,
  MonoId,
  PageHeading,
  Panel,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  TableWrap,
  type StatusLook,
} from "../../design";
import { CandidatePage, TextAreaField } from "./parts";
import { rupees, seatFact, useMyOrders, useMyStatus, when, type KeyVersionView, type ObjectionView } from "./data";
import type { RevisionView } from "../../lib/types";

const OUTCOME: Record<ObjectionView["status"], StatusLook> = {
  awaiting_payment: { tone: "warning", icon: "clock", label: "Awaiting payment" },
  filed: { tone: "info", icon: "progress", label: "Filed" },
  upheld: { tone: "success", icon: "check", label: "Upheld" },
  rejected: { tone: "neutral", icon: "cross", label: "Rejected" },
};

function Skel() {
  return (
    <div style={{ "--skel-min": "420px" } as CSSProperties}>
    <SkeletonRegion label="Loading objections">
      <div className="panel">
        <Skeleton w="30%" h={20} />
        <Skeleton h={40} />
        <Skeleton h={120} />
      </div>
      <div className="panel">
        <Skeleton w="24%" h={20} />
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} h={34} />
        ))}
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function ObjectionsPage() {
  const qc = useQueryClient();
  const status = useMyStatus();
  const results = useQuery({
    queryKey: ["me", "results"],
    queryFn: ({ signal }) => request<{ revisions: RevisionView[] }>("lookup", "/me/results", { signal }),
    retry: false,
  });
  const objections = useQuery({
    queryKey: ["me", "objections"],
    queryFn: ({ signal }) => request<{ items: ObjectionView[] }>("scoring", "/me/objections", { signal }),
    select: (d) => d.items,
  });
  const orders = useMyOrders();

  const shiftId = useMemo(() => {
    const fromSeat = seatFact(status.data?.timeline ?? [])?.shift ?? null;
    const fromResult = results.data && "revisions" in results.data ? results.data.revisions[0]?.entry.shiftId : null;
    const s = fromSeat ?? fromResult ?? null;
    return s && /^S[123]$/.test(s) ? s : null;
  }, [status.data, results.data]);

  const keys = useQuery({
    queryKey: ["keys", shiftId],
    enabled: shiftId !== null,
    queryFn: ({ signal }) => request<{ shiftId: string; versions: KeyVersionView[] }>("scoring", `/keys/${shiftId}`, { signal }),
    retry: false,
  });

  const qRef = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState("");
  const [claim, setClaim] = useState("");
  const [errors, setErrors] = useState<{ q?: string; c?: string }>({});
  const [filed, setFiled] = useState<string | null>(null);

  const file = useMutation({
    mutationFn: () =>
      request<{ objectionId: string }>("scoring", "/objections", {
        method: "POST",
        body: { questionNo: Number(question), claim: claim.trim(), ...(shiftId ? { shiftId } : {}) },
      }),
    onSuccess: (r) => {
      setFiled(r.objectionId);
      setQuestion("");
      setClaim("");
      void qc.invalidateQueries({ queryKey: ["me", "objections"] });
      void qc.invalidateQueries({ queryKey: ["me", "orders"] });
    },
  });

  // The orders list does not name its objection, so unpaid objection fee orders are matched to awaiting objections in list order.
  const unpaid = (orders.data ?? []).filter((o) => o.purpose === "objection_fee" && o.status !== "paid" && o.status !== "waived");
  const payTargets = new Map<string, (typeof unpaid)[number]>();
  (objections.data ?? [])
    .filter((o) => o.status === "awaiting_payment")
    .forEach((o, i) => {
      const t = unpaid[i];
      if (t) payTargets.set(o.objectionId, t);
    });
  const paidOrders = (orders.data ?? []).filter((o) => o.purpose === "objection_fee" && (o.status === "paid" || o.status === "waived"));
  const feeAmount = unpaid[0]?.amountPaise ?? paidOrders[0]?.amountPaise ?? 10000;

  const pay = useMutation({
    mutationFn: (orderId: string) => request<{ status: string }>("payments", `/orders/${encodeURIComponent(orderId)}/pay`, { method: "POST" }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["me", "orders"] });
      void qc.invalidateQueries({ queryKey: ["me", "objections"] });
    },
  });

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFiled(null);
    const found: typeof errors = {};
    const n = Number(question);
    if (!/^\d{1,3}$/.test(question) || n < 1 || n > 150) found.q = "Enter a question number from 1 to 150.";
    if (!claim.trim()) found.c = "Say which answer you claim is correct and why.";
    setErrors(found);
    if (found.q) return void qRef.current?.focus();
    if (found.c) return;
    file.mutate();
  };

  const fErr = file.error instanceof ApiError ? file.error : null;
  const pErr = pay.error instanceof ApiError ? pay.error : null;
  const loading = objections.isPending || orders.isPending;
  const list = objections.data ?? [];
  const latestKey = keys.data?.versions[keys.data.versions.length - 1];

  return (
    <CandidatePage>
      <PageHeading
        title="Answer key objections"
        documentTitle="Objections"
        lead={`If you believe an answer in the key is wrong, file an objection for that question. Each one costs ${rupees(feeAmount)}, refunded if it is upheld.`}
      />

      {loading ? <Skel /> : null}
      {objections.isError ? <ErrorState error={objections.error} onRetry={() => void objections.refetch()} /> : null}

      {!loading && !objections.isError ? (
        <div className="fade-in stack">
          <div className="two-col">
            <form className="panel" onSubmit={submit} noValidate>
              <h2 className="panel-title">File an objection</h2>
              <Banner tone="info" title="Deadline">
                {latestKey
                  ? `The window is set by the board for answer key version ${latestKey.keyVersion}. If it has closed, the server tells you when you file.`
                  : "The deadline is set by the board with the provisional answer key. If it has closed, the server tells you when you file."}
              </Banner>
              <Field
                label="Question number"
                hint="From 1 to 150."
                required
                mono
                name="questionNo"
                inputMode="numeric"
                autoComplete="off"
                maxLength={3}
                value={question}
                error={errors.q}
                onChange={(e) => setQuestion(e.target.value.replace(/\D/g, ""))}
                ref={qRef}
              />
              <TextAreaField
                label="Your claim"
                hint="State the answer you claim is correct and the reason, in 2,000 characters or fewer."
                required
                name="claim"
                maxLength={2000}
                value={claim}
                error={errors.c}
                onChange={(e) => setClaim(e.target.value)}
              />
              <p className="muted mono" aria-hidden="true">
                {claim.length} / 2000
              </p>
              {fErr ? (
                <Banner tone="danger" title={fErr.status === 409 ? "This objection was not filed." : "The objection was not filed."} role="alert">
                  <p>{fErr.message || fErr.detail}</p>
                  {fErr.traceId ? (
                    <p>
                      Trace <MonoId value={fErr.traceId} label="Copy trace id" />
                    </p>
                  ) : null}
                </Banner>
              ) : null}
              {filed ? (
                <Banner tone="success" title="Objection recorded." role="status">
                  Pay {rupees(feeAmount)} in the list below to file it. Until then it is not counted.
                </Banner>
              ) : null}
              <div className="form-actions">
                <Button type="submit" loading={file.isPending}>
                  {file.isPending ? "Filing" : "File objection"}
                </Button>
              </div>
            </form>

            <Panel title="Answer key">
              {!shiftId ? (
                <p className="muted">Your shift is not known yet, so the answer key cannot be shown. It appears once your seat is allocated.</p>
              ) : keys.isPending ? (
                <Skeleton h={90} />
              ) : keys.isError ? (
                <ErrorState error={keys.error} onRetry={() => void keys.refetch()} />
              ) : keys.data.versions.length === 0 ? (
                <p className="muted">No answer key has been published for shift {shiftId} yet.</p>
              ) : (
                <ul className="stack">
                  {[...keys.data.versions].reverse().map((v) => (
                    <li key={v.keyVersion}>
                      <p className="badge-hint">
                        <strong>
                          Version <span className="mono">{v.keyVersion}</span>
                        </strong>
                        <StatusBadge look={v.kind === "final" ? { tone: "success", icon: "check", label: "Final" } : { tone: "info", icon: "progress", label: "Provisional" }} />
                      </p>
                      <p className="muted">
                        {v.reason || "No reason given"}. {when(v.publishedAt)}. {v.changes.length ? `${v.changes.length} question${v.changes.length === 1 ? "" : "s"} changed.` : "No changes from the previous version."}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {shiftId ? (
                <p className="muted">
                  Shift <span className="mono">{shiftId}</span>
                </p>
              ) : null}
            </Panel>
          </div>

          {pErr ? (
            <Banner tone="danger" title="The payment request was not accepted." role="alert">
              {pErr.detail}
            </Banner>
          ) : null}

          {list.length === 0 ? (
            <EmptyState icon="info" title="You have not filed any objection.">
              Each one costs {rupees(feeAmount)}, refunded if it is upheld.
            </EmptyState>
          ) : (
            <TableWrap stack label="Your objections, scroll sideways if the table is wider than the screen">
              <table className="table table-stack">
                <caption>Your objections</caption>
                <thead>
                  <tr>
                    <th scope="col" className="num">
                      Question
                    </th>
                    <th scope="col">Claim</th>
                    <th scope="col">Fee</th>
                    <th scope="col">Outcome</th>
                    <th scope="col">Refund</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((o) => {
                    const target = payTargets.get(o.objectionId);
                    return (
                      <tr key={o.objectionId}>
                        <td data-label="Question" className="num">{o.questionNo}</td>
                        <td data-label="Claim" style={{ maxWidth: 320 }}>{o.claim.length > 120 ? `${o.claim.slice(0, 120)}...` : o.claim}</td>
                        <td data-label="Fee">
                          {o.status === "awaiting_payment" ? (
                            target ? (
                              <Button dense loading={pay.isPending && pay.variables === target.orderId} onClick={() => pay.mutate(target.orderId)} aria-label={`Pay ${rupees(target.amountPaise)} for the objection on question ${o.questionNo}`}>
                                Pay {rupees(target.amountPaise)}
                              </Button>
                            ) : (
                              <span className="muted">Fee order not found</span>
                            )
                          ) : (
                            <span>
                              <span className="mono">{rupees(feeAmount)}</span> paid
                            </span>
                          )}
                        </td>
                        <td data-label="Outcome">
                          <StatusBadge look={OUTCOME[o.status]} />
                        </td>
                        <td data-label="Refund">{o.refundStatus === "completed" ? `${rupees(feeAmount)} refunded` : o.refundStatus === "requested" ? "Refund in progress" : o.status === "upheld" ? "Refund will start soon" : "None due"}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </TableWrap>
          )}
        </div>
      ) : null}
    </CandidatePage>
  );
}
