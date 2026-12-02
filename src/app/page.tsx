"use client";

import { Show, SignInButton } from "@clerk/nextjs";
import { useQuery } from "convex/react";
import Link from "next/link";
import { api } from "@convex/_generated/api";
import { Empty, Loading } from "@/components/ui";

export default function HomePage() {
  const tools = useQuery(api.tools.listPublic);

  return (
    <div className="space-y-10">
      <section className="py-8 text-center">
        <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">
          Lend<span className="text-emerald-700">Loop</span>
        </h1>
        <p className="mt-3 text-lg text-stone-600">Borrow what you need. Lend what you don&apos;t.</p>
        <div className="mt-6">
          <Show when="signed-out">
            <SignInButton mode="modal">
              <button className="btn-primary px-5 py-2 text-base">Sign in to lend or borrow</button>
            </SignInButton>
          </Show>
          <Show when="signed-in">
            <Link href="/tools" className="btn-primary px-5 py-2 text-base">
              Browse tools
            </Link>
          </Show>
        </div>
      </section>

      <section>
        <h2 className="mb-3 text-sm font-medium uppercase tracking-wide text-stone-500">Available now</h2>
        {tools === undefined ? (
          <Loading />
        ) : tools.length === 0 ? (
          <Empty>No tools listed yet. Be the first to lend one.</Empty>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {tools.map((t) => (
              <li key={t._id} className="card flex items-center justify-between">
                <span className="font-medium">{t.name}</span>
                <span className="text-xs text-stone-500">{t.category}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
