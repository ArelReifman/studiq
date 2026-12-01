import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const ctx = vi.hoisted(() => ({
  USER_ID: "" as string,
  ROLE: "student" as "student" | "teacher",
}));

// Route db → in-memory pglite.
vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

// Impersonate whoever ctx points at; requireRole is a pass-through.
vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.USER_ID);
    c.set("userRole", ctx.ROLE);
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { profileRoutes } from "./profile.js";
import { profiles, teachers, students } from "../db/schema.js";

const TEACHER_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TEACHER_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

async function seedTeacher(id: string) {
  await testDb.insert(profiles).values({
    id,
    role: "teacher",
    full_name: "Teacher",
    email: `${id}@test.dev`,
  });
  await testDb.insert(teachers).values({ id });
}

async function seedStudent(studentId: string, teacherId: string) {
  await testDb.insert(profiles).values({
    id: studentId,
    role: "student",
    full_name: "Test Student",
    email: `${studentId}@test.dev`,
  });
  await testDb.insert(students).values({ id: studentId, teacher_id: teacherId });
}

describe("GET /profile/teacher", () => {
  beforeAll(async () => {
    await initTestDb();
    await seedTeacher(TEACHER_A);
    await seedTeacher(TEACHER_B);
  });

  it("returns the logged-in student's teacher id", async () => {
    const sid = randomUUID();
    await seedStudent(sid, TEACHER_A);

    ctx.USER_ID = sid;
    ctx.ROLE = "student";
    const res = await profileRoutes.request("/teacher");

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ teacher_id: TEACHER_A });
  });

  it("is scoped to the caller, never another student's teacher", async () => {
    const studentA = randomUUID();
    const studentB = randomUUID();
    await seedStudent(studentA, TEACHER_A);
    await seedStudent(studentB, TEACHER_B);

    ctx.USER_ID = studentB;
    ctx.ROLE = "student";
    const res = await profileRoutes.request("/teacher");

    expect(await res.json()).toEqual({ teacher_id: TEACHER_B });
  });

  it("returns 404 when the caller has no student row", async () => {
    ctx.USER_ID = randomUUID();
    ctx.ROLE = "student";
    const res = await profileRoutes.request("/teacher");

    expect(res.status).toBe(404);
  });
});
