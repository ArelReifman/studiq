/**
 * A student's difficulty-report responses never carry the teacher's note.
 *
 * `teacher_note` is what the teacher wrote about a difficulty report. No
 * student screen shows it, but the whole row used to be sent, so a student
 * could read it in the browser's dev tools. The teacher still gets the full
 * row, and everything else a student sees is unchanged.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const ctx = vi.hoisted(() => ({
  USER_ID: "" as string,
  ROLE: "student" as "student" | "teacher",
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.USER_ID);
    c.set("userRole", ctx.ROLE);
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { difficultyRoutes } from "./difficulties.js";
import { profiles, teachers, students, difficultyReports } from "../db/schema.js";

const TEACHER_ID = "ffffffff-ffff-ffff-ffff-ffffffffffff";
const NOTE = "PRIVATE: keeps mixing up the chain rule";

let studentId = "";
let otherStudentId = "";
let reportId = "";

async function seedStudent(id: string) {
  await testDb.insert(profiles).values({ id, role: "student", full_name: "S", email: `${id}@test.dev` });
  await testDb.insert(students).values({ id, teacher_id: TEACHER_ID });
}

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({ id: TEACHER_ID, role: "teacher", full_name: "T", email: "t-diff@test.dev" });
  await testDb.insert(teachers).values({ id: TEACHER_ID });
  studentId = randomUUID();
  otherStudentId = randomUUID();
  await seedStudent(studentId);
  await seedStudent(otherStudentId);

  reportId = randomUUID();
  await testDb.insert(difficultyReports).values({
    id: reportId,
    student_id: studentId,
    teacher_id: TEACHER_ID,
    source_type: "manual",
    source_id: randomUUID(),
    topic_tags: ["derivatives"],
    description: "I got stuck on question 3",
    reviewed: true,
    teacher_note: NOTE,
  });
});

function as(id: string, role: "student" | "teacher") {
  ctx.USER_ID = id;
  ctx.ROLE = role;
}

describe("GET /difficulties", () => {
  it("student: the teacher's note is gone, everything else is still there", async () => {
    as(studentId, "student");
    const res = await difficultyRoutes.request("/");
    expect(res.status).toBe(200);
    const [report] = (await res.json()) as Array<Record<string, unknown>>;

    expect(report).not.toHaveProperty("teacher_note");
    expect(JSON.stringify(report)).not.toContain("PRIVATE");
    expect(report).toMatchObject({
      id: reportId,
      description: "I got stuck on question 3",
      topic_tags: ["derivatives"],
      reviewed: true,
      source_type: "manual",
    });
  });

  it("teacher: still receives the note", async () => {
    as(TEACHER_ID, "teacher");
    const res = await difficultyRoutes.request(`/?student_id=${studentId}`);
    expect(res.status).toBe(200);
    const [report] = (await res.json()) as Array<Record<string, unknown>>;

    expect(report).toMatchObject({ id: reportId, teacher_note: NOTE });
  });
});

describe("GET /difficulties/:id", () => {
  it("student: the teacher's note is gone, everything else is still there", async () => {
    as(studentId, "student");
    const res = await difficultyRoutes.request(`/${reportId}`);
    expect(res.status).toBe(200);
    const report = (await res.json()) as Record<string, unknown>;

    expect(report).not.toHaveProperty("teacher_note");
    expect(JSON.stringify(report)).not.toContain("PRIVATE");
    expect(report).toMatchObject({ id: reportId, description: "I got stuck on question 3", reviewed: true });
  });

  it("teacher: still receives the note", async () => {
    as(TEACHER_ID, "teacher");
    const res = await difficultyRoutes.request(`/${reportId}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ teacher_note: NOTE });
  });

  it("another student is still refused, as before", async () => {
    as(otherStudentId, "student");
    expect((await difficultyRoutes.request(`/${reportId}`)).status).toBe(403);
  });
});

describe("PATCH /difficulties/:id", () => {
  it("the teacher can still write the note, and gets the saved row back", async () => {
    as(TEACHER_ID, "teacher");
    const res = await difficultyRoutes.request(`/${reportId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teacher_note: "updated note", reviewed: true }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ teacher_note: "updated note" });
  });

  it("a student still cannot write it", async () => {
    as(studentId, "student");
    const res = await difficultyRoutes.request(`/${reportId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ teacher_note: "hacked" }),
    });
    expect(res.status).toBe(403);
  });
});
