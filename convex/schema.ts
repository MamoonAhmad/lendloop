import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { CATEGORIES, CONDITIONS } from "./lib/constants";

export const categoryValidator = v.union(...CATEGORIES.map((c) => v.literal(c)));
export const conditionValidator = v.union(...CONDITIONS.map((c) => v.literal(c)));

export const loanStatusValidator = v.union(
  v.literal("requested"),
  v.literal("approved"),
  v.literal("declined"),
  v.literal("cancelled"),
  v.literal("returned"),
);

export default defineSchema({
  users: defineTable({
    // Clerk subject; the only link between an identity and this row.
    clerkId: v.string(),
    name: v.string(),
    email: v.optional(v.string()),
    // Never written from client input — derived from ADMIN_EMAILS on sync.
    role: v.union(v.literal("admin"), v.literal("user")),
    trustedLender: v.boolean(),
  }).index("by_clerkId", ["clerkId"]),

  tools: defineTable({
    ownerId: v.id("users"),
    name: v.string(),
    category: categoryValidator,
    condition: conditionValidator,
    description: v.string(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_category", ["category"]),

  loans: defineTable({
    toolId: v.id("tools"),
    // Snapshot so history survives a tool being removed.
    toolName: v.string(),
    lenderId: v.id("users"),
    borrowerId: v.id("users"),
    // ISO dates (YYYY-MM-DD), inclusive range.
    startDate: v.string(),
    endDate: v.string(),
    status: loanStatusValidator,
    decidedAt: v.optional(v.number()),
    returnedAt: v.optional(v.number()),
  })
    .index("by_tool_status", ["toolId", "status"])
    .index("by_borrower", ["borrowerId"])
    .index("by_lender", ["lenderId"])
    .index("by_status_endDate", ["status", "endDate"]),

  // One row per (loan, day). The unique idempotency key makes n8n retries safe.
  reminders: defineTable({
    loanId: v.id("loans"),
    reminderDate: v.string(),
    idempotencyKey: v.string(),
    status: v.union(v.literal("sent"), v.literal("failed")),
    attempts: v.number(),
    updatedAt: v.number(),
  })
    .index("by_idempotencyKey", ["idempotencyKey"])
    .index("by_loan", ["loanId"])
    .index("by_reminderDate", ["reminderDate"]),

  // Outbox + activity log for everything that crosses the n8n boundary.
  automationEvents: defineTable({
    loanId: v.optional(v.id("loans")),
    kind: v.union(
      v.literal("loan_notification"),
      v.literal("overdue_reminder"),
      v.literal("workflow_error"),
    ),
    // For loan notifications: the loan status that triggered it.
    trigger: v.optional(v.string()),
    status: v.union(v.literal("pending"), v.literal("delivered"), v.literal("failed")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    // Why a notification failed: "transient" (ran out of attempts, e.g. n8n down) can be
    // retried; "permanent" (4xx, missing config, no recipient email) never will succeed.
    failureKind: v.optional(v.union(v.literal("transient"), v.literal("permanent"))),
    // Manual retries so far, and the attempt count when the current round started.
    // `attempts` stays cumulative so the admin view keeps the full history.
    manualRetries: v.optional(v.number()),
    retryBase: v.optional(v.number()),
    // Dedupe key for workflow errors: the n8n execution id, or the missed-run date.
    // n8n may re-send a report it couldn't confirm; this keeps it to one row.
    externalId: v.optional(v.string()),
    updatedAt: v.number(),
  })
    .index("by_loan", ["loanId"])
    .index("by_kind", ["kind"])
    .index("by_externalId", ["externalId"]),
});
