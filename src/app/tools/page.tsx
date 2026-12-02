"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { CATEGORIES, type Category } from "@convex/lib/constants";
import { Empty, ErrorText, Loading, PageTitle, StatusBadge, useAction } from "@/components/ui";

function today() {
  return new Date().toISOString().slice(0, 10);
}

function RequestForm({ toolId, onDone }: { toolId: Id<"tools">; onDone: () => void }) {
  const requestLoan = useMutation(api.loans.request);
  const [startDate, setStartDate] = useState(today());
  const [endDate, setEndDate] = useState(today());
  const { run, pending, error } = useAction(requestLoan);

  return (
    <form
      className="mt-3 space-y-2 border-t border-stone-100 pt-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if (await run({ toolId, startDate, endDate })) onDone();
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <label>
          <span className="label">From</span>
          <input type="date" className="input" min={today()} value={startDate} onChange={(e) => setStartDate(e.target.value)} required />
        </label>
        <label>
          <span className="label">To</span>
          <input type="date" className="input" min={startDate} value={endDate} onChange={(e) => setEndDate(e.target.value)} required />
        </label>
      </div>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending}>
          {pending ? "Sending…" : "Send request"}
        </button>
        <button type="button" className="btn" onClick={onDone}>
          Cancel
        </button>
      </div>
      <ErrorText error={error} />
    </form>
  );
}

export default function ToolsPage() {
  const [category, setCategory] = useState<Category | "">("");
  const tools = useQuery(api.tools.list, category ? { category } : {});
  const [requesting, setRequesting] = useState<Id<"tools"> | null>(null);
  const [sent, setSent] = useState<Id<"tools"> | null>(null);

  return (
    <div>
      <PageTitle title="Browse tools" subtitle="Request a tool for the dates you need. The owner approves or declines." />

      <div className="mb-5 flex flex-wrap gap-2">
        {(["", ...CATEGORIES] as const).map((c) => (
          <button
            key={c || "all"}
            onClick={() => setCategory(c)}
            className={`badge border px-3 py-1 ${category === c ? "border-emerald-700 bg-emerald-700 text-white" : "border-stone-300 bg-white text-stone-700"}`}
          >
            {c || "all"}
          </button>
        ))}
      </div>

      {tools === undefined ? (
        <Loading />
      ) : tools.length === 0 ? (
        <Empty>No tools in this category yet.</Empty>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2">
          {tools.map((t) => (
            <li key={t._id} className="card">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="font-medium">{t.name}</h3>
                  <p className="text-xs text-stone-500">
                    {t.category} · {t.condition} · lent by {t.isMine ? "you" : t.ownerFirstName}
                    {t.ownerTrusted && <span className="ml-1 text-emerald-700">✓ Trusted Lender</span>}
                  </p>
                </div>
                <StatusBadge status={t.availability} />
              </div>
              <p className="mt-2 text-sm text-stone-700">{t.description}</p>
              {!t.isMine && requesting !== t._id && (
                <div className="mt-3 flex items-center gap-3">
                  <button className="btn" onClick={() => setRequesting(t._id)}>
                    Request to borrow
                  </button>
                  {sent === t._id && <span className="text-sm text-emerald-700">Request sent</span>}
                </div>
              )}
              {requesting === t._id && (
                <RequestForm
                  toolId={t._id}
                  onDone={() => {
                    setSent(t._id);
                    setRequesting(null);
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
