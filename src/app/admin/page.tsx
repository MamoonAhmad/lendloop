"use client";

import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import { LoanList, RetryButton } from "@/components/LoanList";
import { Empty, ErrorText, Loading, PageTitle, timeAgo, useAction } from "@/components/ui";

function Users() {
  const users = useQuery(api.users.adminListUsers);
  const setTrusted = useAction(useMutation(api.users.adminSetTrustedLender));
  if (users === undefined) return <Loading />;
  return (
    <div className="card overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-left text-xs uppercase text-stone-500">
          <tr>
            <th className="pb-2">Name</th>
            <th className="pb-2">Email</th>
            <th className="pb-2">Role</th>
            <th className="pb-2">Trusted Lender</th>
          </tr>
        </thead>
        <tbody>
          {users.map((u) => (
            <tr key={u._id} className="border-t border-stone-100">
              <td className="py-2">{u.name}</td>
              <td className="py-2 text-stone-600">{u.email ?? "—"}</td>
              <td className="py-2">{u.role}</td>
              <td className="py-2">
                <input
                  type="checkbox"
                  checked={u.trustedLender}
                  disabled={setTrusted.pending}
                  onChange={(e) => setTrusted.run({ userId: u._id, trusted: e.target.checked })}
                  aria-label={`Mark ${u.name} as Trusted Lender`}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ErrorText error={setTrusted.error} />
    </div>
  );
}

function Listings() {
  const tools = useQuery(api.tools.list, {});
  const remove = useAction(useMutation(api.tools.adminRemove));
  if (tools === undefined) return <Loading />;
  if (tools.length === 0) return <Empty>No listings.</Empty>;
  return (
    <div className="card">
      <ul className="divide-y divide-stone-100">
        {tools.map((t) => (
          <li key={t._id} className="flex items-center justify-between py-2 text-sm">
            <span>
              {t.name} <span className="text-stone-500">· {t.category} · {t.ownerFirstName}</span>
            </span>
            <button
              className="btn-danger"
              disabled={remove.pending}
              onClick={() => {
                if (confirm(`Remove "${t.name}"? Active loans and requests will be cancelled.`)) void remove.run({ toolId: t._id });
              }}
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      <ErrorText error={remove.error} />
    </div>
  );
}

function AutomationFailures() {
  const failures = useQuery(api.loans.adminAutomationFailures);
  if (failures === undefined) return <Loading />;
  if (failures.length === 0) return <Empty>No failed automation runs.</Empty>;
  return (
    <ul className="card space-y-1 text-sm">
      {failures.map((f) => (
        <li key={f._id} className="text-red-700">
          {f.kind}
          {f.trigger ? ` (${f.trigger})` : ""} · {f.lastError ?? "unknown error"} · {f.attempts} attempt(s) · {timeAgo(f.at)}
          {f.retryable && <RetryButton eventId={f._id} />}
        </li>
      ))}
    </ul>
  );
}

export default function AdminPage() {
  const me = useQuery(api.users.me);
  const loans = useQuery(api.loans.adminAll, me?.role === "admin" ? {} : "skip");

  if (me === undefined) return <Loading />;
  if (me?.role !== "admin") return <Empty>Admins only.</Empty>;

  return (
    <div className="space-y-8">
      <PageTitle title="Admin" subtitle="Moderate listings, review loans, and mark Trusted Lenders." />
      <section>
        <h2 className="mb-2 font-medium">Users</h2>
        <Users />
      </section>
      <section>
        <h2 className="mb-2 font-medium">All listings</h2>
        <Listings />
      </section>
      <section>
        <h2 className="mb-2 font-medium">Automation failures</h2>
        <AutomationFailures />
      </section>
      <section>
        <h2 className="mb-2 font-medium">All loans</h2>
        <LoanList loans={loans} perspective="admin" empty="No loans yet." />
      </section>
    </div>
  );
}
