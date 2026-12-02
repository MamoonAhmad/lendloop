import { SIGNATURE_TOLERANCE_MS } from "./constants";

// Signature scheme, used in both directions (Convex -> n8n and n8n -> Convex):
//   message   = `${timestamp}.${METHOD}.${pathname}.${body}`
//   signature = hex(HMAC-SHA256(secret, message))
// Binding method and path stops a signature for one endpoint being replayed
// against another; the timestamp bounds replays in time.

export const TIMESTAMP_HEADER = "x-lendloop-timestamp";
export const SIGNATURE_HEADER = "x-lendloop-signature";

const encoder = new TextEncoder();

function canonical(timestamp: string, method: string, pathname: string, body: string) {
  return `${timestamp}.${method.toUpperCase()}.${pathname}.${body}`;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signRequest(
  secret: string,
  method: string,
  pathname: string,
  body: string,
  now = Date.now(),
) {
  const timestamp = String(now);
  const signature = await hmacHex(secret, canonical(timestamp, method, pathname, body));
  return { timestamp, signature };
}

export type VerifyResult = { ok: true } | { ok: false; reason: string };

export async function verifyRequest(
  secret: string,
  method: string,
  pathname: string,
  body: string,
  timestamp: string | null,
  signature: string | null,
  now = Date.now(),
): Promise<VerifyResult> {
  if (!timestamp || !signature) return { ok: false, reason: "missing signature headers" };
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIGNATURE_TOLERANCE_MS) {
    return { ok: false, reason: "stale or invalid timestamp" };
  }
  const expected = await hmacHex(secret, canonical(timestamp, method, pathname, body));
  return timingSafeEqual(expected, signature.toLowerCase())
    ? { ok: true }
    : { ok: false, reason: "bad signature" };
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
