/**
 * DELETE /students/:id: removing a student completely.
 *
 * The rule these tests guard: after a delete, no row anywhere still belongs
 * to the student, their login is deleted (so the same email can register
 * again as a brand-new pending student), their files are removed, and only
 * their UPCOMING lessons are taken off the teacher's Google Calendar. Another
 * student of the same teacher is left exactly as it was. If the login can't
 * be deleted the student stays, so the teacher can retry.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, or } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  TEACHER: "91919191-9191-9191-9191-919191919191",
  OTHER_TEACHER: "92929292-9292-9292-9292-929292929292",
  currentUser: "" as string,
  currentRole: "teacher" as "teacher" | "student",
  deleteUser: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  deleteCalendarEvent: vi.fn(),
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.currentUser);
    c.set("userRole", ctx.currentRole);
    await next();
  },
  requireRole: (role: "teacher" | "student") => async (c: any, next: any) => {
    if (c.get("userRole") !== role) return c.json({ error: "Forbidden" }, 403);
    await next();
  },
}));

vi.mock("../lib/supabase.js", () => ({
  createAdminSupabase: () => ({
    auth: { admin: { deleteUser: ctx.deleteUser } },
    storage: { from: () => ({ list: ctx.list, remove: ctx.remove }) },
  }),
}));

vi.mock("../services/google-calendar.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/google-calendar.js")>()),
  deleteCalendarEvent: ctx.deleteCalendarEvent,
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { studentRoutes } from "./students.js";
import {
  profiles,
  teachers,
  students,
  courses,
  courseTopics,
  studentCourses,
  studentAiProfiles,
  lessonSessions,
  homeworkItems,
  todoItems,
  difficultyReports,
  teacherAiFeedback,
  studentReports,
  lessonBookings,
  learningResources,
  activityEvents,
} from "../db/schema.js";

// ─── helpers ────────────────────────────────────────────────────────────────

function asTeacher(id: string = ctx.TEACHER) {
  ctx.currentUser = id;
  ctx.currentRole = "teacher";
}
function asStudent(id: string) {
  ctx.currentUser = id;
  ctx.currentRole = "student";
}

function del(studentId: string) {
  return studentRoutes.request(`/${studentId}`, { method: "DELETE" });
}

async function seedCourse() {
  const id = randomUUID();
  await testDb.insert(courses).values({ id, teacher_id: ctx.TEACHER, name: "C" });
  return id;
}

async function seedStudent(courseId: string) {
  const id = randomUUID();
  await testDb
    .insert(profiles)
    .values({ id, role: "student", full_name: "S", email: `${id}@test.dev` });
  await testDb.insert(students).values({ id, teacher_id: ctx.TEACHER });
  await testDb.insert(studentAiProfiles).values({ student_id: id });
  await testDb
    .insert(studentCourses)
    .values({ student_id: id, course_id: courseId, is_active: true });
  return id;
}

/**
 * A student with a bit of everything: a lesson with a file, homework, a todo,
 * a difficulty report, AI feedback, a progress report, a personal topic with
 * a resource, activity, and bookings (upcoming, past, cancelled, and one
 * lesson whose first part has already started).
 */
async function seedFullHistory(studentId: string, courseId: string) {
  const lessonId = randomUUID();
  await testDb.insert(lessonSessions).values({
    id: lessonId,
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    title: "L",
    course_id: courseId,
    material_name: "worksheet.PDF",
  });

  const hwId = randomUUID();
  await testDb.insert(homeworkItems).values({
    id: hwId,
    lesson_id: lessonId,
    student_id: studentId,
    title: "HW",
  });
  await testDb.insert(todoItems).values({
    lesson_id: lessonId,
    student_id: studentId,
    title: "TODO",
  });
  await testDb.insert(difficultyReports).values({
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    source_type: "homework",
    source_id: hwId,
  });
  await testDb.insert(teacherAiFeedback).values({
    teacher_id: ctx.TEACHER,
    student_id: studentId,
    feedback_type: "general",
    content: "F",
    source_lesson_id: lessonId,
  });
  await testDb.insert(studentReports).values({
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    period_start: "2026-01-01",
    period_end: "2026-01-31",
  });

  const topicId = randomUUID();
  await testDb.insert(courseTopics).values({
    id: topicId,
    course_id: courseId,
    name: "Personal",
    student_id: studentId,
  });
  const resourcePath = `resources/${ctx.TEACHER}/${courseId}/${randomUUID()}.pdf`;
  await testDb.insert(learningResources).values({
    teacher_id: ctx.TEACHER,
    course_id: courseId,
    topic_id: topicId,
    title: "R",
    file_name: "r.pdf",
    file_url: "https://x/r.pdf",
    storage_path: resourcePath,
    file_type: "pdf",
  });

  await testDb.insert(activityEvents).values([
    { event_type: "lesson.opened", student_id: studentId, actor_id: studentId },
    { event_type: "auth.login_succeeded", student_id: null, actor_id: studentId },
  ]);

  const booking = (
    date: string,
    start_time: string,
    status: "approved" | "cancelled",
    gcal_event_id: string
  ) => ({
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    date,
    start_time,
    end_time: start_time.replace(":00", ":30"),
    status,
    gcal_event_id,
  });
  await testDb.insert(lessonBookings).values([
    // One upcoming lesson split into two parts that share one event.
    booking("2099-01-01", "10:00", "approved", "evt-upcoming"),
    booking("2099-01-01", "11:00", "approved", "evt-upcoming"),
    // Already happened: stays on the calendar as history.
    booking("2020-01-01", "10:00", "approved", "evt-past"),
    // Started already (its first part is in the past): left alone.
    booking("2020-01-01", "12:00", "approved", "evt-started"),
    booking("2099-01-01", "12:00", "approved", "evt-started"),
    // Cancelled: not on the calendar any more.
    booking("2099-01-02", "10:00", "cancelled", "evt-cancelled"),
  ]);

  return { lessonId, topicId, resourcePath };
}

/** How many rows in every student-owned table still point at this student. */
async function leftovers(studentId: string) {
  const count = async (rows: Promise<unknown[]>) => (await rows).length;
  return {
    profiles: await count(testDb.select().from(profiles).where(eq(profiles.id, studentId))),
    students: await count(testDb.select().from(students).where(eq(students.id, studentId))),
    aiProfiles: await count(
      testDb.select().from(studentAiProfiles).where(eq(studentAiProfiles.student_id, studentId))
    ),
    courses: await count(
      testDb.select().from(studentCourses).where(eq(studentCourses.student_id, studentId))
    ),
    lessons: await count(
      testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, studentId))
    ),
    homework: await count(
      testDb.select().from(homeworkItems).where(eq(homeworkItems.student_id, studentId))
    ),
    todos: await count(testDb.select().from(todoItems).where(eq(todoItems.student_id, studentId))),
    difficulties: await count(
      testDb.select().from(difficultyReports).where(eq(difficultyReports.student_id, studentId))
    ),
    feedback: await count(
      testDb.select().from(teacherAiFeedback).where(eq(teacherAiFeedback.student_id, studentId))
    ),
    reports: await count(
      testDb.select().from(studentReports).where(eq(studentReports.student_id, studentId))
    ),
    topics: await count(
      testDb.select().from(courseTopics).where(eq(courseTopics.student_id, studentId))
    ),
    bookings: await count(
      testDb.select().from(lessonBookings).where(eq(lessonBookings.student_id, studentId))
    ),
    activity: await count(
      testDb
        .select()
        .from(activityEvents)
        .where(
          or(eq(activityEvents.student_id, studentId), eq(activityEvents.actor_id, studentId))
        )
    ),
  };
}

const NOTHING_LEFT = {
  profiles: 0,
  students: 0,
  aiProfiles: 0,
  courses: 0,
  lessons: 0,
  homework: 0,
  todos: 0,
  difficulties: 0,
  feedback: 0,
  reports: 0,
  topics: 0,
  bookings: 0,
  activity: 0,
};

beforeAll(async () => {
  await initTestDb();
  for (const id of [ctx.TEACHER, ctx.OTHER_TEACHER]) {
    await testDb
      .insert(profiles)
      .values({ id, role: "teacher", full_name: "T", email: `${id}@test.dev` });
    await testDb.insert(teachers).values({ id });
  }
});

beforeEach(() => {
  asTeacher();
  ctx.deleteUser.mockReset().mockResolvedValue({ data: {}, error: null });
  ctx.list.mockReset().mockImplementation(async (folder: string) => ({
    data: [{ name: folder.startsWith("homework/") ? "hw.pdf" : "sol.png" }],
    error: null,
  }));
  ctx.remove.mockReset().mockResolvedValue({ data: [], error: null });
  ctx.deleteCalendarEvent.mockReset().mockResolvedValue(undefined);
});

// ─── tests ──────────────────────────────────────────────────────────────────

describe("DELETE /students/:id", () => {
  it("removes every row of the student and leaves another student untouched", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    const b = await seedStudent(courseId);
    await seedFullHistory(a, courseId);
    await seedFullHistory(b, courseId);
    const before = await leftovers(b);

    const res = await del(a);

    expect(res.status).toBe(200);
    expect(await leftovers(a)).toEqual(NOTHING_LEFT);
    expect(await leftovers(b)).toEqual(before);
  });

  it("keeps another student's feedback that points at a deleted lesson, minus the link", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    const b = await seedStudent(courseId);
    const { lessonId } = await seedFullHistory(a, courseId);
    const feedbackId = randomUUID();
    await testDb.insert(teacherAiFeedback).values({
      id: feedbackId,
      teacher_id: ctx.TEACHER,
      student_id: b,
      feedback_type: "general",
      content: "about a's lesson",
      source_lesson_id: lessonId,
    });

    expect((await del(a)).status).toBe(200);

    const [row] = await testDb
      .select()
      .from(teacherAiFeedback)
      .where(eq(teacherAiFeedback.id, feedbackId));
    expect(row?.source_lesson_id).toBeNull();
  });

  it("deletes the login exactly once, for this student", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);

    expect((await del(a)).status).toBe(200);

    expect(ctx.deleteUser).toHaveBeenCalledTimes(1);
    expect(ctx.deleteUser).toHaveBeenCalledWith(a);
  });

  it("removes only upcoming calendar events, each once", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    await seedFullHistory(a, courseId);

    expect((await del(a)).status).toBe(200);

    expect(ctx.deleteCalendarEvent).toHaveBeenCalledTimes(1);
    expect(ctx.deleteCalendarEvent).toHaveBeenCalledWith(ctx.TEACHER, "evt-upcoming");
  });

  it("removes the student's files: lesson material, homework, solutions, personal resources", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    const { lessonId, resourcePath } = await seedFullHistory(a, courseId);

    expect((await del(a)).status).toBe(200);

    expect(ctx.remove).toHaveBeenCalledTimes(1);
    const removed = ctx.remove.mock.calls[0]![0] as string[];
    expect(removed.sort()).toEqual(
      [
        `lessons/${ctx.TEACHER}/${lessonId}.pdf`,
        resourcePath,
        `homework/${a}/hw.pdf`,
        `solutions/${a}/sol.png`,
      ].sort()
    );
  });

  it("still succeeds when the calendar or the file storage fails", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    await seedFullHistory(a, courseId);
    ctx.deleteCalendarEvent.mockRejectedValue(new Error("calendar down"));
    ctx.remove.mockRejectedValue(new Error("storage down"));

    const res = await del(a);

    expect(res.status).toBe(200);
    expect(await leftovers(a)).toEqual(NOTHING_LEFT);
  });

  it("treats a login that is already gone as deleted", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    ctx.deleteUser.mockResolvedValue({
      data: null,
      error: { status: 404, message: "User not found" },
    });

    expect((await del(a)).status).toBe(200);
    expect(await leftovers(a)).toEqual(NOTHING_LEFT);
  });

  it("keeps the student when the login can't be deleted, so the teacher can retry", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    const { lessonId } = await seedFullHistory(a, courseId);
    ctx.deleteUser.mockResolvedValueOnce({
      data: null,
      error: { status: 500, message: "boom" },
    });

    const first = await del(a);
    expect(first.status).toBe(500);
    const [still] = await testDb.select().from(students).where(eq(students.id, a));
    expect(still).toBeDefined();
    const [lesson] = await testDb
      .select()
      .from(lessonSessions)
      .where(eq(lessonSessions.id, lessonId));
    expect(lesson).toBeDefined();
    expect(ctx.remove).not.toHaveBeenCalled();
    expect(ctx.deleteCalendarEvent).not.toHaveBeenCalled();

    // Second try goes through.
    const retry = await del(a);
    expect(retry.status).toBe(200);
    expect(await leftovers(a)).toEqual(NOTHING_LEFT);
  });

  it("returns 404 to another teacher and deletes nothing", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);
    await seedFullHistory(a, courseId);
    const before = await leftovers(a);

    asTeacher(ctx.OTHER_TEACHER);
    const res = await del(a);

    expect(res.status).toBe(404);
    expect(await leftovers(a)).toEqual(before);
    expect(ctx.deleteUser).not.toHaveBeenCalled();
  });

  it("returns 403 to a student", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent(courseId);

    asStudent(a);
    const res = await del(a);

    expect(res.status).toBe(403);
    asTeacher();
    const [still] = await testDb.select().from(students).where(eq(students.id, a));
    expect(still).toBeDefined();
    expect(ctx.deleteUser).not.toHaveBeenCalled();
  });
});
