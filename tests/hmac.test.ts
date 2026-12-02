import { describe, expect, it } from "vitest";
import { signRequest, verifyRequest } from "../convex/lib/hmac";

const SECRET = "test-secret";
const NOW = 1_800_000_000_000;

describe("HMAC request signing", () => {
  it("accepts a request signed with the same secret, method, path and body", async () => {
    const { timestamp, signature } = await signRequest(SECRET, "POST", "/n8n/reminder-status", '{"a":1}', NOW);
    const result = await verifyRequest(SECRET, "POST", "/n8n/reminder-status", '{"a":1}', timestamp, signature, NOW);
    expect(result).toEqual({ ok: true });
  });

  it("rejects a tampered body", async () => {
    const { timestamp, signature } = await signRequest(SECRET, "POST", "/p", '{"status":"failed"}', NOW);
    const result = await verifyRequest(SECRET, "POST", "/p", '{"status":"sent"}', timestamp, signature, NOW);
    expect(result.ok).toBe(false);
  });

  it("rejects a signature replayed against a different endpoint", async () => {
    const { timestamp, signature } = await signRequest(SECRET, "POST", "/n8n/reminder-status", "{}", NOW);
    const result = await verifyRequest(SECRET, "POST", "/n8n/workflow-error", "{}", timestamp, signature, NOW);
    expect(result.ok).toBe(false);
  });

  it("rejects a stale timestamp", async () => {
    const { timestamp, signature } = await signRequest(SECRET, "GET", "/n8n/overdue-loans", "", NOW);
    const result = await verifyRequest(SECRET, "GET", "/n8n/overdue-loans", "", timestamp, signature, NOW + 6 * 60 * 1000);
    expect(result).toEqual({ ok: false, reason: "stale or invalid timestamp" });
  });

  it("rejects a wrong secret and missing headers", async () => {
    const { timestamp, signature } = await signRequest("other", "GET", "/p", "", NOW);
    expect((await verifyRequest(SECRET, "GET", "/p", "", timestamp, signature, NOW)).ok).toBe(false);
    expect((await verifyRequest(SECRET, "GET", "/p", "", null, null, NOW)).ok).toBe(false);
  });
});
