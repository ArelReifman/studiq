/**
 * The signed `state` handed to Google when a teacher connects their calendar.
 *
 * The callback is a plain browser navigation from Google, so it cannot use the
 * login to know which teacher is connecting. The state carries the teacher id
 * and is signed, so only this server can produce one that is accepted.
 *
 * Format: "<teacherId>.<nonce>.<issuedAtMs>.<signature>". It is only valid for
 * ten minutes. Without that, anyone who ever saw an old connection link (a
 * browser history, a log) could finish the flow later with their own Google
 * account, and the teacher's lessons would be copied into the wrong calendar.
 */
import { createHmac, randomBytes } from "node:crypto";
import { safeEqual } from "./safe-equal.js";

/** Long enough for a teacher to pick an account and click Allow. */
export const STATE_MAX_AGE_MS = 10 * 60 * 1000;
/** Leeway for clocks that are slightly out of step. */
const MAX_CLOCK_SKEW_MS = 60 * 1000;

function getSecret(): string {
  const secret = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (secret) return secret;
  // A known fallback would let anyone forge a state, so production refuses.
  if (process.env["NODE_ENV"] === "production") {
    throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set: refusing to sign the Google OAuth state with a known secret");
  }
  return "dev-only-fallback-secret";
}

const sign = (payload: string) => createHmac("sha256", getSecret()).update(payload).digest("hex");

export function signState(teacherId: string, now: number = Date.now()): string {
  const payload = `${teacherId}.${randomBytes(16).toString("hex")}.${now}`;
  return `${payload}.${sign(payload)}`;
}

/** The teacher id when the state is genuine and recent, otherwise null. */
export function verifyState(state: string, now: number = Date.now()): string | null {
  try {
    const parts = state.split(".");
    if (parts.length !== 4) return null;
    const [teacherId, nonce, issuedAt, sig] = parts;
    if (!teacherId || !nonce || !issuedAt || !sig) return null;
    if (!safeEqual(sig, sign(`${teacherId}.${nonce}.${issuedAt}`))) return null;
    const age = now - Number(issuedAt);
    if (!Number.isFinite(age) || age > STATE_MAX_AGE_MS || age < -MAX_CLOCK_SKEW_MS) return null;
    return teacherId;
  } catch {
    return null;
  }
}
