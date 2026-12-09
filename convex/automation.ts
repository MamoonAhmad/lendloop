import { v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "./_generated/server";
import { todayUtc } from "./lib/dates";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Approved loans past their end date that haven't had a successful reminder
 * today. Excluding already-reminded loans means a re-run of the whole n8n
 * workflow can't double-send.
 */
/**
 * The loans the reminder run should act on for `today`: approved, past their end date,
 * and with a borrower to remind. Both the run (overdueLoans) and the missed-run check
 * use this, so the check can't alarm about loans the run was never going to handle.
 */
async function eligibleOverdueLoans(ctx: QueryCtx, today: string) {
  const loans = await ctx.db
    .query("loans")
    .withIndex("by_status_endDate", (q) => q.eq("status", "approved").lt("endDate", today))
    .take(500);
  const eligible = [];
  for (const loan of loans) {
    const borrower = await ctx.db.get(loan.borrowerId);
    if (borrower) eligible.push({ loan, borrower });
  }
  return eligible;
}

/**
 * Approved loans past their end date that haven't had a successful reminder
 * today. Excluding already-reminded loans means a re-run of the whole n8n
 * workflow can't double-send.
 */
export const overdueLoans = internalQuery({
  args: { today: v.string() },
  handler: async (ctx, { today }) => {
    const result = [];
    for (const { loan, borrower } of await eligibleOverdueLoans(ctx, today)) {
      const idempotencyKey = `${loan._id}:${today}`;
      const existing = await ctx.db
        .query("reminders")
        .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", idempotencyKey))
        .unique();
      if (existing?.status === "sent") continue;
      result.push({
        loanId: loan._id,
        idempotencyKey,
        reminderDate: today,
        borrowerFirstName: borrower.name.split(" ")[0],
        borrowerEmail: borrower.email ?? null,
        toolName: loan.toolName,
        endDate: loan.endDate,
        daysOverdue: Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${loan.endDate}T00:00:00Z`)) / DAY_MS),
      });
    }
    return result;
  },
});

/**
 * Idempotent write-back keyed on `${loanId}:${reminderDate}`. A retry of a
 * successful write is a no-op; a retry after a failure upgrades it to sent.
 */
export const recordReminder = internalMutation({
  args: {
    loanId: v.string(),
    reminderDate: v.string(),
    idempotencyKey: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
  },
  handler: async (ctx, args) => {
    const loanId = ctx.db.normalizeId("loans", args.loanId);
    if (!loanId) return { ok: false as const, error: "unknown loan" };
    if (args.idempotencyKey !== `${loanId}:${args.reminderDate}`) {
      return { ok: false as const, error: "idempotency key does not match loan and date" };
    }
    const loan = await ctx.db.get(loanId);
    if (!loan) return { ok: false as const, error: "unknown loan" };

    const existing = await ctx.db
      .query("reminders")
      .withIndex("by_idempotencyKey", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();

    if (existing) {
      if (existing.status === "sent") return { ok: true as const, duplicate: true };
      await ctx.db.patch(existing._id, {
        status: args.status,
        attempts: existing.attempts + 1,
        updatedAt: Date.now(),
      });
      return { ok: true as const, duplicate: false };
    }
    await ctx.db.insert("reminders", {
      loanId,
      reminderDate: args.reminderDate,
      idempotencyKey: args.idempotencyKey,
      status: args.status,
      attempts: 1,
      updatedAt: Date.now(),
    });
    return { ok: true as const, duplicate: false };
  },
});

/**
 * Called by the n8n error workflow so failed runs show up in the admin view.
 * Idempotent per execution: n8n re-sends reports it couldn't deliver (e.g. while
 * Convex was unreachable), and a re-send must not create a second row.
 */
export const recordWorkflowError = internalMutation({
  args: {
    workflow: v.string(),
    message: v.string(),
    executionId: v.optional(v.string()),
    // `${instanceId}:${workflowId}:${executionId}` from n8n. Execution ids alone restart
    // when n8n's database is reset, so they can't identify a report on their own.
    reportKey: v.optional(v.string()),
  },
  handler: async (ctx, { workflow, message, executionId, reportKey }) => {
    const externalId = reportKey ? `n8n:${reportKey}` : undefined;
    if (externalId) {
      const existing = await ctx.db
        .query("automationEvents")
        .withIndex("by_externalId", (q) => q.eq("externalId", externalId))
        .first();
      if (existing) return { duplicate: true };
    }
    await ctx.db.insert("automationEvents", {
      kind: "workflow_error",
      trigger: workflow.slice(0, 100),
      status: "failed",
      attempts: 1,
      lastError: `${message}${executionId ? ` (execution ${executionId})` : ""}`.slice(0, 500),
      externalId,
      updatedAt: Date.now(),
    });
    return { duplicate: false };
  },
});

/**
 * Dead-man's switch for the daily reminder run (scheduled in crons.ts an hour after
 * n8n's 09:00 UTC trigger). If loans are overdue but no reminder outcome was written
 * back today, the run didn't happen or couldn't reach Convex: n8n down, network
 * failure, or the error workflow itself unable to report. Flag it in the admin view.
 */
export const checkReminderRun = internalMutation({
  args: { today: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const today = args.today ?? todayUtc();
    // A loan approved after today's 09:00 UTC run wasn't in that run, so it can't be
    // evidence the run was missed.
    const runAt = Date.parse(`${today}T09:00:00Z`);
    const expected = (await eligibleOverdueLoans(ctx, today)).filter(
      ({ loan }) => (loan.decidedAt ?? 0) <= runAt,
    );
    if (expected.length === 0) return { flagged: false, reason: "no overdue loans" };

    const reportedToday = await ctx.db
      .query("reminders")
      .withIndex("by_reminderDate", (q) => q.eq("reminderDate", today))
      .first();
    if (reportedToday) return { flagged: false, reason: "run reported" };

    const externalId = `missed-reminder-run:${today}`;
    const already = await ctx.db
      .query("automationEvents")
      .withIndex("by_externalId", (q) => q.eq("externalId", externalId))
      .first();
    if (already) return { flagged: false, reason: "already flagged" };

    await ctx.db.insert("automationEvents", {
      kind: "workflow_error",
      trigger: "LendLoop · Overdue reminders",
      status: "failed",
      attempts: 1,
      lastError: `No reminder results reached Convex for ${today} (expected after the 09:00 UTC run). Check n8n executions.`,
      externalId,
      updatedAt: Date.now(),
    });
    return { flagged: true, reason: "missed run" };
  },
});
