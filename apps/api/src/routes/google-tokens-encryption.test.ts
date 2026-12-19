/**
 * Google Calendar tokens are stored encrypted, end to end on a real database:
 * connecting through the OAuth callback (under /api, as production serves
 * it), creating an event, refreshing the token, and the connection that was
 * saved in plain text before this change.
 *
 * The rule this file guards: the calendar keeps working in every case. The
 * worst outcome allowed is "reconnect your calendar", never a crash or a call
 * to Google with a wrong token.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

import { initTestDb, testDb } from "../test/pglite-db.js";
import { createApp } from "../app.js";
import { profiles, teachers, teacherGoogleTokens } from "../db/schema.js";
import { createCalendarEvent } from "../services/google-calendar.js";
import { TOKEN_KEY_ENV, decryptToken, encryptToken, isEncryptedToken } from "../lib/token-crypto.js";
import { signState } from "../lib/google-oauth-state.js";

const app = createApp("/api");
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const newKey = () => randomBytes(32).toString("base64");

let STUDENT = "";
let fetchMock: ReturnType<typeof vi.fn>;
let savedKey: string | undefined;

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
const calendarCalls = () => fetchMock.mock.calls.filter(([url]) => String(url).includes("/calendar/v3/"));
const tokenCalls = () => fetchMock.mock.calls.filter(([url]) => url === TOKEN_URL);
const bearerOf = (call: unknown[]) =>
  ((call[1] as RequestInit).headers as Record<string, string>)["Authorization"];
const formOf = (call: unknown[]) => new URLSearchParams(String((call[1] as RequestInit).body));

/** The same signed state /auth/google/start hands to Google. */
const stateFor = (teacherId: string) => signState(teacherId);

async function seedTeacher() {
  const id = randomUUID();
  await testDb.insert(profiles).values({ id, role: "teacher", full_name: "T", email: `${id}@t.dev` });
  await testDb.insert(teachers).values({ id });
  return id;
}
const rowOf = async (teacherId: string) =>
  (await testDb.select().from(teacherGoogleTokens).where(eq(teacherGoogleTokens.teacher_id, teacherId)))[0];

/** Google answers the code exchange with these tokens, then the callback stores them. */
async function connect(teacherId: string, access = "ya29.access-" + teacherId, refresh = "1//refresh-" + teacherId) {
  fetchMock.mockResolvedValueOnce(json(200, { access_token: access, refresh_token: refresh, expires_in: 3600 }));
  const res = await app.request(`/api/auth/google/callback?code=c&state=${encodeURIComponent(stateFor(teacherId))}`);
  expect(res.status).toBe(302);
  expect(res.headers.get("location")).toContain("gcal=connected");
  return { access, refresh };
}
const booking = (teacherId: string) => ({
  date: "2026-12-20", start_time: "10:00", end_time: "11:00", student_id: STUDENT, teacher_id: teacherId,
});

beforeAll(async () => {
  await initTestDb();
  STUDENT = randomUUID();
  await testDb.insert(profiles).values({ id: STUDENT, role: "student", full_name: "S", email: "s@s.dev" });
});
beforeEach(() => {
  savedKey = process.env[TOKEN_KEY_ENV];
  process.env[TOKEN_KEY_ENV] = newKey();
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  if (savedKey === undefined) delete process.env[TOKEN_KEY_ENV];
  else process.env[TOKEN_KEY_ENV] = savedKey;
  vi.unstubAllGlobals();
});

describe("the state in the callback", () => {
  const callback = (state: string) =>
    app.request(`/api/auth/google/callback?code=c&state=${encodeURIComponent(state)}`);

  it("an expired state is refused before anything is sent to Google", async () => {
    const t = await seedTeacher();
    const res = await callback(signState(t, Date.now() - 11 * 60 * 1000));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("reason=state_mismatch");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await rowOf(t)).toBeUndefined();
  });

  it("a state in the old format, with no time, is refused", async () => {
    const t = await seedTeacher();
    const res = await callback(`${t}.abcdef.${"0".repeat(64)}`);
    expect(res.headers.get("location")).toContain("reason=state_mismatch");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a tampered state is refused", async () => {
    const t = await seedTeacher();
    const other = await seedTeacher();
    const parts = signState(t).split(".");
    parts[0] = other; // swapping the teacher must not connect the other account
    const res = await callback(parts.join("."));
    expect(res.headers.get("location")).toContain("reason=state_mismatch");
    expect(await rowOf(other)).toBeUndefined();
  });
});

describe("connecting the calendar", () => {
  it("stores both tokens encrypted, never in plain text", async () => {
    const t = await seedTeacher();
    const { access, refresh } = await connect(t);

    const row = (await rowOf(t))!;
    expect(isEncryptedToken(row.access_token)).toBe(true);
    expect(isEncryptedToken(row.refresh_token)).toBe(true);
    expect(row.access_token).not.toContain(access);
    expect(row.refresh_token).not.toContain(refresh);
    expect(decryptToken(row.access_token)).toBe(access);
    expect(decryptToken(row.refresh_token)).toBe(refresh);
  });

  it("reconnecting replaces the tokens, still encrypted", async () => {
    const t = await seedTeacher();
    await connect(t, "ya29.first", "1//first");
    await connect(t, "ya29.second", "1//second");

    const row = (await rowOf(t))!;
    expect(decryptToken(row.access_token)).toBe("ya29.second");
    expect(decryptToken(row.refresh_token)).toBe("1//second");
  });

  it("without a key, stores them exactly as before (plain)", async () => {
    delete process.env[TOKEN_KEY_ENV];
    const t = await seedTeacher();
    await connect(t, "ya29.plain", "1//plain");

    const row = (await rowOf(t))!;
    expect(row.access_token).toBe("ya29.plain");
    expect(row.refresh_token).toBe("1//plain");
  });
});

describe("using the calendar after connecting", () => {
  it("creates an event with the real token, not the encrypted text", async () => {
    const t = await seedTeacher();
    const { access } = await connect(t);
    fetchMock.mockResolvedValueOnce(json(200, { id: "evt-1" }));

    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-1");
    expect(bearerOf(calendarCalls()[0]!)).toBe(`Bearer ${access}`);
  });

  it("refreshes with the real refresh token, and stores the new access token encrypted", async () => {
    const t = await seedTeacher();
    const { refresh } = await connect(t);
    await testDb.update(teacherGoogleTokens)
      .set({ expires_at: new Date(Date.now() - 1000) })
      .where(eq(teacherGoogleTokens.teacher_id, t));
    fetchMock
      .mockResolvedValueOnce(json(200, { access_token: "ya29.renewed", expires_in: 3600 }))
      .mockResolvedValueOnce(json(200, { id: "evt-2" }));

    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-2");
    expect(formOf(tokenCalls().at(-1)!).get("refresh_token")).toBe(refresh);
    expect(bearerOf(calendarCalls()[0]!)).toBe("Bearer ya29.renewed");

    const row = (await rowOf(t))!;
    expect(isEncryptedToken(row.access_token)).toBe(true);
    expect(decryptToken(row.access_token)).toBe("ya29.renewed");
    expect(decryptToken(row.refresh_token)).toBe(refresh);
  });
});

describe("a connection saved in plain text before this change", () => {
  async function seedPlainRow(expiresInMs = 30 * 60_000) {
    const t = await seedTeacher();
    await testDb.insert(teacherGoogleTokens).values({
      teacher_id: t, access_token: "ya29.legacy", refresh_token: "1//legacy",
      expires_at: new Date(Date.now() + expiresInMs),
    });
    return t;
  }

  it("keeps working, and is encrypted on first use without reconnecting", async () => {
    const t = await seedPlainRow();
    fetchMock.mockResolvedValueOnce(json(200, { id: "evt-3" }));

    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-3");
    expect(bearerOf(calendarCalls()[0]!)).toBe("Bearer ya29.legacy");

    const row = (await rowOf(t))!;
    expect(isEncryptedToken(row.access_token)).toBe(true);
    expect(isEncryptedToken(row.refresh_token)).toBe(true);
    expect(decryptToken(row.access_token)).toBe("ya29.legacy");
    expect(decryptToken(row.refresh_token)).toBe("1//legacy");

    // and it keeps working from the encrypted row
    fetchMock.mockResolvedValueOnce(json(200, { id: "evt-4" }));
    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-4");
    expect(bearerOf(calendarCalls()[1]!)).toBe("Bearer ya29.legacy");
  });

  it("an expired one refreshes with the old refresh token and ends up fully encrypted", async () => {
    const t = await seedPlainRow(-1000);
    fetchMock
      .mockResolvedValueOnce(json(200, { access_token: "ya29.fresh", expires_in: 3600 }))
      .mockResolvedValueOnce(json(200, { id: "evt-5" }));

    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-5");
    expect(formOf(tokenCalls()[0]!).get("refresh_token")).toBe("1//legacy");

    const row = (await rowOf(t))!;
    expect(decryptToken(row.access_token)).toBe("ya29.fresh");
    expect(decryptToken(row.refresh_token)).toBe("1//legacy");
  });

  it("without a key it is left exactly as it was, and still works", async () => {
    delete process.env[TOKEN_KEY_ENV];
    const t = await seedPlainRow();
    fetchMock.mockResolvedValueOnce(json(200, { id: "evt-6" }));

    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-6");
    const row = (await rowOf(t))!;
    expect(row.access_token).toBe("ya29.legacy");
    expect(row.refresh_token).toBe("1//legacy");
  });
});

describe("when the key is wrong or missing, nothing crashes", () => {
  it("a different key: no call to Google, and the connection is cleared so the teacher reconnects", async () => {
    const t = await seedTeacher();
    await connect(t);
    process.env[TOKEN_KEY_ENV] = newKey();

    await expect(createCalendarEvent(booking(t))).resolves.toBeNull();
    expect(calendarCalls()).toHaveLength(0);
    expect(await rowOf(t)).toBeUndefined();
  });

  it("the key missing: no call to Google, and the connection is kept for when the key is back", async () => {
    const key = process.env[TOKEN_KEY_ENV]!;
    const t = await seedTeacher();
    await connect(t);
    delete process.env[TOKEN_KEY_ENV];

    await expect(createCalendarEvent(booking(t))).resolves.toBeNull();
    expect(calendarCalls()).toHaveLength(0);
    expect(await rowOf(t)).toBeDefined();

    process.env[TOKEN_KEY_ENV] = key;
    fetchMock.mockResolvedValueOnce(json(200, { id: "evt-7" }));
    await expect(createCalendarEvent(booking(t))).resolves.toBe("evt-7");
  });

  it("a stored value that was altered: treated like a different key", async () => {
    const t = await seedTeacher();
    await connect(t);
    await testDb.update(teacherGoogleTokens)
      .set({ refresh_token: encryptToken("x").slice(0, 12) })
      .where(eq(teacherGoogleTokens.teacher_id, t));

    await expect(createCalendarEvent(booking(t))).resolves.toBeNull();
    expect(calendarCalls()).toHaveLength(0);
    expect(await rowOf(t)).toBeUndefined();
  });
});
