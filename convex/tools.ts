import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { getViewer, requireAdmin, requireOwnedTool, requireUser } from "./lib/auth";
import { LIMITS } from "./lib/constants";
import { todayUtc } from "./lib/dates";
import { categoryValidator, conditionValidator } from "./schema";
import { enqueueLoanNotification } from "./notify";

type Availability = "available" | "on loan";

async function availabilityOf(ctx: QueryCtx, toolId: Id<"tools">): Promise<Availability> {
  const today = todayUtc();
  const approved = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", toolId).eq("status", "approved"))
    .collect();
  // Approved and started (including overdue) means it's out of the owner's hands.
  return approved.some((l) => l.startDate <= today) ? "on loan" : "available";
}

function cleanText(value: string, field: string, max: number): string {
  const trimmed = value.trim();
  if (!trimmed) throw new ConvexError(`${field} is required.`);
  if (trimmed.length > max) throw new ConvexError(`${field} must be at most ${max} characters.`);
  return trimmed;
}

/** Public, unauthenticated: name and category only, never owner details. */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const tools = await ctx.db.query("tools").order("desc").take(200);
    const rows = await Promise.all(
      tools.map(async (t) => ({
        _id: t._id,
        name: t.name,
        category: t.category,
        available: (await availabilityOf(ctx, t._id)) === "available",
      })),
    );
    return rows.filter((r) => r.available).map(({ _id, name, category }) => ({ _id, name, category }));
  },
});

/** Signed-in browse view with availability, filterable by category. */
export const list = query({
  args: { category: v.optional(categoryValidator) },
  handler: async (ctx, { category }) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return [];
    const tools = category
      ? await ctx.db.query("tools").withIndex("by_category", (q) => q.eq("category", category)).collect()
      : await ctx.db.query("tools").order("desc").collect();

    return await Promise.all(
      tools.map(async (t) => {
        const owner = await ctx.db.get(t.ownerId);
        return {
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          availability: await availabilityOf(ctx, t._id),
          isMine: t.ownerId === viewer._id,
          // First name only: enough to know who you're borrowing from.
          ownerFirstName: owner?.name.split(" ")[0] ?? "Neighbor",
          ownerTrusted: owner?.trustedLender ?? false,
        };
      }),
    );
  },
});

export const myListings = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await getViewer(ctx);
    if (!viewer) return [];
    const tools = await ctx.db
      .query("tools")
      .withIndex("by_owner", (q) => q.eq("ownerId", viewer._id))
      .collect();
    return await Promise.all(
      tools.map(async (t) => ({ ...t, availability: await availabilityOf(ctx, t._id) })),
    );
  },
});

const toolFields = {
  name: v.string(),
  category: categoryValidator,
  condition: conditionValidator,
  description: v.string(),
};

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    return await ctx.db.insert("tools", {
      ownerId: viewer._id,
      name: cleanText(args.name, "Name", LIMITS.nameMax),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "Description", LIMITS.descriptionMax),
    });
  },
});

export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, { toolId, ...args }) => {
    const viewer = await requireUser(ctx);
    // Owners only — admins moderate by removing, not by editing someone's listing.
    await requireOwnedTool(ctx, viewer, toolId);
    await ctx.db.patch(toolId, {
      name: cleanText(args.name, "Name", LIMITS.nameMax),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "Description", LIMITS.descriptionMax),
    });
  },
});

async function deleteTool(ctx: MutationCtx, tool: Doc<"tools">) {
  const loans = await ctx.db
    .query("loans")
    .withIndex("by_tool_status", (q) => q.eq("toolId", tool._id))
    .collect();
  for (const loan of loans) {
    if (loan.status === "requested" || loan.status === "approved") {
      await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
      await enqueueLoanNotification(ctx, loan._id, "tool_removed");
    }
  }
  await ctx.db.delete(tool._id);
}

export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const viewer = await requireUser(ctx);
    const tool = await requireOwnedTool(ctx, viewer, toolId);
    if ((await availabilityOf(ctx, toolId)) === "on loan") {
      throw new ConvexError("This tool is on loan. Mark it returned before deleting it.");
    }
    await deleteTool(ctx, tool);
  },
});

/** Moderation: admins can remove any listing, even one on loan. */
export const adminRemove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, { toolId }) => {
    const viewer = await requireAdmin(ctx);
    const tool = await requireOwnedTool(ctx, viewer, toolId, { allowAdmin: true });
    await deleteTool(ctx, tool);
  },
});
