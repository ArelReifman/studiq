/**
 * Inactivity re-approval: a student idle for more than 60 days goes back to
 * 'pending', the teacher approves them again, and nothing of theirs is lost.
 *
 * These tests run the REAL auth middleware, login route and approvals route
 * against the in-memory database. Only Supabase Auth (who owns which token)
 * and Telegram are faked. They also pin down the behavior that existed
 * before this feature: approving a brand-new signup still creates their
 * student rows, rejected accounts stay locked out, and active students pass.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  TEACHER: "93939393-9393-9393-9393-939393939393",
  // token → user, as Supabase Auth would resolve it
  users: new Map<string, { id: string; email: string; role: "teacher" | "student" }>(),
  notify: vi.fn(),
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
          ? { data: { user: { id: u.id, email: u.email, user_metadata: { role: u.role } } }, error: null }
          : { data: { user: null }, error: { message: "invalid token" } };
      },
      signInWithPassword: async ({ email }: { email: string }) => {
        const u = [...ctx.users.values()].find((x) => x.email === email);
        if (!u) return { data: { session: null, user: null }, error: { message: "bad" } };
        return {
          data: {
            session: { access_token: u.id, refresh_token: "refresh" },
            user: { id: u.id, email: u.email, user_metadata: { role: u.role, full_name: "S" } },
          },
          error: null,
        };
      },
      signOut: async () => ({ error: null }),
    },
  }),
}));

vi.mock("./notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notify.js")>()),
  notifyTelegramAsync: ctx.notify,
}));

import { Hono } from "hono";
import { initTestDb, testDb } from "../test/pglite-db.js";
import { authMiddleware } from "../middleware/auth.js";
import { authRoutes } from "../routes/auth.js";
import { approvalsRoutes } from "../routes/approvals.js";
import { createApp } from "../app.js";
import {
  applyInactivityGate,
  INACTIVITY_LIMIT_DAYS,
  type InactivityProfile,
} from "./inactivity.js";
import {
  profiles,
  teachers,
  students,
  studentAiProfiles,
  studentCourses,
  courses,
  lessonSessions,
} from "../db/schema.js";

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

const app = new Hono()
  .route("/auth", authRoutes)
  .route("/approvals", approvalsRoutes)
  // Stands in for any protected route in the app.
  .get("/protected", authMiddleware, (c) => c.json({ ok: true }));

function call(path: string, token: string, init: RequestInit = {}) {
  return app.request(path, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
  });
}

async function seedStudent(opts: {
  lastSeenDaysAgo: number | null;
  status?: "pending" | "approved" | "rejected";
}) {
  const id = randomUUID();
  const email = `${id}@test.dev`;
  await testDb.insert(profiles).values({
    id,
    role: "student",
    full_name: "Returning <Student>",
    email,
    status: opts.status ?? "approved",
    created_at: new Date(Date.now() - 400 * DAY),
    last_seen_at:
      opts.lastSeenDaysAgo === null ? null : new Date(Date.now() - opts.lastSeenDaysAgo * DAY),
  });
  await testDb.insert(students).values({
    id,
    teacher_id: ctx.TEACHER,
    grade_level: "B",
    notes: "keep me",
  });
  await testDb.insert(studentAiProfiles).values({ student_id: id });
  await testDb.insert(lessonSessions).values({
    student_id: id,
    teacher_id: ctx.TEACHER,
    title: "Lesson 1",
  });
  ctx.users.set(id, { id, email, role: "student" });
  return id;
}

async function profileOf(id: string) {
  const [p] = await testDb.select().from(profiles).where(eq(profiles.id, id));
  return p!;
}

async function gateInput(id: string): Promise<InactivityProfile> {
  const p = await profileOf(id);
  return {
    id: p.id,
    role: p.role,
    status: p.status,
    last_seen_at: p.last_seen_at,
    full_name: p.full_name,
    email: p.email,
    lock_reason: p.lock_reason,
    reapproval_requested_at: p.reapproval_requested_at,
  };
}

/** Everything the student owns, to prove nothing was lost or duplicated. */
async function studentData(id: string) {
  const [s] = await testDb.select().from(students).where(eq(students.id, id));
  const ai = await testDb.select().from(studentAiProfiles).where(eq(studentAiProfiles.student_id, id));
  const lessons = await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, id));
  return {
    teacher_id: s?.teacher_id,
    grade_level: s?.grade_level,
    notes: s?.notes,
    aiProfiles: ai.length,
    lessons: lessons.length,
  };
}

const KEPT = { teacher_id: ctx.TEACHER, grade_level: "B", notes: "keep me", aiProfiles: 1, lessons: 1 };

beforeAll(async () => {
  await initTestDb();
  await testDb
    .insert(profiles)
    .values({ id: ctx.TEACHER, role: "teacher", full_name: "T", email: "t@test.dev" });
  await testDb.insert(teachers).values({ id: ctx.TEACHER });
  ctx.users.set(ctx.TEACHER, { id: ctx.TEACHER, email: "t@test.dev", role: "teacher" });
});

beforeEach(() => {
  ctx.notify.mockClear();
});

describe("applyInactivityGate", () => {
  it("uses a 60 day limit", () => {
    expect(INACTIVITY_LIMIT_DAYS).toBe(60);
  });

  it("sends a student idle for 61 days back to pending, keeping all their data", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 61 });

    expect(await applyInactivityGate(await gateInput(id))).toBe("pending");

    const p = await profileOf(id);
    expect(p.status).toBe("pending");
    expect(p.reapproval_requested_at).toBeInstanceOf(Date);
    expect(await studentData(id)).toEqual(KEPT);

    expect(ctx.notify).toHaveBeenCalledTimes(1);
    const message = ctx.notify.mock.calls[0]![0] as string;
    expect(message).toContain("ממתין לאישור מחדש");
    expect(message).toContain("לפני 61 ימים");
    // The name goes through the Telegram HTML escaper.
    expect(message).toContain("Returning &lt;Student&gt;");
  });

  it("notifies the teacher once when two requests arrive together", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 90 });
    const stale = await gateInput(id);

    const results = await Promise.all([applyInactivityGate(stale), applyInactivityGate(stale)]);

    expect(results).toEqual(["pending", "pending"]);
    expect(ctx.notify).toHaveBeenCalledTimes(1);
  });

  it("keeps a student idle for 59 days approved and refreshes last_seen_at", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 59 });
    const before = Date.now();

    expect(await applyInactivityGate(await gateInput(id))).toBe("approved");

    const p = await profileOf(id);
    expect(p.status).toBe("approved");
    expect(p.last_seen_at!.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("does not rewrite last_seen_at for a student seen two hours ago", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: null });
    const twoHoursAgo = new Date(Date.now() - 2 * HOUR);
    await testDb.update(profiles).set({ last_seen_at: twoHoursAgo }).where(eq(profiles.id, id));

    expect(await applyInactivityGate(await gateInput(id))).toBe("approved");

    expect((await profileOf(id)).last_seen_at!.getTime()).toBe(twoHoursAgo.getTime());
  });

  it("starts the clock for a student with no last_seen_at yet", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: null });

    expect(await applyInactivityGate(await gateInput(id))).toBe("approved");

    expect((await profileOf(id)).last_seen_at).toBeInstanceOf(Date);
    expect((await profileOf(id)).status).toBe("approved");
  });

  it("never touches a teacher, however long they were away", async () => {
    await testDb
      .update(profiles)
      .set({ last_seen_at: new Date(Date.now() - 200 * DAY) })
      .where(eq(profiles.id, ctx.TEACHER));

    expect(await applyInactivityGate(await gateInput(ctx.TEACHER))).toBe("approved");

    expect((await profileOf(ctx.TEACHER)).status).toBe("approved");
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("leaves pending and rejected students exactly as they are", async () => {
    const pendingId = await seedStudent({ lastSeenDaysAgo: 100, status: "pending" });
    const rejectedId = await seedStudent({ lastSeenDaysAgo: 100, status: "rejected" });

    expect(await applyInactivityGate(await gateInput(pendingId))).toBe("pending");
    expect(await applyInactivityGate(await gateInput(rejectedId))).toBe("rejected");

    expect((await profileOf(pendingId)).reapproval_requested_at).toBeNull();
    expect((await profileOf(rejectedId)).status).toBe("rejected");
    expect(ctx.notify).not.toHaveBeenCalled();
  });
});

describe("through the API", () => {
  it("blocks a returning student with a saved session and tells the pending page why", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 75 });

    const blocked = await call("/protected", id);
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ status: "pending" });

    // /auth/me stays reachable while pending, and carries the reason.
    const me = await call("/auth/me", id);
    expect(me.status).toBe(200);
    const body = (await me.json()) as { status: string; profile: { reapproval_requested_at: string | null } };
    expect(body.status).toBe("pending");
    expect(body.profile.reapproval_requested_at).not.toBeNull();
  });

  it("lets an active student through", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 3 });

    expect((await call("/protected", id)).status).toBe(200);
  });

  it("still locks out a rejected student", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 1, status: "rejected" });

    const res = await call("/protected", id);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ status: "rejected" });
  });

  it("returns 'pending' from login, so the login page routes to the pending screen", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 120 });

    const res = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${id}@test.dev`, password: "whatever" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { status: string } };
    expect(body.user.status).toBe("pending");
    expect(res.headers.get("set-cookie")).toContain("studiq-user=");
    expect(decodeURIComponent(res.headers.get("set-cookie")!)).toContain('"status":"pending"');
  });

  it("logs an active student in as approved, as before", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 5 });

    const res = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${id}@test.dev`, password: "whatever" }),
    });

    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { status: string } }).user.status).toBe("approved");
  });

  it("lists a returning student above an older new signup, with their dates", async () => {
    const newSignup = randomUUID();
    await testDb.insert(profiles).values({
      id: newSignup,
      role: "student",
      full_name: "New",
      email: `${newSignup}@test.dev`,
      status: "pending",
      created_at: new Date(Date.now() - 1 * DAY),
    });
    const returning = await seedStudent({ lastSeenDaysAgo: 80 });
    await call("/protected", returning); // flips to pending now

    const res = await call("/approvals", ctx.TEACHER);
    expect(res.status).toBe(200);
    const { pending } = (await res.json()) as {
      pending: { id: string; reapproval_requested_at: string | null; last_seen_at: string | null }[];
    };
    const ids = pending.map((p) => p.id);
    expect(ids.indexOf(returning)).toBeLessThan(ids.indexOf(newSignup));

    const row = pending.find((p) => p.id === returning)!;
    expect(row.reapproval_requested_at).not.toBeNull();
    expect(row.last_seen_at).not.toBeNull();
    expect(pending.find((p) => p.id === newSignup)!.reapproval_requested_at).toBeNull();
  });

  it("approving a returning student restores access with every row intact", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 65 });
    expect((await call("/protected", id)).status).toBe(403);

    const approve = await call(`/approvals/${id}/approve`, ctx.TEACHER, {
      method: "POST",
      // The teacher's form fields are ignored for an existing student.
      body: JSON.stringify({ grade_level: "Z", notes: "overwrite?" }),
    });
    expect(approve.status).toBe(200);

    const p = await profileOf(id);
    expect(p.status).toBe("approved");
    expect(p.reapproval_requested_at).toBeNull();
    expect(Date.now() - p.last_seen_at!.getTime()).toBeLessThan(60 * 1000);
    expect(await studentData(id)).toEqual(KEPT);

    // The very next request goes through: the clock was restarted.
    expect((await call("/protected", id)).status).toBe(200);
    expect((await profileOf(id)).status).toBe("approved");
  });

  // Production serves the API inside Next.js under /api
  // (apps/web/src/app/api/[...path]/route.ts → createApp("/api")), so the
  // middleware sees "/api/auth/me", not "/auth/me". The pending page polls
  // that route to learn it was approved and to show the returning message.
  it("lets a pending student check their status under the /api prefix used in production", async () => {
    const prod = createApp("/api");
    const id = await seedStudent({ lastSeenDaysAgo: 70 });
    const auth = { headers: { Authorization: `Bearer ${id}` } };

    const me = await prod.request("/api/auth/me", auth);
    expect(me.status).toBe(200);
    const body = (await me.json()) as { status: string; profile: { reapproval_requested_at: string | null } };
    expect(body.status).toBe("pending");
    expect(body.profile.reapproval_requested_at).not.toBeNull();

    // Everything else stays closed while pending, with or without the prefix.
    expect((await prod.request("/api/lessons", auth)).status).toBe(403);
    expect((await prod.request("/api/api/auth/me", auth)).status).not.toBe(200);
  });

  it("still creates the student rows when approving a brand-new signup", async () => {
    const courseId = randomUUID();
    await testDb.insert(courses).values({ id: courseId, teacher_id: ctx.TEACHER, name: "C" });
    const id = randomUUID();
    await testDb.insert(profiles).values({
      id,
      role: "student",
      full_name: "Fresh",
      email: `${id}@test.dev`,
      status: "pending",
      signup_course_id: courseId,
    });
    ctx.users.set(id, { id, email: `${id}@test.dev`, role: "student" });

    const approve = await call(`/approvals/${id}/approve`, ctx.TEACHER, {
      method: "POST",
      body: JSON.stringify({ grade_level: "A", notes: "new" }),
    });
    expect(approve.status).toBe(200);

    const [s] = await testDb.select().from(students).where(eq(students.id, id));
    expect(s).toMatchObject({ teacher_id: ctx.TEACHER, grade_level: "A", notes: "new", primary_course_id: courseId });
    const enrolled = await testDb.select().from(studentCourses).where(eq(studentCourses.student_id, id));
    expect(enrolled).toHaveLength(1);
    expect((await profileOf(id)).last_seen_at).toBeInstanceOf(Date);
    expect((await call("/protected", id)).status).toBe(200);
  });
});
