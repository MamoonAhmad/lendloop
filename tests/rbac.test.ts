import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import schema from "../convex/schema";

// Every rule here is enforced inside Convex functions; these tests call the
// functions directly, bypassing the UI entirely.

const modules = import.meta.glob("../convex/**/*.*s");

const ALICE = { subject: "clerk|alice", email: "alice@example.com", name: "Alice Owner" };
const BOB = { subject: "clerk|bob", email: "bob@example.com", name: "Bob Borrower" };
const CAROL = { subject: "clerk|carol", email: "carol@example.com", name: "Carol Other" };
const ADMIN = { subject: "clerk|admin", email: "admin@example.com", name: "Ada Admin" };

function day(offset: number) {
  return new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
}

async function setup() {
  const t = convexTest(schema, modules);
  const alice = t.withIdentity(ALICE);
  const bob = t.withIdentity(BOB);
  const carol = t.withIdentity(CAROL);
  const admin = t.withIdentity(ADMIN);
  for (const u of [alice, bob, carol, admin]) await u.mutation(api.users.syncMe, {});
  const toolId = await alice.mutation(api.tools.create, {
    name: "Ladder",
    category: "hand tools",
    condition: "good",
    description: "3 m aluminium ladder",
  });
  return { t, alice, bob, carol, admin, toolId };
}

beforeEach(() => {
  // Keeps scheduled n8n dispatches from running during tests.
  vi.useFakeTimers();
  vi.stubEnv("ADMIN_EMAILS", "admin@example.com");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("roles", () => {
  it("derives admin from server config, not client input", async () => {
    const { alice, admin } = await setup();
    expect((await admin.query(api.users.me, {}))?.role).toBe("admin");
    expect((await alice.query(api.users.me, {}))?.role).toBe("user");
  });

  it("blocks signed-out callers from every write", async () => {
    const { t, toolId } = await setup();
    await expect(
      t.mutation(api.tools.create, { name: "x", category: "garden", condition: "good", description: "y" }),
    ).rejects.toThrow(/signed in/);
    await expect(t.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) })).rejects.toThrow(/signed in/);
  });

  it("blocks non-admins from admin functions", async () => {
    const { bob, toolId } = await setup();
    const bobId = (await bob.query(api.users.me, {}))!._id;
    await expect(bob.mutation(api.tools.adminRemove, { toolId })).rejects.toThrow(/Admins only/);
    await expect(bob.mutation(api.users.adminSetTrustedLender, { userId: bobId, trusted: true })).rejects.toThrow(/Admins only/);
    await expect(bob.query(api.loans.adminAll, {})).rejects.toThrow(/Admins only/);
  });

  it("lets admins remove any listing and mark Trusted Lenders", async () => {
    const { alice, admin, toolId } = await setup();
    const aliceId = (await alice.query(api.users.me, {}))!._id;
    await admin.mutation(api.users.adminSetTrustedLender, { userId: aliceId, trusted: true });
    expect((await alice.query(api.users.me, {}))?.trustedLender).toBe(true);
    await admin.mutation(api.tools.adminRemove, { toolId });
    expect(await alice.query(api.tools.myListings, {})).toHaveLength(0);
  });
});

describe("listings", () => {
  it("only lets the owner edit or delete a listing", async () => {
    const { bob, admin, toolId } = await setup();
    const edit = { toolId, name: "Mine now", category: "garden" as const, condition: "worn" as const, description: "x" };
    await expect(bob.mutation(api.tools.update, edit)).rejects.toThrow(/not found/);
    await expect(bob.mutation(api.tools.remove, { toolId })).rejects.toThrow(/not found/);
    // Admins moderate by removing, not by editing someone's listing.
    await expect(admin.mutation(api.tools.update, edit)).rejects.toThrow(/not found/);
  });

  it("exposes only name and category publicly", async () => {
    const { t } = await setup();
    const tools = await t.query(api.tools.listPublic, {});
    expect(tools).toHaveLength(1);
    expect(Object.keys(tools[0]).sort()).toEqual(["_id", "category", "name"]);
  });
});

describe("loans", () => {
  it("rejects borrowing your own tool", async () => {
    const { alice, toolId } = await setup();
    await expect(alice.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) })).rejects.toThrow(
      /your own tool/,
    );
  });

  it("only lets the lender approve, decline or mark returned", async () => {
    const { alice, bob, carol, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });

    await expect(bob.mutation(api.loans.decide, { loanId, decision: "approved" })).rejects.toThrow(/not found/);
    await expect(carol.mutation(api.loans.decide, { loanId, decision: "approved" })).rejects.toThrow(/not found/);
    await alice.mutation(api.loans.decide, { loanId, decision: "approved" });

    await expect(bob.mutation(api.loans.markReturned, { loanId })).rejects.toThrow(/not found/);
    await alice.mutation(api.loans.markReturned, { loanId });
    expect((await bob.query(api.loans.myRequests, {}))[0].status).toBe("returned");
  });

  it("only lets the borrower cancel their own pending request", async () => {
    const { alice, bob, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await expect(alice.mutation(api.loans.cancel, { loanId })).rejects.toThrow(/not found/);
    await bob.mutation(api.loans.cancel, { loanId });
  });

  it("refuses to approve overlapping loans", async () => {
    const { alice, bob, carol, toolId } = await setup();
    const first = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(3) });
    const second = await carol.mutation(api.loans.request, { toolId, startDate: day(2), endDate: day(4) });
    await alice.mutation(api.loans.decide, { loanId: first, decision: "approved" });
    await expect(alice.mutation(api.loans.decide, { loanId: second, decision: "approved" })).rejects.toThrow(/overlap/);
  });

  it("queues a notification in the same transaction as the change", async () => {
    const { t, bob, toolId } = await setup();
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    const events = await t.run((ctx) => ctx.db.query("automationEvents").collect());
    expect(events).toMatchObject([{ kind: "loan_notification", trigger: "requested", status: "pending" }]);
  });
});

describe("reminder write-back", () => {
  it("is idempotent on retries", async () => {
    const { t, alice, bob, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    await alice.mutation(api.loans.decide, { loanId, decision: "approved" });
    const args = { loanId, reminderDate: day(0), idempotencyKey: `${loanId}:${day(0)}`, status: "sent" as const };

    expect(await t.mutation(internal.automation.recordReminder, args)).toEqual({ ok: true, duplicate: false });
    expect(await t.mutation(internal.automation.recordReminder, args)).toEqual({ ok: true, duplicate: true });
    expect(await t.run((ctx) => ctx.db.query("reminders").collect())).toHaveLength(1);
  });

  it("rejects a key that doesn't match the loan and date", async () => {
    const { t, bob, toolId } = await setup();
    const loanId = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    const result = await t.mutation(internal.automation.recordReminder, {
      loanId,
      reminderDate: day(0),
      idempotencyKey: `someone-else:${day(0)}`,
      status: "sent",
    });
    expect(result.ok).toBe(false);
  });
});

describe("workflow error reports", () => {
  it("records a re-sent report for the same n8n execution only once", async () => {
    const { t } = await setup();
    const report = { workflow: "LendLoop · Overdue reminders", message: "ECONNREFUSED", executionId: "42" };
    expect(await t.mutation(internal.automation.recordWorkflowError, report)).toEqual({ duplicate: false });
    expect(await t.mutation(internal.automation.recordWorkflowError, report)).toEqual({ duplicate: true });
    const errors = await t.run((ctx) =>
      ctx.db.query("automationEvents").withIndex("by_kind", (q) => q.eq("kind", "workflow_error")).collect(),
    );
    expect(errors).toHaveLength(1);
  });
});

describe("missed reminder run check", () => {
  async function overdueLoan() {
    const ctx = await setup();
    const loanId = await ctx.bob.mutation(api.loans.request, { toolId: ctx.toolId, startDate: day(1), endDate: day(2) });
    await ctx.alice.mutation(api.loans.decide, { loanId, decision: "approved" });
    return { ...ctx, loanId, today: day(5) }; // checked three days after the loan was due back
  }

  it("flags a day with overdue loans and no reminder results, once", async () => {
    const { t, today } = await overdueLoan();
    expect((await t.mutation(internal.automation.checkReminderRun, { today })).flagged).toBe(true);
    expect((await t.mutation(internal.automation.checkReminderRun, { today })).flagged).toBe(false);
    const failures = await t.run((ctx) =>
      ctx.db.query("automationEvents").withIndex("by_kind", (q) => q.eq("kind", "workflow_error")).collect(),
    );
    expect(failures).toHaveLength(1);
    expect(failures[0].lastError).toContain(today);
  });

  it("stays quiet when the run wrote results back", async () => {
    const { t, loanId, today } = await overdueLoan();
    await t.mutation(internal.automation.recordReminder, {
      loanId,
      reminderDate: today,
      idempotencyKey: `${loanId}:${today}`,
      status: "failed", // even a failed send proves the run happened and reached Convex
    });
    expect(await t.mutation(internal.automation.checkReminderRun, { today })).toEqual({
      flagged: false,
      reason: "run reported",
    });
  });

  it("stays quiet when nothing is overdue", async () => {
    const { t } = await setup();
    expect((await t.mutation(internal.automation.checkReminderRun, { today: day(5) })).flagged).toBe(false);
  });
});

describe("notification retry", () => {
  async function failedNotification() {
    const ctx = await setup();
    await ctx.bob.mutation(api.loans.request, { toolId: ctx.toolId, startDate: day(1), endDate: day(2) });
    const [event] = await ctx.t.run((c) => c.db.query("automationEvents").collect());
    await ctx.t.run((c) => c.db.patch(event._id, { status: "failed", attempts: 5, lastError: "Connection refused" }));
    return { ...ctx, eventId: event._id };
  }

  it("lets the loan's lender and borrower re-queue a failed notification", async () => {
    const { t, alice, bob, eventId } = await failedNotification();
    await alice.mutation(api.notify.retry, { eventId });
    let event = await t.run((c) => c.db.get(eventId));
    expect(event).toMatchObject({ status: "pending", attempts: 0 });
    expect(event?.lastError).toBeUndefined();

    await t.run((c) => c.db.patch(eventId, { status: "failed" }));
    await bob.mutation(api.notify.retry, { eventId });
    event = await t.run((c) => c.db.get(eventId));
    expect(event?.status).toBe("pending");
  });

  it("lets admins retry, and hides the notification from anyone else", async () => {
    const { admin, carol, eventId } = await failedNotification();
    await expect(carol.mutation(api.notify.retry, { eventId })).rejects.toThrow(/not found/);
    await admin.mutation(api.notify.retry, { eventId });
  });

  it("refuses to retry a notification that hasn't failed", async () => {
    const { alice, eventId } = await failedNotification();
    await alice.mutation(api.notify.retry, { eventId });
    await expect(alice.mutation(api.notify.retry, { eventId })).rejects.toThrow(/Only a failed/);
  });
});
