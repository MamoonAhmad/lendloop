import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ConvexError } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, type MutationCtx } from "./_generated/server";
import { getViewer } from "./lib/auth";
import { NOTIFY_MAX_ATTEMPTS } from "./lib/constants";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest } from "./lib/hmac";

// Outbox pattern: the mutation that changes a loan also writes a pending event
// in the same transaction, then schedules delivery. A crash between the two
// can't lose a notification, and every attempt is visible in the app.

// "cancelled" = the borrower withdrew; "tool_removed" = the listing was deleted.
export type LoanTrigger = "requested" | "approved" | "declined" | "cancelled" | "returned" | "tool_removed";

export async function enqueueLoanNotification(ctx: MutationCtx, loanId: Id<"loans">, trigger: LoanTrigger) {
  const eventId = await ctx.db.insert("automationEvents", {
    loanId,
    kind: "loan_notification",
    trigger,
    status: "pending",
    attempts: 0,
    updatedAt: Date.now(),
  });
  await ctx.scheduler.runAfter(0, internal.notify.dispatch, { eventId });
}

/**
 * Builds the smallest payload n8n needs to notify one person. No user ids,
 * no descriptions, no other party's email.
 */
export const buildPayload = internalQuery({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const event = await ctx.db.get(eventId);
    if (!event || !event.loanId || event.status !== "pending") return null;
    const loan = await ctx.db.get(event.loanId);
    if (!loan) return null;

    // Borrower actions (request, withdraw) notify the lender; lender actions notify the borrower.
    const notifyLender = event.trigger === "requested" || event.trigger === "cancelled";
    const recipient = await ctx.db.get(notifyLender ? loan.lenderId : loan.borrowerId);
    const counterpart = await ctx.db.get(notifyLender ? loan.borrowerId : loan.lenderId);
    if (!recipient) return null;

    return {
      eventId,
      event: `loan.${event.trigger}`,
      recipient: {
        firstName: recipient.name.split(" ")[0],
        email: recipient.email ?? null,
      },
      counterpartFirstName: counterpart?.name.split(" ")[0] ?? "a neighbor",
      loan: {
        toolName: loan.toolName,
        startDate: loan.startDate,
        endDate: loan.endDate,
        status: loan.status,
      },
    };
  },
});

export const recordAttempt = internalMutation({
  args: {
    eventId: v.id("automationEvents"),
    outcome: v.union(v.literal("delivered"), v.literal("retry"), v.literal("failed")),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { eventId, outcome, error }) => {
    const event = await ctx.db.get(eventId);
    if (!event || event.status !== "pending") return;
    const attempts = event.attempts + 1;
    if (outcome === "delivered") {
      await ctx.db.patch(eventId, { status: "delivered", attempts, lastError: undefined, updatedAt: Date.now() });
      return;
    }
    if (outcome === "retry" && attempts < NOTIFY_MAX_ATTEMPTS) {
      await ctx.db.patch(eventId, { attempts, lastError: error, updatedAt: Date.now() });
      // Exponential backoff: 10s, 20s, 40s, 80s.
      await ctx.scheduler.runAfter(10_000 * 2 ** (attempts - 1), internal.notify.dispatch, { eventId });
      return;
    }
    await ctx.db.patch(eventId, { status: "failed", attempts, lastError: error, updatedAt: Date.now() });
  },
});

export const dispatch = internalAction({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const payload = await ctx.runQuery(internal.notify.buildPayload, { eventId });
    if (!payload) return;

    const url = process.env.N8N_LOAN_WEBHOOK_URL;
    const secret = process.env.N8N_WEBHOOK_SECRET;
    if (!url || !secret) {
      // Misconfiguration is permanent: fail loudly instead of retrying forever.
      await ctx.runMutation(internal.notify.recordAttempt, {
        eventId,
        outcome: "failed",
        error: "N8N_LOAN_WEBHOOK_URL or N8N_WEBHOOK_SECRET is not set",
      });
      return;
    }

    // The signed string travels inside the envelope, so n8n verifies the exact
    // bytes we signed rather than a re-serialised copy of parsed JSON.
    const payloadJson = JSON.stringify(payload);
    const { pathname } = new URL(url);
    const { timestamp, signature } = await signRequest(secret, "POST", pathname, payloadJson);

    let outcome: "delivered" | "retry" | "failed" = "retry";
    let error: string | undefined;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          "idempotency-key": eventId,
        },
        body: JSON.stringify({ payload: payloadJson }),
      });
      if (res.ok) {
        outcome = "delivered";
      } else {
        error = `n8n responded ${res.status}`;
        // 4xx (other than 408/429) won't fix itself on retry.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          outcome = "failed";
        }
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await ctx.runMutation(internal.notify.recordAttempt, { eventId, outcome, error });
  },
});

/**
 * Re-sends a notification that ran out of attempts (e.g. n8n was down). Allowed for
 * the lender and borrower of that loan, and for admins. Only a `failed` event can be
 * retried, so a click can't stack deliveries; the same event id is reused, so n8n's
 * idempotency key stays stable across the original attempts and the retry.
 */
export const retry = mutation({
  args: { eventId: v.id("automationEvents") },
  handler: async (ctx, { eventId }) => {
    const viewer = await getViewer(ctx);
    if (!viewer) throw new ConvexError("You must be signed in.");
    const event = await ctx.db.get(eventId);
    const loan = event?.loanId ? await ctx.db.get(event.loanId) : null;
    const allowed =
      loan && (viewer.role === "admin" || loan.lenderId === viewer._id || loan.borrowerId === viewer._id);
    // Same error for "missing" and "not yours" so ids can't be probed.
    if (!event || event.kind !== "loan_notification" || !allowed) {
      throw new ConvexError("Notification not found.");
    }
    if (event.status !== "failed") throw new ConvexError("Only a failed notification can be retried.");
    await ctx.db.patch(eventId, { status: "pending", attempts: 0, lastError: undefined, updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.notify.dispatch, { eventId });
  },
});
