/**
 * Hidden topics: removing a course topic from ONE student's map (migration 036).
 *
 * The rule these tests guard: removing a topic changes only that student's
 * map. The syllabus and every other student keep it. The removed topic and
 * its subtopics can't be reached through any entry point for that student
 * (map, lesson creation, AI topic pick, locks), and restoring it brings back
 * whatever lessons and progress it still has. "Delete lessons" removes only
 * this student's lessons on that topic and its subtopics.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  TEACHER: "81818181-8181-8181-8181-818181818181",
  OTHER_TEACHER: "82828282-8282-8282-8282-828282828282",
  currentUser: "" as string,
  currentRole: "teacher" as "teacher" | "student",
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
    storage: { from: () => ({ remove: async () => ({ data: [], error: null }) }) },
  }),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { learningMapRoutes } from "./learning-map.js";
import { studentRoutes } from "./students.js";
import { coursesRoutes } from "./courses.js";
import { lessonRoutes } from "./lessons.js";
import { resolveTopic } from "../services/ai/resolve-topic.js";
import {
  profiles,
  teachers,
  students,
  courses,
  courseTopics,
  studentCourses,
  lessonSessions,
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

async function json(res: Response) {
  return (await res.json()) as any;
}

async function seedStudent(teacherId: string = ctx.TEACHER) {
  const id = randomUUID();
  await testDb
    .insert(profiles)
    .values({ id, role: "student", full_name: "S", email: `${id}@test.dev` });
  await testDb.insert(students).values({ id, teacher_id: teacherId });
  return id;
}

async function seedCourse(teacherId: string = ctx.TEACHER) {
  const id = randomUUID();
  await testDb.insert(courses).values({ id, teacher_id: teacherId, name: "C" });
  return id;
}

async function enroll(studentId: string, courseId: string) {
  await testDb
    .insert(studentCourses)
    .values({ student_id: studentId, course_id: courseId, is_active: true });
  await testDb
    .update(students)
    .set({ primary_course_id: courseId })
    .where(eq(students.id, studentId));
}

async function seedTopic(
  courseId: string,
  name: string,
  opts: {
    order_index?: number;
    parent?: string;
    is_locked?: boolean;
    prerequisites?: string[];
  } = {}
) {
  const id = randomUUID();
  await testDb.insert(courseTopics).values({
    id,
    course_id: courseId,
    name,
    order_index: opts.order_index ?? 0,
    parent_topic_id: opts.parent ?? null,
    is_locked: opts.is_locked ?? false,
    prerequisite_topic_ids: opts.prerequisites ?? [],
  });
  return id;
}

async function seedLesson(
  studentId: string,
  courseId: string,
  topicId: string | null,
  status: "active" | "completed" = "active"
) {
  const id = randomUUID();
  await testDb.insert(lessonSessions).values({
    id,
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    title: "L",
    course_id: courseId,
    topic_id: topicId,
    status,
  });
  return id;
}

async function hide(
  studentId: string,
  body: { course_id: string; topic_id: string; delete_lessons?: boolean },
  teacherId: string = ctx.TEACHER
) {
  asTeacher(teacherId);
  return studentRoutes.request(`/${studentId}/hidden-topics`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function restore(studentId: string, topicId: string, teacherId: string = ctx.TEACHER) {
  asTeacher(teacherId);
  return studentRoutes.request(`/${studentId}/hidden-topics/${topicId}`, {
    method: "DELETE",
  });
}

async function teacherMap(studentId: string, courseId: string) {
  asTeacher();
  const res = await learningMapRoutes.request(
    `/?student_id=${studentId}&course_id=${courseId}`
  );
  expect(res.status).toBe(200);
  return json(res);
}

async function studentMapRes(studentId: string, courseId: string) {
  asStudent(studentId);
  const res = await learningMapRoutes.request(`/?course_id=${courseId}`);
  expect(res.status).toBe(200);
  return res;
}

function flatten(topics: any[]): any[] {
  return topics.flatMap((t) => [t, ...flatten(t.children ?? [])]);
}
function ids(map: any): string[] {
  return flatten(map.topics).map((t) => t.id);
}

/**
 * Two students of the same teacher in the same course. Algebra has two
 * subtopics; both students are active so Option B doesn't touch locks.
 */
async function seedPair() {
  const courseId = await seedCourse();
  const a = await seedStudent();
  const b = await seedStudent();
  await enroll(a, courseId);
  await enroll(b, courseId);
  const algebra = await seedTopic(courseId, "Algebra", { order_index: 0 });
  const sub1 = await seedTopic(courseId, "Sub1", { parent: algebra, order_index: 0 });
  const sub2 = await seedTopic(courseId, "Sub2", { parent: algebra, order_index: 1 });
  const geometry = await seedTopic(courseId, "Geometry", { order_index: 1 });
  return { courseId, a, b, algebra, sub1, sub2, geometry };
}

beforeAll(async () => {
  await initTestDb();
  for (const id of [ctx.TEACHER, ctx.OTHER_TEACHER]) {
    await testDb
      .insert(profiles)
      .values({ id, role: "teacher", full_name: "T", email: `${id}@test.dev` });
    await testDb.insert(teachers).values({ id });
  }
});

beforeEach(() => asTeacher());

// ─── hide / restore ─────────────────────────────────────────────────────────

describe("hidden topics — only this student's map changes", () => {
  it("removes the topic and its subtopics for this student only", async () => {
    const { courseId, a, b, algebra, sub1, sub2, geometry } = await seedPair();
    expect((await hide(a, { course_id: courseId, topic_id: algebra })).status).toBe(200);

    expect(ids(await teacherMap(a, courseId))).toEqual([geometry]);
    // The student's own view too, by id anywhere in the response.
    const aText = await (await studentMapRes(a, courseId)).text();
    for (const t of [algebra, sub1, sub2]) expect(aText).not.toContain(t);

    // Another student and the syllabus keep everything.
    expect(ids(await teacherMap(b, courseId)).sort()).toEqual(
      [algebra, sub1, sub2, geometry].sort()
    );
    asTeacher();
    const syllabus = await json(await coursesRoutes.request(`/${courseId}`));
    expect(syllabus.topics.map((t: any) => t.id).sort()).toEqual(
      [algebra, sub1, sub2, geometry].sort()
    );
  });

  it("can remove a single subtopic", async () => {
    const { courseId, a, algebra, sub1, sub2, geometry } = await seedPair();
    await hide(a, { course_id: courseId, topic_id: sub1 });
    expect(ids(await teacherMap(a, courseId)).sort()).toEqual(
      [algebra, sub2, geometry].sort()
    );
  });

  it("restore brings the topic back with its lessons and progress", async () => {
    const { courseId, a, algebra, sub1 } = await seedPair();
    await seedLesson(a, courseId, sub1, "completed");
    const before = flatten((await teacherMap(a, courseId)).topics).find((t) => t.id === sub1);

    await hide(a, { course_id: courseId, topic_id: algebra });
    expect((await restore(a, algebra)).status).toBe(200);

    const after = flatten((await teacherMap(a, courseId)).topics).find((t) => t.id === sub1);
    expect(after.stats).toEqual(before.stats);
    expect(after.stats.lessons_completed).toBe(1);
    expect((await restore(a, algebra)).status).toBe(404); // nothing left to restore
  });

  it("lists removed topics for the teacher only, with this student's name", async () => {
    const { courseId, a, algebra, sub1 } = await seedPair();
    asTeacher();
    await studentRoutes.request(`/${a}/topic-name`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic_id: algebra, name: "Algebra for A" }),
    });
    await hide(a, { course_id: courseId, topic_id: sub1 });
    await hide(a, { course_id: courseId, topic_id: algebra });

    // sub1 comes back with its parent, so only the parent is listed.
    expect((await teacherMap(a, courseId)).hidden_topics).toEqual([
      { id: algebra, name: "Algebra for A" },
    ]);
    const studentView = await json(await studentMapRes(a, courseId));
    expect(studentView.hidden_topics).toBeUndefined();
  });

  it("still lists them when every topic is removed", async () => {
    const { courseId, a, algebra, geometry } = await seedPair();
    await hide(a, { course_id: courseId, topic_id: algebra });
    await hide(a, { course_id: courseId, topic_id: geometry });
    const map = await teacherMap(a, courseId);
    expect(map.topics).toEqual([]);
    expect(map.hidden_topics.map((h: any) => h.id)).toEqual([algebra, geometry]);
  });
});

// ─── no entry point reaches a removed topic ─────────────────────────────────

describe("hidden topics — blocked everywhere for that student", () => {
  it("isn't offered when creating a lesson, and can't be used for one", async () => {
    const { courseId, a, b, algebra, sub1 } = await seedPair();
    await hide(a, { course_id: courseId, topic_id: algebra });

    asTeacher();
    const forA = await json(await coursesRoutes.request(`/${courseId}?student_id=${a}`));
    const forAIds = forA.topics.map((t: any) => t.id);
    expect(forAIds).not.toContain(algebra);
    expect(forAIds).not.toContain(sub1);

    const create = (studentId: string, topicId: string) => {
      asTeacher();
      return lessonRoutes.request("/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          student_id: studentId,
          title: "T",
          course_id: courseId,
          topic_id: topicId,
        }),
      });
    };
    expect((await create(a, sub1)).status).toBe(404);
    expect((await create(b, sub1)).status).toBe(201); // B still has it
  });

  it("the AI topic pick never chooses it", async () => {
    const { courseId, a, algebra, sub1, geometry } = await seedPair();
    await hide(a, { course_id: courseId, topic_id: algebra });

    expect(await resolveTopic(a, { explicitTopicId: sub1 })).toEqual({
      ok: false,
      reason: "topic_mismatch",
    });
    expect(await resolveTopic(a)).toEqual({ ok: true, courseId, topicId: geometry });
  });

  it("can't be locked or unlocked while removed", async () => {
    const { courseId, a, algebra } = await seedPair();
    await hide(a, { course_id: courseId, topic_id: algebra });
    asTeacher();
    const res = await studentRoutes.request(`/${a}/topic-lock`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ topic_id: algebra, is_locked: false }),
    });
    expect(res.status).toBe(404);
  });

  it("a removed prerequisite doesn't keep a topic locked", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent();
    await enroll(a, courseId);
    const basics = await seedTopic(courseId, "Basics", { order_index: 0 });
    const advanced = await seedTopic(courseId, "Advanced", {
      order_index: 1,
      prerequisites: [basics],
    });
    await seedLesson(a, courseId, null); // active, so Option B stays out of it

    const lockedOf = async () =>
      flatten((await teacherMap(a, courseId)).topics).find((t) => t.id === advanced).locked;
    expect(await lockedOf()).toBe(true); // Basics not mastered yet
    await hide(a, { course_id: courseId, topic_id: basics });
    expect(await lockedOf()).toBe(false);
  });

  it("a brand-new student gets the first topic that wasn't removed", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent();
    await enroll(a, courseId);
    const first = await seedTopic(courseId, "First", { order_index: 0, is_locked: true });
    const second = await seedTopic(courseId, "Second", { order_index: 1, is_locked: true });
    await hide(a, { course_id: courseId, topic_id: first });

    const map = await teacherMap(a, courseId);
    expect(map.topics.map((t: any) => [t.id, t.locked])).toEqual([[second, false]]);
  });
});

// ─── deleting lessons ───────────────────────────────────────────────────────

describe("hidden topics — keep or delete the lessons", () => {
  async function lessonExists(id: string) {
    const rows = await testDb
      .select({ id: lessonSessions.id })
      .from(lessonSessions)
      .where(eq(lessonSessions.id, id));
    return rows.length === 1;
  }

  it("keeps the lessons by default", async () => {
    const { courseId, a, algebra, sub1 } = await seedPair();
    const l1 = await seedLesson(a, courseId, algebra);
    const l2 = await seedLesson(a, courseId, sub1);
    const res = await hide(a, { course_id: courseId, topic_id: algebra });
    expect(await json(res)).toEqual({ ok: true, deleted_lessons: 0 });
    expect(await lessonExists(l1)).toBe(true);
    expect(await lessonExists(l2)).toBe(true);
  });

  it("deletes only this student's lessons on the topic and its subtopics", async () => {
    const { courseId, a, b, algebra, sub1, sub2, geometry } = await seedPair();
    const mine = [
      await seedLesson(a, courseId, algebra),
      await seedLesson(a, courseId, sub1),
      await seedLesson(a, courseId, sub2),
    ];
    const otherTopic = await seedLesson(a, courseId, geometry);
    const noTopic = await seedLesson(a, courseId, null);
    const otherStudent = await seedLesson(b, courseId, sub1);

    const res = await hide(a, { course_id: courseId, topic_id: algebra, delete_lessons: true });
    expect(await json(res)).toEqual({ ok: true, deleted_lessons: 3 });

    const left = await testDb
      .select({ id: lessonSessions.id })
      .from(lessonSessions)
      .where(inArray(lessonSessions.id, [...mine, otherTopic, noTopic, otherStudent]));
    expect(left.map((r) => r.id).sort()).toEqual([otherTopic, noTopic, otherStudent].sort());
  });
});

// ─── who may hide what ──────────────────────────────────────────────────────

describe("hidden topics — authorization", () => {
  it("a personal topic is deleted, not hidden", async () => {
    const { courseId, a } = await seedPair();
    asTeacher();
    const personal = await json(
      await studentRoutes.request(`/${a}/topics`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ course_id: courseId, name: "Mine" }),
      })
    );
    expect((await hide(a, { course_id: courseId, topic_id: personal.id })).status).toBe(400);
  });

  it("another student's personal topic is a 404", async () => {
    const { courseId, a, b } = await seedPair();
    asTeacher();
    const bTopic = await json(
      await studentRoutes.request(`/${b}/topics`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ course_id: courseId, name: "B only" }),
      })
    );
    expect((await hide(a, { course_id: courseId, topic_id: bTopic.id })).status).toBe(404);
  });

  it("another teacher can't hide or restore", async () => {
    const { courseId, a, algebra } = await seedPair();
    expect(
      (await hide(a, { course_id: courseId, topic_id: algebra }, ctx.OTHER_TEACHER)).status
    ).toBe(404);
    await hide(a, { course_id: courseId, topic_id: algebra });
    expect((await restore(a, algebra, ctx.OTHER_TEACHER)).status).toBe(404);
    // Still hidden.
    expect(ids(await teacherMap(a, courseId))).not.toContain(algebra);
  });

  it("a student can't call it", async () => {
    const { courseId, a, algebra } = await seedPair();
    asStudent(a);
    const res = await studentRoutes.request(`/${a}/hidden-topics`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_id: courseId, topic_id: algebra }),
    });
    expect(res.status).toBe(403);
  });
});
