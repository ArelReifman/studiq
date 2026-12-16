/**
 * Who counts as a teacher.
 *
 * Three gaps these tests close, all run through the whole app mounted
 * under /api exactly as production serves it (createApp("/api")):
 *   1. Anyone could register as a teacher, auto-approved.
 *   2. The role came from Supabase user_metadata, which a signed-in user
 *      can rewrite with supabase.auth.updateUser(). It now comes from our
 *      profiles table, which only the server writes.
 *   3. Reject worked on any account, so any "teacher" could lock out the
 *      real one. It now only acts on a pending student, like approve.
 *
 * Supabase Auth is faked: each user's user_metadata.role is set separately
 * from their profiles.role, so the tests can show which one is trusted.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  // token → user as Supabase Auth sees them, including the editable metadata
  users: new Map<string, { id: string; email: string; metaRole: string }>(),
  createUser: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: {
      getUser: async (token: string) => {
        const u = ctx.users.get(token);
        return u
          ? { data: { user: { id: u.id, email: u.email, user_metadata: { role: u.metaRole } } }, error: null }
          : { data: { user: null }, error: { message: "invalid token" } };
      },
      signInWithPassword: async ({ email }: { email: string }) => {
        const u = [...ctx.users.values()].find((x) => x.email === email);
        if (!u) return { data: { session: null, user: null }, error: { message: "bad" } };
        return {
          data: {
            session: { access_token: u.id, refresh_token: "r" },
            user: { id: u.id, email: u.email, user_metadata: { role: u.metaRole, full_name: "X" } },
          },
          error: null,
        };
      },
      signOut: ctx.signOut,
      admin: {
        createUser: ctx.createUser,
        deleteUser: async () => ({ error: null }),
      },
    },
  }),
}));

vi.mock("../lib/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/notify.js")>()),
  notifyTelegram: async () => {},
  notifyTelegramAsync: () => {},
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { createApp } from "../app.js";
import { profiles, teachers, students, auditLogs } from "../db/schema.js";

const app = createApp("/api");

function as(token: string, path: string, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
}
function post(path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** A user whose profiles.role and Supabase metadata role can differ. */
async function seedUser(opts: {
  profileRole: "teacher" | "student";
  metaRole?: string;
  status?: "pending" | "approved" | "rejected";
}) {
  const id = randomUUID();
  const email = `${id}@test.dev`;
  await testDb.insert(profiles).values({
    id,
    role: opts.profileRole,
    full_name: "U",
    email,
    status: opts.status ?? "approved",
    last_seen_at: new Date(),
  });
  if (opts.profileRole === "teacher") await testDb.insert(teachers).values({ id });
  ctx.users.set(id, { id, email, metaRole: opts.metaRole ?? opts.profileRole });
  return id;
}

let TEACHER = "";
async function seedStudentOf(teacherId: string, status: "pending" | "approved" = "approved") {
  const id = await seedUser({ profileRole: "student", status });
  if (status === "approved") await testDb.insert(students).values({ id, teacher_id: teacherId });
  return id;
}
const statusOf = async (id: string) =>
  (await testDb.select({ s: profiles.status }).from(profiles).where(eq(profiles.id, id)))[0]?.s;

beforeAll(async () => {
  await initTestDb();
  TEACHER = await seedUser({ profileRole: "teacher" });
});

beforeEach(() => {
  ctx.createUser.mockReset();
  ctx.signOut.mockReset();
  ctx.createUser.mockImplementation(async () => ({ data: { user: { id: randomUUID() } }, error: null }));
  ctx.signOut.mockResolvedValue({ error: null });
});

describe("registration", () => {
  it("refuses a teacher signup before creating any login", async () => {
    const email = `t-${randomUUID()}@test.dev`;

    const res = await post("/api/auth/register", { email, password: "12345678", full_name: "Mallory", role: "teacher" });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "Teacher registration is closed" });
    expect(ctx.createUser).not.toHaveBeenCalled();
    expect(await testDb.select().from(profiles).where(eq(profiles.email, email))).toHaveLength(0);
    const logged = await testDb.select().from(auditLogs).where(eq(auditLogs.actor_email, email));
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ event: "auth.register_failed", detail: { reason: "teacher_signup_closed" } });
  });

  it("still lets a student sign up and wait for approval", async () => {
    const email = `s-${randomUUID()}@test.dev`;

    const res = await post("/api/auth/register", { email, password: "12345678", full_name: "Sam", role: "student" });

    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ status: "pending" });
    expect(ctx.createUser).toHaveBeenCalledTimes(1);
    const [p] = await testDb.select().from(profiles).where(eq(profiles.email, email));
    expect(p).toMatchObject({ role: "student", status: "pending" });
  });
});

describe("the role comes from profiles, not from Supabase metadata", () => {
  it("a student who rewrote their metadata to 'teacher' is still a student", async () => {
    const id = await seedUser({ profileRole: "student", metaRole: "teacher" });
    await testDb.insert(students).values({ id, teacher_id: TEACHER });

    expect((await as(id, "/api/approvals")).status).toBe(403);
    expect((await as(id, "/api/students")).status).toBe(403);
    const me = (await (await as(id, "/api/auth/me")).json()) as { role: string };
    expect(me.role).toBe("student");
  });

  it("the real teacher still gets in", async () => {
    expect((await as(TEACHER, "/api/approvals")).status).toBe(200);
  });

  it("follows the profile even when the metadata is missing", async () => {
    const id = await seedUser({ profileRole: "teacher", metaRole: "" });

    expect((await as(id, "/api/approvals")).status).toBe(200);
  });

  it("login reports the profile role, so the browser routes the student correctly", async () => {
    const id = await seedUser({ profileRole: "student", metaRole: "teacher" });
    await testDb.insert(students).values({ id, teacher_id: TEACHER });

    const res = await post("/api/auth/login", { email: `${id}@test.dev`, password: "x" });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { role: string } }).user.role).toBe("student");
    expect(decodeURIComponent(res.headers.get("set-cookie")!)).toContain('"role":"student"');
  });

  it("login refuses a Supabase user with no Studiq profile", async () => {
    const id = randomUUID();
    ctx.users.set(id, { id, email: `${id}@test.dev`, metaRole: "teacher" });

    const res = await post("/api/auth/login", { email: `${id}@test.dev`, password: "x" });

    expect(res.status).toBe(403);
    expect(ctx.signOut).toHaveBeenCalled();
  });
});

describe("reject only acts on a pending student", () => {
  it("cannot reject an approved student", async () => {
    const id = await seedStudentOf(TEACHER, "approved");

    const res = await as(TEACHER, `/api/approvals/${id}/reject`, { method: "POST", body: "{}" });

    expect(res.status).toBe(409);
    expect(await statusOf(id)).toBe("approved");
  });

  it("cannot reject a teacher, including the real one", async () => {
    const other = await seedUser({ profileRole: "teacher" });

    expect((await as(other, `/api/approvals/${TEACHER}/reject`, { method: "POST", body: "{}" })).status).toBe(400);
    expect(await statusOf(TEACHER)).toBe("approved");
    expect((await as(TEACHER, "/api/approvals")).status).toBe(200);
  });

  it("returns 404 for an unknown user", async () => {
    const res = await as(TEACHER, `/api/approvals/${randomUUID()}/reject`, { method: "POST", body: "{}" });

    expect(res.status).toBe(404);
  });

  it("still rejects a pending student, as before", async () => {
    const id = await seedStudentOf(TEACHER, "pending");

    const res = await as(TEACHER, `/api/approvals/${id}/reject`, { method: "POST", body: "{}" });

    expect(res.status).toBe(200);
    expect(await statusOf(id)).toBe("rejected");
  });
});
