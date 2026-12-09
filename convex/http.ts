import { httpRouter } from "convex/server";
import { internal } from "./_generated/api";
import { httpAction, type ActionCtx } from "./_generated/server";
import { todayUtc } from "./lib/dates";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyRequest } from "./lib/hmac";

// Endpoints called by n8n. Every request must carry a valid HMAC signature
// (see lib/hmac.ts); there is no other way in.

const http = httpRouter();

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Verifies the signature over the raw body and returns it, or a 401 response. */
async function authenticate(req: Request): Promise<{ body: string } | Response> {
  const secret = process.env.N8N_WEBHOOK_SECRET;
  if (!secret) return json(500, { error: "server not configured" });
  const body = req.method === "GET" ? "" : await req.text();
  const result = await verifyRequest(
    secret,
    req.method,
    new URL(req.url).pathname,
    body,
    req.headers.get(TIMESTAMP_HEADER),
    req.headers.get(SIGNATURE_HEADER),
  );
  if (!result.ok) {
    // Log the reason server-side; never tell the caller which check failed.
    console.warn(`Rejected n8n request: ${result.reason}`);
    return json(401, { error: "unauthorized" });
  }
  return { body };
}

function parseJson<T>(body: string, validate: (value: unknown) => value is T): T | null {
  try {
    const value: unknown = JSON.parse(body);
    return validate(value) ? value : null;
  } catch {
    return null;
  }
}

type ReminderBody = {
  loanId: string;
  reminderDate: string;
  idempotencyKey: string;
  status: "sent" | "failed";
};
const isReminderBody = (x: unknown): x is ReminderBody => {
  const o = x as Record<string, unknown>;
  return (
    !!o &&
    typeof o.loanId === "string" &&
    typeof o.reminderDate === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(o.reminderDate) &&
    typeof o.idempotencyKey === "string" &&
    (o.status === "sent" || o.status === "failed")
  );
};

type ErrorBody = { workflow: string; message: string; executionId?: string; reportKey?: string };
const optionalString = (v: unknown) => v === undefined || (typeof v === "string" && v.length <= 200);
const isErrorBody = (x: unknown): x is ErrorBody => {
  const o = x as Record<string, unknown>;
  return (
    !!o &&
    typeof o.workflow === "string" &&
    typeof o.message === "string" &&
    optionalString(o.executionId) &&
    optionalString(o.reportKey)
  );
};

http.route({
  path: "/n8n/overdue-loans",
  method: "GET",
  handler: httpAction(async (ctx: ActionCtx, req) => {
    const auth = await authenticate(req);
    if (auth instanceof Response) return auth;
    const loans = await ctx.runQuery(internal.automation.overdueLoans, { today: todayUtc() });
    return json(200, { loans });
  }),
});

http.route({
  path: "/n8n/reminder-status",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const auth = await authenticate(req);
    if (auth instanceof Response) return auth;
    const body = parseJson(auth.body, isReminderBody);
    if (!body) return json(400, { error: "invalid body" });
    const result = await ctx.runMutation(internal.automation.recordReminder, body);
    return json(result.ok ? 200 : 422, result);
  }),
});

http.route({
  path: "/n8n/workflow-error",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const auth = await authenticate(req);
    if (auth instanceof Response) return auth;
    const body = parseJson(auth.body, isErrorBody);
    if (!body) return json(400, { error: "invalid body" });
    await ctx.runMutation(internal.automation.recordWorkflowError, {
      workflow: body.workflow,
      message: body.message,
      executionId: body.executionId,
      reportKey: body.reportKey,
    });
    return json(200, { ok: true });
  }),
});

export default http;
