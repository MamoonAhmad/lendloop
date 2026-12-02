#!/usr/bin/env node
// Sends an HMAC-signed request to a LendLoop Convex HTTP endpoint, the same way
// n8n does. Handy for testing the integration without n8n running.
//
//   N8N_WEBHOOK_SECRET=... node scripts/signed-request.mjs GET  /n8n/overdue-loans
//   N8N_WEBHOOK_SECRET=... node scripts/signed-request.mjs POST /n8n/reminder-status '{"loanId":"...","reminderDate":"2026-12-02","idempotencyKey":"...:2026-12-02","status":"sent"}'
//
// Base URL comes from CONVEX_SITE_URL or NEXT_PUBLIC_CONVEX_SITE_URL.

import { createHmac } from "node:crypto";

const [method = "GET", path = "/n8n/overdue-loans", body = ""] = process.argv.slice(2);
const secret = process.env.N8N_WEBHOOK_SECRET;
const base = process.env.CONVEX_SITE_URL ?? process.env.NEXT_PUBLIC_CONVEX_SITE_URL;
if (!secret || !base) {
  console.error("Set N8N_WEBHOOK_SECRET and CONVEX_SITE_URL (or NEXT_PUBLIC_CONVEX_SITE_URL).");
  process.exit(1);
}

const url = new URL(path, base);
const timestamp = String(Date.now());
const signedBody = method.toUpperCase() === "GET" ? "" : body;
const signature = createHmac("sha256", secret)
  .update(`${timestamp}.${method.toUpperCase()}.${url.pathname}.${signedBody}`)
  .digest("hex");

const res = await fetch(url, {
  method,
  headers: {
    "content-type": "application/json",
    "x-lendloop-timestamp": timestamp,
    "x-lendloop-signature": signature,
  },
  body: signedBody || undefined,
});
console.log(res.status, await res.text());
