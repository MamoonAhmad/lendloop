import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type QueryCtx } from "./_generated/server";
import { getViewer, requireAdmin, requireUser } from "./lib/auth";
import { rangesOverlap, todayUtc, validateLoanRange } from "./lib/dates";
import { enqueueLoanNotification, retryBlocker } from "./notify";

async function activityFor(ctx: QueryCtx, loan: Doc<"loans">) {
  const loanId = loan._id;
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .order("desc")
    .take(5);
  const reminders = await ctx.db
    .query("reminders")
    .withIndex("by_loan", (q) => q.eq("loanId", loanId))
    .order("desc")
    .take(5);
  return [
    ...events.map((e) => ({
      label:
        e.kind === "loan_notification"
          ? `Notification (${e.trigger ?? "update"}) ${e.status}`
          : e.kind === "workflow_error"
            ? "Automation error"
            : `Reminder ${e.status}`,
      status: e.status,
      at: e.updatedAt,
      retryEventId: e.kind === "loan_notification" && retryBlocker(e, loan) === null ? e._id : undefined,
    })),
    ...reminders.map((r) => ({
      label: r.status === "sent" ? "Overdue reminder sent" : "Overdue reminder failed",
      status: r.status === "sent" ? ("delivered" as const) : ("failed" as const),
      at: r.updatedAt,
      retryEventId: undefined,
    })),
  ]
    .sort((a, b) => b.at - a.at)
    .slice(0, 5);
}

async function present(ctx: QueryCtx, loan: Doc<"loans">, viewerId: Id<"users">) {
  const [lender, borrower] = await Promise.all([ctx.db.get(loan.lenderId), ctx.db.get(loan.borrowerId)]);
  return {
    _id: loan._id,
    toolName: loan.toolName,
    startDate: loan.startDate,
    endDate: loan.endDate,
    status: loan.status,
    overdue: loan.status === "approved" && loan.endDate < todayUtc(),
    lenderFirstName: lender?.name.split(" ")[0] ?? "Neighbor",
    borrowerFirstName: borrower?.name.split(" ")[0] ?? "Neighbor",
    isLender: loan.lenderId === viewerId,
    isBorrower: loan.borrowerId === viewerId,
    activity: await activityFor(ctx, loan),
  };
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const viewer = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) throw new ConvexError("Tool not found.");
    if (tool.ownerId === viewer._id) throw new ConvexError("You can't borrow your own tool.");
    validateLoanRange(startDate, endDate);

    const approved = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
      .collect();
    if (approved.some((l) => rangesOverlap(l.startDate, l.endDate, startDate, endDate))) {
      throw new ConvexError("That tool is already booked for some of those dates.");
    }
    const pending = await ctx.db
      .query("loans")
      .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "requested"))
      .collect();
    if (pending.some((l) => l.borrowerId === viewer._id)) {
      throw new ConvexError("You already have a pending request for this tool.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      toolName: tool.name,
      lenderId: tool.ownerId,
      borrowerId: viewer._id,
      startDate,
      endDate,
      status: "requested",
    });
    await enqueueLoanNotification(ctx, loanId, "requested");
    return loanId;
  },
});

/** Lender-only transitions on a requested loan. */
export const decide = mutation({
  args: { loanId: v.id("loans"), decision: v.union(v.literal("approved"), v.literal("declined")) },
  handler: async (ctx, { loanId, decision }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || loan.lenderId !== viewer._id) throw new ConvexError("Request not found.");
    if (loan.status !== "requested") throw new ConvexError(`This request is already ${loan.status}.`);

    if (decision === "approved") {
      const approved = await ctx.db
        .query("loans")
        .withIndex("by_tool_status", (q) => q.eq("toolId", loan.toolId).eq("status", "approved"))
        .collect();
      if (approved.some((l) => rangesOverlap(l.startDate, l.endDate, loan.startDate, loan.endDate))) {
        throw new ConvexError("Those dates overlap a loan you already approved.");
      }
    }
    await ctx.db.patch(loanId, { status: decision, decidedAt: Date.now() });
    await enqueueLoanNotification(ctx, loanId, decision);
  },
});

/** Borrower withdraws their own pending request. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || loan.borrowerId !== viewer._id) throw new ConvexError("Request not found.");
    if (loan.status !== "requested") throw new ConvexError("Only pending requests can be cancelled.");
    await ctx.db.patch(loanId, { status: "cancelled", decidedAt: Date.now() });
    await enqueueLoanNotification(ctx, loanId, "cancelled");
  },
});

/** Lender confirms the tool came back. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan || loan.lenderId !== viewer._id) throw new ConvexError("Loan not found.");
    if (loan.status !== "approved") throw new ConvexError("Only approved loans can be returned.");
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await enqueueLoanNotification(ctx, loanId, "returned");
  },
});

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", viewer._id))
      .order("desc")
      .collect();
    return await Promise.all(loans.map((l) => present(ctx, l, viewer._id)));
  },
});

export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return [];
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lender", (q) => q.eq("lenderId", viewer._id))
      .order("desc")
      .collect();
    return await Promise.all(loans.map((l) => present(ctx, l, viewer._id)));
  },
});

export const adminAll = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireAdmin(ctx);
    const loans = await ctx.db.query("loans").order("desc").take(500);
    return await Promise.all(loans.map((l) => present(ctx, l, viewer._id)));
  },
});

export const adminAutomationFailures = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const events = await ctx.db.query("automationEvents").order("desc").take(200);
    const failed = events.filter((e) => e.status === "failed").slice(0, 50);
    return await Promise.all(
      failed.map(async (e) => ({
        _id: e._id,
        kind: e.kind,
        trigger: e.trigger,
        attempts: e.attempts,
        lastError: e.lastError,
        failureKind: e.failureKind,
        at: e.updatedAt,
        retryable:
          e.kind === "loan_notification" && retryBlocker(e, e.loanId ? await ctx.db.get(e.loanId) : null) === null,
      })),
    );
  },
});
