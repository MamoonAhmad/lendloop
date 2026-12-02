import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Ctx = QueryCtx | MutationCtx;

/** The signed-in user's row, or null when signed out or not yet synced. */
export async function getViewer(ctx: Ctx): Promise<Doc<"users"> | null> {
  const identity = await ctx.auth.getUserIdentity();
  if (!identity) return null;
  return await ctx.db
    .query("users")
    .withIndex("by_clerkId", (q) => q.eq("clerkId", identity.subject))
    .unique();
}

export async function requireUser(ctx: Ctx): Promise<Doc<"users">> {
  const viewer = await getViewer(ctx);
  if (!viewer) throw new ConvexError("You must be signed in.");
  return viewer;
}

export async function requireAdmin(ctx: Ctx): Promise<Doc<"users">> {
  const viewer = await requireUser(ctx);
  if (viewer.role !== "admin") throw new ConvexError("Admins only.");
  return viewer;
}

/** Loads a tool the viewer owns. Admins may pass `allowAdmin` for moderation paths. */
export async function requireOwnedTool(
  ctx: Ctx,
  viewer: Doc<"users">,
  toolId: Id<"tools">,
  { allowAdmin = false } = {},
): Promise<Doc<"tools">> {
  const tool = await ctx.db.get(toolId);
  // Same error for "missing" and "not yours" so ids can't be probed.
  if (!tool) throw new ConvexError("Tool not found.");
  const isOwner = tool.ownerId === viewer._id;
  if (!isOwner && !(allowAdmin && viewer.role === "admin")) {
    throw new ConvexError("Tool not found.");
  }
  return tool;
}
