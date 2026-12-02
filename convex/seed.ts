import { internalMutation } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import { enqueueLoanNotification } from "./notify";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Dev-only demo data, including an overdue loan so the reminder workflow has
 * something to do. Internal: runnable only with the deploy key
 * (`npx convex run seed:demo`), never from a browser.
 */
export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    const existing = await ctx.db
      .query("users")
      .withIndex("by_clerkId", (q) => q.eq("clerkId", "seed|ada"))
      .unique();
    if (existing) return "already seeded";

    const ada = await ctx.db.insert("users", {
      clerkId: "seed|ada",
      name: "Ada Lender",
      email: "ada@example.com",
      role: "user",
      trustedLender: true,
    });
    const ben = await ctx.db.insert("users", {
      clerkId: "seed|ben",
      name: "Ben Borrower",
      email: "ben@example.com",
      role: "user",
      trustedLender: false,
    });

    const drill = await ctx.db.insert("tools", {
      ownerId: ada,
      name: "Cordless drill",
      category: "power tools",
      condition: "good",
      description: "18V with two batteries and a bit set.",
    });
    await ctx.db.insert("tools", {
      ownerId: ada,
      name: "Hedge trimmer",
      category: "garden",
      condition: "like new",
      description: "Electric, 50 cm blade.",
    });
    await ctx.db.insert("tools", {
      ownerId: ben,
      name: "4-person tent",
      category: "camping",
      condition: "fair",
      description: "Easy pop-up, includes pegs.",
    });

    const now = Date.now();
    await ctx.db.insert("loans", {
      toolId: drill,
      toolName: "Cordless drill",
      lenderId: ada,
      borrowerId: ben,
      startDate: todayUtc(now - 5 * DAY_MS),
      endDate: todayUtc(now - 2 * DAY_MS),
      status: "approved",
      decidedAt: now - 6 * DAY_MS,
    });
    return "seeded";
  },
});

/** Dev-only: fires a loan notification through the real outbox -> n8n path. */
export const pingNotification = internalMutation({
  args: {},
  handler: async (ctx) => {
    const loan = await ctx.db.query("loans").first();
    if (!loan) return "no loans; run seed:demo first";
    await enqueueLoanNotification(ctx, loan._id, "approved");
    return `queued for loan ${loan._id}`;
  },
});

/** Dev-only: adds another overdue loan so the reminder workflow has fresh work. */
export const overdueLoan = internalMutation({
  args: {},
  handler: async (ctx) => {
    const tool = await ctx.db.query("tools").withIndex("by_category", (q) => q.eq("category", "garden")).first();
    const ben = await ctx.db.query("users").withIndex("by_clerkId", (q) => q.eq("clerkId", "seed|ben")).unique();
    if (!tool || !ben) return "run seed:demo first";
    const now = Date.now();
    return await ctx.db.insert("loans", {
      toolId: tool._id,
      toolName: tool.name,
      lenderId: tool.ownerId,
      borrowerId: ben._id,
      startDate: todayUtc(now - 4 * DAY_MS),
      endDate: todayUtc(now - 1 * DAY_MS),
      status: "approved",
      decidedAt: now - 5 * DAY_MS,
    });
  },
});
