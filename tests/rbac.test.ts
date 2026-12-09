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
  const report = {
    workflow: "LendLoop · Overdue reminders",
    message: "ECONNREFUSED",
    executionId: "42",
    reportKey: "instance-a:LendLoopRemindWf:42",
  };
  const workflowErrors = (t: Awaited<ReturnType<typeof setup>>["t"]) =>
    t.run((ctx) => ctx.db.query("automationEvents").withIndex("by_kind", (q) => q.eq("kind", "workflow_error")).collect());

  it("records a re-sent report only once", async () => {
    const { t } = await setup();
    expect(await t.mutation(internal.automation.recordWorkflowError, report)).toEqual({ duplicate: false });
    expect(await t.mutation(internal.automation.recordWorkflowError, report)).toEqual({ duplicate: true });
    expect(await workflowErrors(t)).toHaveLength(1);
  });

  it("keeps reports from another n8n instance even when the execution id repeats", async () => {
    const { t } = await setup();
    await t.mutation(internal.automation.recordWorkflowError, report);
    // e.g. n8n's database was reset and execution ids started again from 1
    await t.mutation(internal.automation.recordWorkflowError, { ...report, reportKey: "instance-b:LendLoopRemindWf:42" });
    expect(await workflowErrors(t)).toHaveLength(2);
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

describe("missed reminder run check: eligibility", () => {
  it("ignores overdue loans the run would skip (borrower gone, or approved after the run)", async () => {
    const { t, alice, bob, carol, toolId } = await setup();
    const goneLoan = await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(1) });
    await alice.mutation(api.loans.decide, { loanId: goneLoan, decision: "approved" });
    const bobRow = await t.run((ctx) => ctx.db.query("users").filter((q) => q.eq(q.field("email"), "bob@example.com")).unique());
    await t.run((ctx) => ctx.db.delete(bobRow!._id));

    const lateLoan = await carol.mutation(api.loans.request, { toolId, startDate: day(3), endDate: day(3) });
    await alice.mutation(api.loans.decide, { loanId: lateLoan, decision: "approved" });
    const today = day(5);
    // approved at 09:30 UTC on the day being checked, after that day's run
    await t.run((ctx) => ctx.db.patch(lateLoan, { decidedAt: Date.parse(`${today}T09:30:00Z`) }));

    expect(await t.mutation(internal.automation.checkReminderRun, { today })).toEqual({
      flagged: false,
      reason: "no overdue loans",
    });
  });
});

describe("notification retry", () => {
  async function failedNotification(fields: Record<string, unknown> = {}) {
    const ctx = await setup();
    const loanId = await ctx.bob.mutation(api.loans.request, { toolId: ctx.toolId, startDate: day(1), endDate: day(2) });
    const [event] = await ctx.t.run((c) => c.db.query("automationEvents").collect());
    await ctx.t.run((c) =>
      c.db.patch(event._id, {
        status: "failed",
        attempts: 5,
        lastError: "Connection refused",
        failureKind: "transient",
        ...fields,
      }),
    );
    return { ...ctx, loanId, eventId: event._id };
  }

  it("lets the lender and borrower re-queue a transient failure, keeping its history", async () => {
    const { t, alice, bob, eventId } = await failedNotification();
    await alice.mutation(api.notify.retry, { eventId });
    expect(await t.run((c) => c.db.get(eventId))).toMatchObject({
      status: "pending",
      attempts: 5,
      retryBase: 5,
      manualRetries: 1,
      lastError: "Connection refused",
    });

    await t.run((c) => c.db.patch(eventId, { status: "failed" }));
    await bob.mutation(api.notify.retry, { eventId });
    expect((await t.run((c) => c.db.get(eventId)))?.manualRetries).toBe(2);
  });

  it("gives a retried notification a fresh round of automatic attempts", async () => {
    const { t, alice, eventId } = await failedNotification();
    await alice.mutation(api.notify.retry, { eventId });
    await t.mutation(internal.notify.recordAttempt, { eventId, outcome: "retry", error: "still down" });
    expect(await t.run((c) => c.db.get(eventId))).toMatchObject({ status: "pending", attempts: 6 });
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

  it("refuses permanent failures, which would fail the same way again", async () => {
    const { alice, eventId } = await failedNotification({ failureKind: "permanent", lastError: "n8n responded 401" });
    await expect(alice.mutation(api.notify.retry, { eventId })).rejects.toThrow(/won't fix itself/);
  });

  it("stops after the manual retry limit", async () => {
    const { alice, eventId } = await failedNotification({ manualRetries: 3 });
    await expect(alice.mutation(api.notify.retry, { eventId })).rejects.toThrow(/limit/);
  });

  it("refuses to send a notification the loan has moved past", async () => {
    // The "requested" notification failed, then the borrower withdrew the request.
    const { bob, loanId, eventId } = await failedNotification();
    await bob.mutation(api.loans.cancel, { loanId });
    await expect(bob.mutation(api.notify.retry, { eventId })).rejects.toThrow(/out of date/);
  });

  it("hides Retry on the loan card when the server would refuse it", async () => {
    const { alice, eventId } = await failedNotification({ failureKind: "permanent" });
    const [loan] = await alice.query(api.loans.incoming, {});
    expect(loan.activity.find((a) => a.retryEventId === eventId)).toBeUndefined();
  });
});

describe("notification delivery", () => {
  it("records a missing recipient email as a permanent failure instead of sending", async () => {
    const t = convexTest(schema, modules);
    const noEmail = t.withIdentity({ subject: "clerk|phone-only", name: "Pat Phone" });
    const bob = t.withIdentity(BOB);
    await noEmail.mutation(api.users.syncMe, {});
    await bob.mutation(api.users.syncMe, {});
    const toolId = await noEmail.mutation(api.tools.create, {
      name: "Drill",
      category: "power tools",
      condition: "good",
      description: "18V",
    });
    await bob.mutation(api.loans.request, { toolId, startDate: day(1), endDate: day(2) });
    const [event] = await t.run((c) => c.db.query("automationEvents").collect());

    await t.action(internal.notify.dispatch, { eventId: event._id });
    expect(await t.run((c) => c.db.get(event._id))).toMatchObject({
      status: "failed",
      failureKind: "permanent",
      lastError: "Recipient has no email address on file",
    });
  });
});
