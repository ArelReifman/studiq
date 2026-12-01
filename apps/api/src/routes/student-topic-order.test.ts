/**
 * Per-student topic order (migration 035).
 *
 * The rule these tests guard: reordering topics for one student changes
 * only that student's map. Never another student's, never the syllabus.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";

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

import { initTestDb, testDb } from "../test/pglite-db.js";
import { learningMapRoutes } from "./learning-map.js";
import { studentRoutes } from "./students.js";
import { coursesRoutes } from "./courses.js";
import {
  profiles,
  teachers,
  students,
  courses,
  courseTopics,
  studentCourses,
  studentTopicOrder,
} from "../db/schema.js";

function asTeacher(id: string = ctx.TEACHER) {
  ctx.currentUser = id;
  ctx.currentRole = "teacher";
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

async function topic(
  courseId: string,
  name: string,
  order_index: number,
  parent: string | null = null
) {
  const id = randomUUID();
  await testDb.insert(courseTopics).values({
    id,
    course_id: courseId,
    name,
    order_index,
    parent_topic_id: parent,
    is_locked: true,
  });
  return id;
}

async function putOrder(
  studentId: string,
  body: { course_id: string; parent_topic_id: string | null; topic_ids: string[] },
  teacherId: string = ctx.TEACHER
) {
  asTeacher(teacherId);
  return studentRoutes.request(`/${studentId}/topic-order`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function studentMap(studentId: string, courseId: string) {
  ctx.currentUser = studentId;
  ctx.currentRole = "student";
  const res = await learningMapRoutes.request(`/?course_id=${courseId}`);
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

async function teacherMap(studentId: string, courseId: string) {
  asTeacher();
  const res = await learningMapRoutes.request(
    `/?student_id=${studentId}&course_id=${courseId}`
  );
  expect(res.status).toBe(200);
  return (await res.json()) as any;
}

const rootNames = (map: any) => map.topics.map((t: any) => t.name);

/** Two students in one course with topics A, B, C (B has subtopics B1, B2). */
async function seed() {
  const courseId = await seedCourse();
  const s1 = await seedStudent();
  const s2 = await seedStudent();
  await enroll(s1, courseId);
  await enroll(s2, courseId);
  const a = await topic(courseId, "A", 0);
  const b = await topic(courseId, "B", 1);
  const c = await topic(courseId, "C", 2);
  const b1 = await topic(courseId, "B1", 0, b);
  const b2 = await topic(courseId, "B2", 1, b);
  return { courseId, s1, s2, a, b, c, b1, b2 };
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

describe("per-student topic order", () => {
  it("reorders top-level topics for one student only", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    const res = await putOrder(s1, {
      course_id: courseId,
      parent_topic_id: null,
      topic_ids: [c, a, b],
    });
    expect(res.status).toBe(200);

    expect(rootNames(await studentMap(s1, courseId))).toEqual(["C", "A", "B"]);
    expect(rootNames(await studentMap(s2, courseId))).toEqual(["A", "B", "C"]);

    // The syllabus is untouched.
    asTeacher();
    const syllabus = (await (await coursesRoutes.request(`/${courseId}/tree`)).json()) as any;
    expect(syllabus.topics.map((t: any) => t.name)).toEqual(["A", "B", "C"]);
    const rows = await testDb
      .select({ order_index: courseTopics.order_index })
      .from(courseTopics)
      .where(eq(courseTopics.id, c));
    expect(rows[0]!.order_index).toBe(2);
  });

  it("reorders subtopics inside their parent for one student only", async () => {
    const { courseId, s1, s2, b, b1, b2 } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: b, topic_ids: [b2, b1] });

    const sub = (map: any) =>
      map.topics.find((t: any) => t.id === b).children.map((x: any) => x.name);
    expect(sub(await studentMap(s1, courseId))).toEqual(["B2", "B1"]);
    expect(sub(await studentMap(s2, courseId))).toEqual(["B1", "B2"]);
  });

  it("a topic added to the syllabus later goes to the end for a reordered student", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, b, a] });
    // New syllabus topic placed FIRST in the course.
    await testDb
      .update(courseTopics)
      .set({ order_index: 10 })
      .where(eq(courseTopics.id, c));
    const z = await topic(courseId, "Z", -1);

    expect(rootNames(await studentMap(s1, courseId))).toEqual(["C", "B", "A", "Z"]);
    // The other student follows the syllabus (Z first).
    expect(rootNames(await studentMap(s2, courseId))[0]).toBe("Z");
    expect(z).toBeTruthy();
  });

  it("personal topics can be reordered among course topics", async () => {
    const { courseId, s1, a, b, c } = await seed();
    asTeacher();
    const created = await studentRoutes.request(`/${s1}/topics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_id: courseId, name: "P" }),
    });
    const p = ((await created.json()) as any).id as string;

    await putOrder(s1, {
      course_id: courseId,
      parent_topic_id: null,
      topic_ids: [p, a, b, c],
    });
    expect(rootNames(await studentMap(s1, courseId))).toEqual(["P", "A", "B", "C"]);
  });

  it("the auto-unlock for a student with no lessons follows their order", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, a, b] });

    const unlocked = (map: any) =>
      map.topics.filter((t: any) => !t.locked).map((t: any) => t.name);
    expect(unlocked(await studentMap(s1, courseId))).toEqual(["C"]);
    expect(unlocked(await studentMap(s2, courseId))).toEqual(["A"]);
  });

  it("GET /courses/:id?student_id= follows that student's order", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, a, b] });
    asTeacher();
    const forS1 = (await (
      await coursesRoutes.request(`/${courseId}/tree?student_id=${s1}`)
    ).json()) as any;
    const forS2 = (await (
      await coursesRoutes.request(`/${courseId}/tree?student_id=${s2}`)
    ).json()) as any;
    expect(forS1.topics.map((t: any) => t.name)).toEqual(["C", "A", "B"]);
    expect(forS2.topics.map((t: any) => t.name)).toEqual(["A", "B", "C"]);
  });

  it("has_custom_order is on the teacher's view only", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, a, b] });
    expect((await teacherMap(s1, courseId)).has_custom_order).toBe(true);
    expect((await teacherMap(s2, courseId)).has_custom_order).toBe(false);
    expect("has_custom_order" in (await studentMap(s1, courseId))).toBe(false);
  });

  it("reset returns this student to the course order, nobody else", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, a, b] });
    await putOrder(s2, { course_id: courseId, parent_topic_id: null, topic_ids: [b, c, a] });

    asTeacher();
    const res = await studentRoutes.request(`/${s1}/topic-order?course_id=${courseId}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);
    expect(rootNames(await studentMap(s1, courseId))).toEqual(["A", "B", "C"]);
    expect(rootNames(await studentMap(s2, courseId))).toEqual(["B", "C", "A"]);
  });
});

describe("per-student topic order — validation and authorization", () => {
  it("must list exactly the topics at that level", async () => {
    const { courseId, s1, a, b, c, b1 } = await seed();
    const bad = [
      [a, b], // missing one
      [a, b, c, b1], // subtopic from another level
      [a, b, b], // duplicate
      [a, b, c, randomUUID()], // unknown id
    ];
    for (const topic_ids of bad) {
      const res = await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids });
      expect(res.status).toBe(400);
    }
    const rows = await testDb
      .select()
      .from(studentTopicOrder)
      .where(eq(studentTopicOrder.student_id, s1));
    expect(rows).toEqual([]);
  });

  it("can't include another student's personal topic", async () => {
    const { courseId, s1, s2, a, b, c } = await seed();
    asTeacher();
    const created = await studentRoutes.request(`/${s2}/topics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_id: courseId, name: "S2-only" }),
    });
    const p2 = ((await created.json()) as any).id as string;
    const res = await putOrder(s1, {
      course_id: courseId,
      parent_topic_id: null,
      topic_ids: [p2, a, b, c],
    });
    expect(res.status).toBe(400);
  });

  it("another teacher can't reorder or reset", async () => {
    const { courseId, s1, a, b, c } = await seed();
    const res = await putOrder(
      s1,
      { course_id: courseId, parent_topic_id: null, topic_ids: [c, b, a] },
      ctx.OTHER_TEACHER
    );
    expect(res.status).toBe(404);

    await putOrder(s1, { course_id: courseId, parent_topic_id: null, topic_ids: [c, b, a] });
    asTeacher(ctx.OTHER_TEACHER);
    const del = await studentRoutes.request(`/${s1}/topic-order?course_id=${courseId}`, {
      method: "DELETE",
    });
    expect(del.status).toBe(404);
    expect(rootNames(await studentMap(s1, courseId))).toEqual(["C", "B", "A"]);
  });

  it("can't reorder in a course the student isn't active in", async () => {
    const { s1 } = await seed();
    const other = await seedCourse();
    const x = await topic(other, "X", 0);
    const res = await putOrder(s1, { course_id: other, parent_topic_id: null, topic_ids: [x] });
    expect(res.status).toBe(404);
  });
});
