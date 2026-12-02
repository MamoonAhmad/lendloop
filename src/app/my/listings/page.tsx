"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import { api } from "@convex/_generated/api";
import type { Doc, Id } from "@convex/_generated/dataModel";
import { CATEGORIES, CONDITIONS, LIMITS, type Category, type Condition } from "@convex/lib/constants";
import { Empty, ErrorText, Loading, PageTitle, StatusBadge, useAction } from "@/components/ui";

type FormValues = { name: string; category: Category; condition: Condition; description: string };
const EMPTY: FormValues = { name: "", category: "power tools", condition: "good", description: "" };

function ToolForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial: FormValues;
  submitLabel: string;
  onSubmit: (values: FormValues) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState(initial);
  const { run, pending, error } = useAction(onSubmit);
  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => setValues((v) => ({ ...v, [key]: value }));

  return (
    <form
      className="space-y-3"
      onSubmit={async (e) => {
        e.preventDefault();
        if ((await run(values)) && !onCancel) setValues(EMPTY);
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <label className="sm:col-span-1">
          <span className="label">Name</span>
          <input className="input" value={values.name} maxLength={LIMITS.nameMax} onChange={(e) => set("name", e.target.value)} required />
        </label>
        <label>
          <span className="label">Category</span>
          <select className="input" value={values.category} onChange={(e) => set("category", e.target.value as Category)}>
            {CATEGORIES.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="label">Condition</span>
          <select className="input" value={values.condition} onChange={(e) => set("condition", e.target.value as Condition)}>
            {CONDITIONS.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="block">
        <span className="label">Short description</span>
        <textarea
          className="input"
          rows={2}
          maxLength={LIMITS.descriptionMax}
          value={values.description}
          onChange={(e) => set("description", e.target.value)}
          required
        />
      </label>
      <div className="flex gap-2">
        <button className="btn-primary" disabled={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      <ErrorText error={error} />
    </form>
  );
}

function Listing({ tool }: { tool: Doc<"tools"> & { availability: string } }) {
  const update = useMutation(api.tools.update);
  const remove = useMutation(api.tools.remove);
  const [editing, setEditing] = useState(false);
  const del = useAction(remove);

  if (editing) {
    return (
      <li className="card">
        <ToolForm
          initial={{ name: tool.name, category: tool.category, condition: tool.condition, description: tool.description }}
          submitLabel="Save changes"
          onSubmit={async (values) => {
            await update({ toolId: tool._id as Id<"tools">, ...values });
            setEditing(false);
          }}
          onCancel={() => setEditing(false)}
        />
      </li>
    );
  }
  return (
    <li className="card">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="font-medium">{tool.name}</h3>
          <p className="text-xs text-stone-500">
            {tool.category} · {tool.condition}
          </p>
        </div>
        <StatusBadge status={tool.availability} />
      </div>
      <p className="mt-2 text-sm text-stone-700">{tool.description}</p>
      <div className="mt-3 flex gap-2">
        <button className="btn" onClick={() => setEditing(true)}>
          Edit
        </button>
        <button
          className="btn-danger"
          disabled={del.pending}
          onClick={() => {
            if (confirm(`Delete "${tool.name}"? Pending requests will be cancelled.`)) void del.run({ toolId: tool._id });
          }}
        >
          Delete
        </button>
      </div>
      <ErrorText error={del.error} />
    </li>
  );
}

export default function MyListingsPage() {
  const tools = useQuery(api.tools.myListings);
  const create = useMutation(api.tools.create);

  return (
    <div className="space-y-8">
      <PageTitle title="My listings" subtitle="Tools you're willing to lend." />
      <section className="card">
        <h2 className="mb-3 font-medium">List a tool</h2>
        <ToolForm initial={EMPTY} submitLabel="List tool" onSubmit={(values) => create(values)} />
      </section>
      <section>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>You haven&apos;t listed anything yet.</Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {tools.map((t) => (
              <Listing key={t._id} tool={t} />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
