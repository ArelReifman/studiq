/**
 * A student's lesson responses never carry the teacher's private notes.
 *
 * `teacher_review_note` (what the teacher wrote about the solution) and
 * `ai_generation_context` (the AI's internal read of the student) sit on the
 * lesson row. No student screen shows them, but the whole row used to be sent,
 * so a student could read them in the browser's dev tools. The teacher still
 * gets the full row, and everything else a student sees is unchanged.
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
import { lessonRoutes } from "./lessons.js";
import { profiles, teachers, students, lessonSessions, homeworkItems, todoItems } from "../db/schema.js";

const TEACHER_ID = "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee";
const NOTE = "PRIVATE: confuses derivative with integral";
const CONTEXT = { weaknesses: ["PRIVATE-AI-READ"], learning_style: "visual" };

let studentId = "";
let otherStudentId = "";
let lessonId = "";

async function seedStudent(id: string) {
  await testDb.insert(profiles).values({ id, role: "student", full_name: "S", email: `${id}@test.dev` });
  await testDb.insert(students).values({ id, teacher_id: TEACHER_ID });
}

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({ id: TEACHER_ID, role: "teacher", full_name: "T", email: "t-notes@test.dev" });
  await testDb.insert(teachers).values({ id: TEACHER_ID });

  studentId = randomUUID();
  otherStudentId = randomUUID();
  await seedStudent(studentId);
  await seedStudent(otherStudentId);

  lessonId = randomUUID();
  await testDb.insert(lessonSessions).values({
    id: lessonId,
    student_id: studentId,
    teacher_id: TEACHER_ID,
    title: "Derivatives",
    description: "Chain rule",
    student_reflection: "It was hard",
    material_url: "https://example.test/m.pdf",
    teacher_review_note: NOTE,
    teacher_decision: "repeat",
    ai_generation_context: CONTEXT,
  });
  await testDb.insert(homeworkItems).values({ lesson_id: lessonId, student_id: studentId, title: "HW 1", order_index: 0 } as never);
  await testDb.insert(todoItems).values({ lesson_id: lessonId, student_id: studentId, title: "Todo 1", order_index: 0 } as never);
});

function as(id: string, role: "student" | "teacher") {
  ctx.USER_ID = id;
  ctx.ROLE = role;
}

describe("GET /lessons", () => {
  it("student: private notes are gone, everything else is still there", async () => {
    as(studentId, "student");
    const res = await lessonRoutes.request("/");
    expect(res.status).toBe(200);
    const [lesson] = (await res.json()) as Array<Record<string, unknown>>;

    expect(lesson).not.toHaveProperty("teacher_review_note");
    expect(lesson).not.toHaveProperty("ai_generation_context");
    expect(JSON.stringify(lesson)).not.toContain("PRIVATE");

    expect(lesson).toMatchObject({
      id: lessonId,
      title: "Derivatives",
      description: "Chain rule",
      student_reflection: "It was hard",
      material_url: "https://example.test/m.pdf",
      status: "active",
    });
    expect(lesson).toHaveProperty("teacher_decision", "repeat");
  });

  it("teacher: still receives the full row, notes included", async () => {
    as(TEACHER_ID, "teacher");
    const res = await lessonRoutes.request(`/?student_id=${studentId}`);
    expect(res.status).toBe(200);
    const [lesson] = (await res.json()) as Array<Record<string, unknown>>;

    expect(lesson).toMatchObject({ id: lessonId, teacher_review_note: NOTE, ai_generation_context: CONTEXT });
  });
});

describe("GET /lessons/:id", () => {
  it("student: private notes are gone; homework and todos still come with it", async () => {
    as(studentId, "student");
    const res = await lessonRoutes.request(`/${lessonId}`);
    expect(res.status).toBe(200);
    const lesson = (await res.json()) as Record<string, unknown> & { homework_items: unknown[]; todo_items: unknown[] };

    expect(lesson).not.toHaveProperty("teacher_review_note");
    expect(lesson).not.toHaveProperty("ai_generation_context");
    expect(JSON.stringify(lesson)).not.toContain("PRIVATE");

    expect(lesson).toMatchObject({ id: lessonId, title: "Derivatives", student_reflection: "It was hard" });
    expect(lesson.homework_items).toHaveLength(1);
    expect(lesson.todo_items).toHaveLength(1);
  });

  it("teacher: still receives the full row, notes included", async () => {
    as(TEACHER_ID, "teacher");
    const res = await lessonRoutes.request(`/${lessonId}`);
    expect(res.status).toBe(200);
    const lesson = (await res.json()) as Record<string, unknown>;

    expect(lesson).toMatchObject({ teacher_review_note: NOTE, ai_generation_context: CONTEXT });
  });

  it("another student is still refused, as before", async () => {
    as(otherStudentId, "student");
    const res = await lessonRoutes.request(`/${lessonId}`);
    expect(res.status).toBe(403);
  });
});
