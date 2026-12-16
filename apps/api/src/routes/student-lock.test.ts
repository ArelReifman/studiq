/**
 * Manual lock with a reason, and the course request a locked student can send.
 *
 * The lock is the same mechanism as the 60-day re-approval (status 'pending',
 * the teacher approves again), with three additions this file guards:
 *   - the student only shows up on the approvals page once they try to come
 *     back, and the teacher is told once;
 *   - while locked they may ask to join a course (new, or one they took
 *     before), and approving enrolls them in it;
 *   - nothing else changes: courses, lessons and the existing approval flows
 *     behave exactly as before.
 *
 * Runs through the whole app under /api, as production serves it.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  users: new Map<string, { id: string; email: string }>(),
  telegram: [] as string[],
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
          ? { data: { user: { id: u.id, email: u.email, user_metadata: {} } }, error: null }
          : { data: { user: null }, error: { message: "invalid token" } };
      },
      signInWithPassword: async ({ email }: { email: string }) => {
        const u = [...ctx.users.values()].find((x) => x.email === email);
        if (!u) return { data: { session: null, user: null }, error: { message: "bad" } };
        return {
          data: { session: { access_token: u.id, refresh_token: "r" }, user: { id: u.id, email: u.email, user_metadata: {} } },
          error: null,
        };
      },
      signOut: async () => ({ error: null }),
    },
  }),
}));

vi.mock("../lib/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/notify.js")>()),
  notifyTelegram: async () => {},
  notifyTelegramAsync: (m: string) => ctx.telegram.push(m),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { createApp } from "../app.js";
import { profiles, teachers, students, studentAiProfiles, studentCourses, courses, lessonSessions } from "../db/schema.js";

const app = createApp("/api");
const DAY = 24 * 60 * 60 * 1000;

let TEACHER = "", OTHER_TEACHER = "", C1 = "", C2 = "", C_OTHER = "";

function as(token: string, path: string, init: { method?: string; body?: unknown } = {}) {
  return app.request(path, {
    method: init.method ?? "GET",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
}
const lock = (id: string, reason = "הקורס הסתיים", by = TEACHER) =>
  as(by, `/api/students/${id}/lock`, { method: "POST", body: { reason } });

async function seedTeacher() {
  const id = randomUUID();
  await testDb.insert(profiles).values({ id, role: "teacher", full_name: "T", email: `${id}@t.dev` });
  await testDb.insert(teachers).values({ id });
  ctx.users.set(id, { id, email: `${id}@t.dev` });
  return id;
}
async function seedCourse(teacherId: string, name: string) {
  const id = randomUUID();
  await testDb.insert(courses).values({ id, teacher_id: teacherId, name });
  return id;
}
/** An approved student of TEACHER, active in C1, with two lessons. */
async function seedStudent(opts: { status?: "approved" | "pending"; lastSeenDaysAgo?: number; signupCourse?: string } = {}) {
  const id = randomUUID();
  const email = `${id}@s.dev`;
  await testDb.insert(profiles).values({
    id, role: "student", full_name: "Noa <Student>", email,
    status: opts.status ?? "approved",
    last_seen_at: new Date(Date.now() - (opts.lastSeenDaysAgo ?? 0) * DAY),
    signup_course_id: opts.signupCourse ?? null,
  });
  await testDb.insert(students).values({ id, teacher_id: TEACHER, primary_course_id: C1, notes: "keep" });
  await testDb.insert(studentAiProfiles).values({ student_id: id });
  await testDb.insert(studentCourses).values({ student_id: id, course_id: C1 });
  await testDb.insert(lessonSessions).values([
    { student_id: id, teacher_id: TEACHER, title: "L1", course_id: C1 },
    { student_id: id, teacher_id: TEACHER, title: "L2", course_id: C1 },
  ]);
  ctx.users.set(id, { id, email });
  return id;
}
const profileOf = async (id: string) => (await testDb.select().from(profiles).where(eq(profiles.id, id)))[0]!;
const enrollments = async (id: string) =>
  (await testDb.select().from(studentCourses).where(eq(studentCourses.student_id, id)))
    .map((r) => `${r.course_id === C1 ? "C1" : r.course_id === C2 ? "C2" : "?"}:${r.is_active ? "active" : "archived"}`)
    .sort();
const lessonsOf = async (id: string) => (await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, id))).length;
const pendingIds = async () =>
  ((await (await as(TEACHER, "/api/approvals")).json()) as { pending: { id: string }[] }).pending.map((p) => p.id);
const approvalsCount = async () => ((await (await as(TEACHER, "/api/approvals/count")).json()) as { count: number }).count;
const approve = (id: string) => as(TEACHER, `/api/approvals/${id}/approve`, { method: "POST", body: {} });

beforeAll(async () => {
  await initTestDb();
  TEACHER = await seedTeacher();
  OTHER_TEACHER = await seedTeacher();
  C1 = await seedCourse(TEACHER, "Algebra 1");
  C2 = await seedCourse(TEACHER, "Calculus 2");
  C_OTHER = await seedCourse(OTHER_TEACHER, "Someone else's course");
});
beforeEach(() => {
  ctx.telegram.length = 0;
});

describe("locking a student", () => {
  it("puts them in 'pending' with the reason, and changes nothing else", async () => {
    const id = await seedStudent();

    const res = await lock(id, "הקורס הסתיים. פנה/י אל המורה.");

    expect(res.status).toBe(200);
    const p = await profileOf(id);
    expect(p).toMatchObject({ status: "pending", lock_reason: "הקורס הסתיים. פנה/י אל המורה.", reapproval_requested_at: null });
    expect(p.locked_at).toBeInstanceOf(Date);
    expect(await enrollments(id)).toEqual(["C1:active"]);
    expect(await lessonsOf(id)).toBe(2);
    expect(ctx.telegram).toHaveLength(0);
  });

  it("refuses another teacher's student, an empty reason and a non-approved student", async () => {
    const id = await seedStudent();
    expect((await lock(id, "x", OTHER_TEACHER)).status).toBe(404);
    expect((await lock(id, "   ")).status).toBe(400);
    expect((await profileOf(id)).status).toBe("approved");

    const pendingOne = await seedStudent({ status: "pending" });
    expect((await lock(pendingOne)).status).toBe(409);
  });

  it("shows the lock on the teacher's student page", async () => {
    const id = await seedStudent();
    await lock(id, "סיבה");

    const body = (await (await as(TEACHER, `/api/students/${id}`)).json()) as { status: string; lock_reason: string };

    expect(body).toMatchObject({ status: "pending", lock_reason: "סיבה" });
  });
});

describe("a locked student coming back", () => {
  it("stays off the approvals page until they try, then shows up and the teacher is told once", async () => {
    const id = await seedStudent();
    const before = await approvalsCount();
    await lock(id, "Course <ended>");

    expect(await pendingIds()).not.toContain(id);
    expect(await approvalsCount()).toBe(before);

    const [a, b] = await Promise.all([as(id, "/api/lessons"), as(id, "/api/lessons")]);
    expect([a.status, b.status]).toEqual([403, 403]);
    expect(await a.json()).toMatchObject({ status: "pending" });

    expect(await pendingIds()).toContain(id);
    expect(await approvalsCount()).toBe(before + 1);
    expect(ctx.telegram).toHaveLength(1);
    expect(ctx.telegram[0]).toContain("תלמיד נעול ניסה להיכנס");
    expect(ctx.telegram[0]).toContain("Course &lt;ended&gt;");
  });

  it("counts a login through the form as trying, and /auth/me carries the reason", async () => {
    const id = await seedStudent();
    await lock(id, "הקורס הסתיים");

    const res = await app.request("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: `${id}@s.dev`, password: "x" }),
    });
    expect(((await res.json()) as { user: { status: string } }).user.status).toBe("pending");
    expect((await profileOf(id)).reapproval_requested_at).toBeInstanceOf(Date);

    const me = (await (await as(id, "/api/auth/me")).json()) as { profile: { lock_reason: string } };
    expect(me.profile.lock_reason).toBe("הקורס הסתיים");
  });

  it("is not touched by the 60-day check", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 100 });
    await lock(id);

    await as(id, "/api/lessons");

    expect(ctx.telegram).toHaveLength(1);
    expect(ctx.telegram[0]).toContain("תלמיד נעול");
    expect((await profileOf(id)).lock_reason).toBe("הקורס הסתיים");
  });
});

describe("course request from the lock page", () => {
  it("lists only the teacher's courses, marking the ones the student had", async () => {
    const id = await seedStudent();
    await lock(id);

    const res = await as(id, "/api/auth/course-request");

    expect(res.status).toBe(200);
    const body = (await res.json()) as { courses: { id: string; taken: boolean }[]; requested: unknown };
    expect(body.courses).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: C1, taken: true }), expect.objectContaining({ id: C2, taken: false })])
    );
    expect(body.courses.map((c) => c.id)).not.toContain(C_OTHER);
    expect(body.requested).toBeNull();
  });

  it("saves a request for a new course, tells the teacher, and shows it on the approvals page", async () => {
    const id = await seedStudent();
    await lock(id);
    await as(id, "/api/lessons"); // tries to come back
    ctx.telegram.length = 0;

    expect((await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C_OTHER } })).status).toBe(404);
    const res = await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C2 } });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ requested: { id: C2, taken: false } });
    expect(ctx.telegram).toHaveLength(1);
    expect(ctx.telegram[0]).toContain("מבקש להצטרף לקורס");
    const row = ((await (await as(TEACHER, "/api/approvals")).json()) as {
      pending: { id: string; requested_course_name: string; requested_course_repeat: boolean; lock_reason: string }[];
    }).pending.find((p) => p.id === id)!;
    expect(row).toMatchObject({ requested_course_name: "Calculus 2", requested_course_repeat: false, lock_reason: "הקורס הסתיים" });
  });

  it("marks a course the student had before as a repeat", async () => {
    const id = await seedStudent();
    await lock(id);

    const res = await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C1 } });

    expect(await res.json()).toMatchObject({ requested: { id: C1, taken: true } });
    expect(ctx.telegram.at(-1)).toContain("מבקש לחזור על קורס");
  });

  it("is only for a locked student", async () => {
    const approved = await seedStudent();
    const back60 = await seedStudent({ lastSeenDaysAgo: 70 });
    await as(back60, "/api/lessons"); // flips to pending, no lock reason

    for (const id of [approved, back60]) {
      expect((await as(id, "/api/auth/course-request")).status).toBe(403);
      expect((await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C2 } })).status).toBe(403);
    }
  });
});

describe("approving a locked student", () => {
  it("with a new course: enrolls them, makes it primary, keeps the old course and lessons", async () => {
    const id = await seedStudent();
    await lock(id);
    await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C2 } });

    expect((await approve(id)).status).toBe(200);

    expect(await enrollments(id)).toEqual(["C1:active", "C2:active"]);
    const [s] = await testDb.select().from(students).where(eq(students.id, id));
    expect(s).toMatchObject({ primary_course_id: C2, notes: "keep" });
    expect(await lessonsOf(id)).toBe(2);
    const p = await profileOf(id);
    expect(p).toMatchObject({ status: "approved", lock_reason: null, locked_at: null, requested_course_id: null, course_requested_at: null });
    expect((await as(id, "/api/lessons")).status).toBe(200);
  });

  it("with a repeat of an archived course: brings it back without a duplicate row", async () => {
    const id = await seedStudent();
    await testDb.update(studentCourses).set({ is_active: false })
      .where(and(eq(studentCourses.student_id, id), eq(studentCourses.course_id, C1)));
    await lock(id);
    await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C1 } });

    await approve(id);

    expect(await enrollments(id)).toEqual(["C1:active"]);
  });

  it("with no request: just unlocks, courses untouched", async () => {
    const id = await seedStudent();
    expect((await lock(id)).status).toBe(200);
    expect((await as(id, "/api/lessons")).status).toBe(403);

    expect((await approve(id)).status).toBe(200);

    expect(await enrollments(id)).toEqual(["C1:active"]);
    expect(await profileOf(id)).toMatchObject({ status: "approved", lock_reason: null, locked_at: null });
    expect((await as(id, "/api/lessons")).status).toBe(200);
  });
});

describe("unlocking from the student page", () => {
  it("restores access even before the student tried, without adding a course", async () => {
    const id = await seedStudent();
    await lock(id);
    await as(id, "/api/auth/course-request", { method: "POST", body: { course_id: C2 } });

    const res = await as(TEACHER, `/api/students/${id}/unlock`, { method: "POST" });

    expect(res.status).toBe(200);
    expect(await profileOf(id)).toMatchObject({ status: "approved", lock_reason: null, requested_course_id: null });
    expect(await enrollments(id)).toEqual(["C1:active"]);
    expect((await as(id, "/api/lessons")).status).toBe(200);
  });

  it("refuses a student who is not locked, and another teacher", async () => {
    const id = await seedStudent();
    expect((await as(TEACHER, `/api/students/${id}/unlock`, { method: "POST" })).status).toBe(409);
    await lock(id);
    expect((await as(OTHER_TEACHER, `/api/students/${id}/unlock`, { method: "POST" })).status).toBe(404);
    expect((await profileOf(id)).status).toBe("pending");
  });
});

describe("existing flows are unchanged", () => {
  it("approving a student back after 60 days still does not touch courses", async () => {
    const id = await seedStudent({ lastSeenDaysAgo: 70, signupCourse: C2 });
    await as(id, "/api/lessons"); // flips to pending

    await approve(id);

    expect(await enrollments(id)).toEqual(["C1:active"]);
  });

  it("approving a brand-new signup still enrolls them in their signup course", async () => {
    const id = randomUUID();
    await testDb.insert(profiles).values({ id, role: "student", full_name: "New", email: `${id}@s.dev`, status: "pending", signup_course_id: C2 });

    await approve(id);

    expect(await enrollments(id)).toEqual(["C2:active"]);
  });
});
