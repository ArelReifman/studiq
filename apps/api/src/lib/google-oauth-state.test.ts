import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import { signState, verifyState, STATE_MAX_AGE_MS } from "./google-oauth-state.js";

const TEACHER = "11111111-1111-4111-8111-111111111111";
const T0 = 1_800_000_000_000;

describe("Google OAuth state", () => {
  const saved = { key: process.env["SUPABASE_SERVICE_ROLE_KEY"], env: process.env["NODE_ENV"] };
  beforeEach(() => {
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "test-service-role-key";
  });
  afterEach(() => {
    if (saved.key === undefined) delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    else process.env["SUPABASE_SERVICE_ROLE_KEY"] = saved.key;
    process.env["NODE_ENV"] = saved.env;
  });

  it("a fresh state gives back the teacher it was made for", () => {
    expect(verifyState(signState(TEACHER, T0), T0)).toBe(TEACHER);
    expect(verifyState(signState(TEACHER, T0), T0 + 1000)).toBe(TEACHER);
  });

  it("is accepted for ten minutes and refused after that", () => {
    const state = signState(TEACHER, T0);
    expect(verifyState(state, T0 + STATE_MAX_AGE_MS)).toBe(TEACHER);
    expect(verifyState(state, T0 + STATE_MAX_AGE_MS + 1)).toBeNull();
    expect(verifyState(state, T0 + 24 * 60 * 60 * 1000)).toBeNull();
  });

  it("refuses a state dated in the future, beyond a minute of clock drift", () => {
    const state = signState(TEACHER, T0 + 30_000);
    expect(verifyState(state, T0)).toBe(TEACHER);
    expect(verifyState(signState(TEACHER, T0 + 5 * 60_000), T0)).toBeNull();
  });

  it("refuses a state whose teacher, nonce, time or signature was changed", () => {
    const [teacher, nonce, issued, sig] = signState(TEACHER, T0).split(".") as [string, string, string, string];
    const OTHER = "22222222-2222-4222-8222-222222222222";
    for (const forged of [
      [OTHER, nonce, issued, sig],
      [teacher, "0".repeat(32), issued, sig],
      [teacher, nonce, String(T0 + 1), sig], // stretching the time must not extend the life
      [teacher, nonce, issued, sig.slice(0, -1) + (sig.endsWith("0") ? "1" : "0")],
      [teacher, nonce, issued, ""],
    ]) {
      expect(verifyState(forged.join("."), T0), forged.join(".")).toBeNull();
    }
  });

  it("refuses the old format with no time in it, even with a valid signature", () => {
    const payload = `${TEACHER}.abcdef`;
    const sig = createHmac("sha256", "test-service-role-key").update(payload).digest("hex");
    expect(verifyState(`${payload}.${sig}`, T0)).toBeNull();
  });

  it("refuses garbage without throwing", () => {
    for (const bad of ["", ".", "...", "a.b.c.d", "a.b.c.d.e", `${TEACHER}.n.notanumber.sig`, "\u0000.\u0000.\u0000.\u0000"]) {
      expect(verifyState(bad, T0), JSON.stringify(bad)).toBeNull();
    }
  });

  it("a state made with another key is refused", () => {
    const state = signState(TEACHER, T0);
    process.env["SUPABASE_SERVICE_ROLE_KEY"] = "a-different-key";
    expect(verifyState(state, T0)).toBeNull();
  });

  it("production refuses to sign with a known fallback secret, and never accepts one", () => {
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    process.env["NODE_ENV"] = "production";
    expect(() => signState(TEACHER, T0)).toThrow(/SUPABASE_SERVICE_ROLE_KEY/);
    expect(verifyState(`${TEACHER}.n.${T0}.${"0".repeat(64)}`, T0)).toBeNull();
  });

  it("outside production the development fallback still works", () => {
    delete process.env["SUPABASE_SERVICE_ROLE_KEY"];
    process.env["NODE_ENV"] = "test";
    expect(verifyState(signState(TEACHER, T0), T0)).toBe(TEACHER);
  });
});
