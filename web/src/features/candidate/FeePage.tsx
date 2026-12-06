import { useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "../../lib/api";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  KeyValue,
  MonoId,
  PageHeading,
  Panel,
  Skeleton,
  SkeletonRegion,
  StatusBadge,
  TableWrap,
  buttonClass,
  type StatusLook,
} from "../../design";
import { CandidatePage } from "./parts";
import { rupees, useMyOrders, when, type OrderView } from "./data";

export const ATTEMPT_LOOK: Record<string, StatusLook> = {
  pending: { tone: "info", icon: "progress", label: "Waiting for the bank" },
  succeeded: { tone: "success", icon: "check", label: "Paid" },
  failed: { tone: "danger", icon: "cross", label: "Declined" },
  surplus: { tone: "warning", icon: "replace", label: "Extra charge, refunded" },
};

type Shown = "created" | "pending" | "paid" | "waived" | "declined";

export function shownState(o: OrderView): Shown {
  if (o.status !== "created") return o.status;
  const last = [...o.attempts].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  return last?.status === "failed" ? "declined" : "created";
}

const PANEL: Record<Shown, { tone: "info" | "success" | "warning" | "danger"; look: StatusLook; title: string }> = {
  created: { tone: "warning", look: { tone: "warning", icon: "clock", label: "Payment due" }, title: "Your fee is due" },
  pending: { tone: "info", look: { tone: "info", icon: "progress", label: "Waiting for the bank" }, title: "Payment is being confirmed" },
  paid: { tone: "success", look: { tone: "success", icon: "check", label: "Paid" }, title: "Fee paid" },
  waived: { tone: "success", look: { tone: "success", icon: "check", label: "Waived" }, title: "Fee waived" },
  declined: { tone: "danger", look: { tone: "danger", icon: "cross", label: "Declined" }, title: "The last payment did not go through" },
};

function FeeSkeleton() {
  return (
    <div style={{ "--skel-min": "360px" } as CSSProperties}>
    <SkeletonRegion label="Loading your fee">
      <div className="panel">
        <Skeleton w="28%" h={20} />
        <Skeleton w="36%" h={48} />
        <Skeleton w="70%" h={16} />
        <Skeleton w={140} h={40} />
      </div>
      <div className="panel">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} style={{ display: "flex", gap: 24 }}>
            <Skeleton w="20%" h={14} />
            <Skeleton w="40%" h={14} />
          </div>
        ))}
      </div>
    </SkeletonRegion>
    </div>
  );
}

export function FeePage() {
  const qc = useQueryClient();
  const q = useMyOrders((orders) => orders.some((o) => o.purpose === "exam_fee" && o.status === "pending"));
  const order = q.data?.find((o) => o.purpose === "exam_fee");
  const [note, setNote] = useState("");

  const pay = useMutation({
    mutationFn: (id: string) => request<{ status: "paid" | "pending" | "failed"; attemptId: string }>("payments", `/orders/${encodeURIComponent(id)}/pay`, { method: "POST" }),
    onSuccess: (r) => {
      setNote(
        r.status === "paid"
          ? "Payment received. Your fee is paid."
          : r.status === "pending"
            ? "The bank has not confirmed yet. You will not be charged twice."
            : "The bank declined this payment. You can try again.",
      );
      void qc.invalidateQueries({ queryKey: ["me", "orders"] });
    },
  });

  const shown = order ? shownState(order) : null;
  const meta = shown ? PANEL[shown] : null;
  const payErr = pay.error instanceof ApiError ? pay.error : null;

  return (
    <CandidatePage narrow>
      <PageHeading
        eyebrow="Candidate record"
        title="Examination fee"
        documentTitle="Fee"
        lead="The fee is created when your application is submitted. Paying twice for the same order is never charged twice."
      />

      <p className="sr-only" role="status">
        {note}
      </p>

      {q.isPending ? <FeeSkeleton /> : null}
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : null}
      {q.data && !order ? (
        <EmptyState icon="info" title="No fee order yet.">
          It is created when your application is submitted.{" "}
          <Link to="/me/application" className={buttonClass("secondary", true)}>
            Go to application
          </Link>
        </EmptyState>
      ) : null}

      {order && meta && shown ? (
        <div className="fade-in stack">
          <section className={`panel state-panel state-${meta.tone}`} aria-labelledby="fee-title">
            <div className="state-head">
              <h2 id="fee-title" className="panel-title">
                {meta.title}
              </h2>
              <StatusBadge look={meta.look} />
            </div>
            <p className="amount" aria-label={`Amount ${rupees(order.amountPaise)}`}>
              {rupees(order.amountPaise)}
            </p>

            {shown === "created" ? (
              <>
                <p className="state-sub">Pay by the bank gateway. You return to this page when it is done.</p>
                <div className="form-actions">
                  <Button loading={pay.isPending} onClick={() => pay.mutate(order.orderId)}>
                    {pay.isPending ? "Paying" : `Pay ${rupees(order.amountPaise)}`}
                  </Button>
                </div>
              </>
            ) : null}

            {shown === "pending" ? (
              <div role="status">
                <p className="state-sub">
                  The bank has not confirmed yet. You will not be charged twice. We are checking with the bank and this page updates by itself.
                </p>
                <div className="form-actions">
                  <Button variant="secondary" loading={pay.isPending} onClick={() => pay.mutate(order.orderId)}>
                    Pay again
                  </Button>
                  <span className="muted">Paying again uses the same order.</span>
                </div>
              </div>
            ) : null}

            {shown === "declined" ? (
              <>
                <p className="state-sub">Nothing was charged for the declined attempt. You can try again with the same order.</p>
                <div className="form-actions">
                  <Button loading={pay.isPending} onClick={() => pay.mutate(order.orderId)}>
                    Try again
                  </Button>
                </div>
              </>
            ) : null}

            {shown === "waived" ? <p className="state-sub">Fee waived for your category. Nothing is due.</p> : null}
            {shown === "paid" ? <p className="state-sub">Your payment is recorded. Keep the order id below if you need to contact the help desk.</p> : null}

            {payErr ? (
              <Banner tone="danger" title="The payment request was not accepted." role="alert">
                <p>{payErr.detail}</p>
                {payErr.traceId ? (
                  <p>
                    Trace <MonoId value={payErr.traceId} label="Copy trace id" />
                  </p>
                ) : null}
              </Banner>
            ) : null}
          </section>

          <Panel title={shown === "paid" ? "Receipt" : "Order"}>
            <KeyValue
              columns={2}
              items={[
                { label: "Order id", value: <MonoId value={order.orderId} label="Copy order id" /> },
                { label: "Amount", value: rupees(order.amountPaise), mono: true },
                { label: "Order status", value: meta.look.label },
                { label: "Attempts", value: String(order.attempts.length), mono: true },
                ...(shown === "paid"
                  ? [
                      {
                        label: "Payment reference",
                        value: <MonoId value={order.attempts.find((a) => a.status === "succeeded")?.attemptId ?? order.orderId} label="Copy payment reference" />,
                      },
                      { label: "Recorded at", value: when(order.attempts.find((a) => a.status === "succeeded")?.createdAt) },
                    ]
                  : []),
              ]}
            />
          </Panel>

          {order.attempts.length ? (
            <TableWrap stack label="Payment attempts, scroll sideways if the table is wider than the screen">
              <table className="table table-stack">
                <caption>Payment attempts</caption>
                <thead>
                  <tr>
                    <th scope="col">Started</th>
                    <th scope="col">Attempt</th>
                    <th scope="col">Result</th>
                  </tr>
                </thead>
                <tbody>
                  {[...order.attempts]
                    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
                    .map((a) => (
                      <tr key={a.attemptId}>
                        <td data-label="Started" className="mono-cell">{when(a.createdAt)}</td>
                        <td data-label="Attempt" className="mono-cell">{a.attemptId}</td>
                        <td data-label="Result">
                          <StatusBadge look={ATTEMPT_LOOK[a.status]!} />
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </TableWrap>
          ) : null}
        </div>
      ) : null}
    </CandidatePage>
  );
}
