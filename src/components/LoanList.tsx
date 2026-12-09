"use client";

import { useMutation } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { Empty, ErrorText, Loading, StatusBadge, timeAgo, useAction } from "./ui";

type Loan = FunctionReturnType<typeof api.loans.myRequests>[number];

export function RetryButton({ eventId }: { eventId: Id<"automationEvents"> }) {
  const retry = useAction(useMutation(api.notify.retry));
  return (
    <>
      <button className="ml-2 underline hover:no-underline disabled:opacity-50" disabled={retry.pending} onClick={() => retry.run({ eventId })}>
        {retry.pending ? "Retrying…" : "Retry"}
      </button>
      {retry.error && <span className="ml-2">{retry.error}</span>}
    </>
  );
}

function LoanActions({ loan }: { loan: Loan }) {
  const decide = useAction(useMutation(api.loans.decide));
  const cancel = useAction(useMutation(api.loans.cancel));
  const returned = useAction(useMutation(api.loans.markReturned));
  const error = decide.error ?? cancel.error ?? returned.error;

  return (
    <>
      <div className="mt-3 flex flex-wrap gap-2">
        {loan.isLender && loan.status === "requested" && (
          <>
            <button className="btn-primary" disabled={decide.pending} onClick={() => decide.run({ loanId: loan._id, decision: "approved" })}>
              Approve
            </button>
            <button className="btn" disabled={decide.pending} onClick={() => decide.run({ loanId: loan._id, decision: "declined" })}>
              Decline
            </button>
          </>
        )}
        {loan.isLender && loan.status === "approved" && (
          <button className="btn" disabled={returned.pending} onClick={() => returned.run({ loanId: loan._id })}>
            Mark returned
          </button>
        )}
        {loan.isBorrower && loan.status === "requested" && (
          <button className="btn" disabled={cancel.pending} onClick={() => cancel.run({ loanId: loan._id })}>
            Cancel request
          </button>
        )}
      </div>
      <ErrorText error={error} />
    </>
  );
}

export function LoanList({ loans, empty, perspective }: { loans: Loan[] | undefined; empty: string; perspective: "borrower" | "lender" | "admin" }) {
  if (loans === undefined) return <Loading />;
  if (loans.length === 0) return <Empty>{empty}</Empty>;

  return (
    <ul className="space-y-3">
      {loans.map((loan) => (
        <li key={loan._id} className="card">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-medium">{loan.toolName}</h3>
              <p className="text-xs text-stone-500">
                {loan.startDate} → {loan.endDate} ·{" "}
                {perspective === "borrower"
                  ? `from ${loan.lenderFirstName}`
                  : perspective === "lender"
                    ? `requested by ${loan.borrowerFirstName}`
                    : `${loan.borrowerFirstName} borrowing from ${loan.lenderFirstName}`}
              </p>
            </div>
            <div className="flex gap-1">
              <StatusBadge status={loan.status} />
              {loan.overdue && <StatusBadge status="overdue" />}
            </div>
          </div>
          {perspective !== "admin" && <LoanActions loan={loan} />}
          {loan.activity.length > 0 && (
            <ul className="mt-3 space-y-0.5 border-t border-stone-100 pt-2 text-xs text-stone-500">
              {loan.activity.map((a, i) => (
                <li key={i} className={a.status === "failed" ? "text-red-700" : undefined}>
                  {a.label} · {timeAgo(a.at)}
                  {a.retryEventId && <RetryButton eventId={a.retryEventId} />}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}
