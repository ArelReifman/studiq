/**
 * Personal topics & per-student topic names (migration 034).
 *
 * The rule these tests guard: a personal topic, its name, a custom name and
 * anything attached to them exist ONLY for their own student. Never on
 * another student's map, never in the course syllabus, never reachable
 * through another student's id, and never writable by another teacher.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  TEACHER: "71717171-7171-7171-7171-717171717171",
  OTHER_TEACHER: "72727272-7272-7272-7272-727272727272",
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
    storage: {
      from: () => ({
        createSignedUploadUrl: async (path: string) => ({
          data: { signedUrl: `https://fake.local/${path}`, token: "t", path },
          error: null,
        }),
        getPublicUrl: (path: string) => ({
          data: { publicUrl: `https://fake.local/${path}` },
        }),
      }),
    },
  }),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { learningMapRoutes } from "./learning-map.js";
import { studentRoutes } from "./students.js";
import { coursesRoutes } from "./courses.js";
import { lessonRoutes } from "./lessons.js";
import { learningResourcesRoutes } from "./learning-resources.js";
import { resolveTopic } from "../services/ai/resolve-topic.js";
import { getLearningMap } from "../services/learning-map.js";
import {
  profiles,
  teachers,
  students,
  courses,
  courseTopics,
  studentCourses,
  lessonSessions,
  studentTopicNames,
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

async function seedStudent(teacherId: string = ctx.TEACHER) {
  const id = randomUUID();
  await testDb.insert(profiles).values({
    id,
    role: "student",
    full_name: "S",
    email: `${id}@test.dev`,
  });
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

async function seedCourseTopic(
  courseId: string,
  name: string,
  opts: { order_index?: number; parent?: string; is_locked?: boolean } = {}
) {
  const id = randomUUID();
  await testDb.insert(courseTopics).values({
    id,
    course_id: courseId,
    name,
    order_index: opts.order_index ?? 0,
    parent_topic_id: opts.parent ?? null,
    is_locked: opts.is_locked ?? false,
  });
  return id;
}

/** Any lesson in the course, so the "brand-new student" auto-lock rule
 *  doesn't interfere with lock assertions. */
async function markActive(studentId: string, courseId: string) {
  await testDb.insert(lessonSessions).values({
    id: randomUUID(),
    student_id: studentId,
    teacher_id: ctx.TEACHER,
    title: "L",
    course_id: courseId,
    status: "active",
  });
}

async function json(res: Response) {
  return (await res.json()) as any;
}

async function addPersonalTopic(
  studentId: string,
  body: { course_id: string; name: string; parent_topic_id?: string | null }
) {
  asTeacher();
  return studentRoutes.request(`/${studentId}/topics`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function setTopicName(
  studentId: string,
  body: { topic_id: string; name: string | null },
  teacherId: string = ctx.TEACHER
) {
  asTeacher(teacherId);
  return studentRoutes.request(`/${studentId}/topic-name`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** The map as the student themselves sees it. */
async function studentMap(studentId: string, courseId: string) {
  asStudent(studentId);
  const res = await learningMapRoutes.request(`/?course_id=${courseId}`);
  expect(res.status).toBe(200);
  return res;
}

/** The map of a student as their teacher sees it. */
async function teacherMap(studentId: string, courseId: string) {
  asTeacher();
  const res = await learningMapRoutes.request(
    `/?student_id=${studentId}&course_id=${courseId}`
  );
  expect(res.status).toBe(200);
  return json(res);
}

function flatten(topics: any[]): any[] {
  return topics.flatMap((t) => [t, ...flatten(t.children ?? [])]);
}

function names(topics: any[]): string[] {
  return flatten(topics).map((t) => t.name);
}

/** Two students of the same teacher in the same course. */
async function seedPair() {
  const courseId = await seedCourse();
  const a = await seedStudent();
  const b = await seedStudent();
  await enroll(a, courseId);
  await enroll(b, courseId);
  const algebra = await seedCourseTopic(courseId, "Algebra", { order_index: 0 });
  const geometry = await seedCourseTopic(courseId, "Geometry", { order_index: 1 });
  return { courseId, a, b, algebra, geometry };
}

beforeAll(async () => {
  await initTestDb();
  for (const id of [ctx.TEACHER, ctx.OTHER_TEACHER]) {
    await testDb.insert(profiles).values({
      id,
      role: "teacher",
      full_name: "T",
      email: `${id}@test.dev`,
    });
    await testDb.insert(teachers).values({ id });
  }
});

beforeEach(() => asTeacher());

// ─── visibility ─────────────────────────────────────────────────────────────

describe("personal topics — visibility", () => {
  it("shows a personal topic only on its own student's map", async () => {
    const { courseId, a, b } = await seedPair();
    const res = await addPersonalTopic(a, { course_id: courseId, name: "A-only" });
    expect(res.status).toBe(201);

    const aText = await (await studentMap(a, courseId)).text();
    const bText = await (await studentMap(b, courseId)).text();
    expect(aText).toContain("A-only");
    // Not by name, and not by id either.
    const topicId = (await json(res)).id as string;
    expect(bText).not.toContain("A-only");
    expect(bText).not.toContain(topicId);

    // The teacher's view of B doesn't have it either.
    expect(names((await teacherMap(b, courseId)).topics)).not.toContain("A-only");
  });

  it("puts a personal subtopic under its parent, only for that student", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    await addPersonalTopic(a, {
      course_id: courseId,
      name: "A-sub",
      parent_topic_id: algebra,
    });

    const aMap = await json(await studentMap(a, courseId));
    const aAlgebra = aMap.topics.find((t: any) => t.id === algebra);
    expect(aAlgebra.children.map((c: any) => c.name)).toEqual(["A-sub"]);

    const bMap = await json(await studentMap(b, courseId));
    const bAlgebra = bMap.topics.find((t: any) => t.id === algebra);
    expect(bAlgebra.children).toEqual([]);
  });

  it("keeps the syllabus order and puts personal topics at the end", async () => {
    const { courseId, a } = await seedPair();
    await addPersonalTopic(a, { course_id: courseId, name: "P1" });
    await addPersonalTopic(a, { course_id: courseId, name: "P2" });
    // A course topic added AFTER the personal ones still comes before them.
    await seedCourseTopic(courseId, "Calculus", { order_index: 2 });

    const map = await json(await studentMap(a, courseId));
    expect(map.topics.map((t: any) => t.name)).toEqual([
      "Algebra",
      "Geometry",
      "Calculus",
      "P1",
      "P2",
    ]);
  });

  it("never sends the personal-topic markers to the student", async () => {
    const { courseId, a, algebra } = await seedPair();
    await addPersonalTopic(a, { course_id: courseId, name: "Mine" });
    await setTopicName(a, { topic_id: algebra, name: "My algebra" });

    const text = await (await studentMap(a, courseId)).text();
    expect(text).not.toContain("is_personal");
    expect(text).not.toContain("original_name");
    // The course name behind the custom name isn't sent either.
    expect(text).not.toContain('"Algebra"');

    // The teacher's view does carry them.
    const t = flatten((await teacherMap(a, courseId)).topics);
    expect(t.find((x) => x.name === "Mine").is_personal).toBe(true);
    const renamed = t.find((x) => x.id === algebra);
    expect(renamed.name).toBe("My algebra");
    expect(renamed.original_name).toBe("Algebra");
    expect(renamed.is_personal).toBe(false);
  });

  it("report generation (getLearningMap without forTeacher) has no markers", async () => {
    const { courseId, a } = await seedPair();
    await addPersonalTopic(a, { course_id: courseId, name: "Mine" });
    const map = await getLearningMap(courseId, a);
    const t = flatten(map!.topics);
    expect(t.map((x) => x.name)).toContain("Mine");
    expect(t.every((x) => x.is_personal === undefined)).toBe(true);
  });

  it("the syllabus (GET /courses/:id and /tree) never includes personal topics", async () => {
    const { courseId, a, algebra } = await seedPair();
    await addPersonalTopic(a, { course_id: courseId, name: "A-only" });
    await addPersonalTopic(a, {
      course_id: courseId,
      name: "A-sub",
      parent_topic_id: algebra,
    });
    await setTopicName(a, { topic_id: algebra, name: "A-name" });

    asTeacher();
    for (const path of [`/${courseId}`, `/${courseId}/tree`]) {
      const text = await (await coursesRoutes.request(path)).text();
      expect(text).not.toContain("A-only");
      expect(text).not.toContain("A-sub");
      expect(text).not.toContain("A-name");
      expect(text).toContain("Algebra");
    }
  });

  it("GET /courses/:id?student_id= adds only that student's topics and names", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    await addPersonalTopic(a, { course_id: courseId, name: "A-only" });
    await addPersonalTopic(b, { course_id: courseId, name: "B-only" });
    await setTopicName(a, { topic_id: algebra, name: "A-name" });

    asTeacher();
    const forA = await json(await coursesRoutes.request(`/${courseId}?student_id=${a}`));
    const aNames = forA.topics.map((t: any) => t.name);
    expect(aNames).toEqual(["A-name", "Geometry", "A-only"]);

    const forB = await json(await coursesRoutes.request(`/${courseId}?student_id=${b}`));
    const bNames = forB.topics.map((t: any) => t.name);
    expect(bNames).toEqual(["Algebra", "Geometry", "B-only"]);

    const tree = await json(
      await coursesRoutes.request(`/${courseId}/tree?student_id=${a}`)
    );
    expect(JSON.stringify(tree)).not.toContain("B-only");
  });

  it("GET /courses/:id?student_id= with another teacher's student → 404", async () => {
    const { courseId } = await seedPair();
    const stranger = await seedStudent(ctx.OTHER_TEACHER);
    asTeacher();
    const res = await coursesRoutes.request(`/${courseId}?student_id=${stranger}`);
    expect(res.status).toBe(404);
  });

  it("a custom name applies to that student only", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    const res = await setTopicName(a, { topic_id: algebra, name: "A-name" });
    expect(res.status).toBe(200);

    const aNames = names((await json(await studentMap(a, courseId))).topics);
    const bText = await (await studentMap(b, courseId)).text();
    expect(aNames).toContain("A-name");
    expect(aNames).not.toContain("Algebra");
    expect(bText).not.toContain("A-name");
    expect(bText).toContain("Algebra");
  });

  it("restoring the original name removes the override", async () => {
    const { courseId, a, algebra } = await seedPair();
    await setTopicName(a, { topic_id: algebra, name: "A-name" });
    await setTopicName(a, { topic_id: algebra, name: null });

    expect(names((await json(await studentMap(a, courseId))).topics)).toContain(
      "Algebra"
    );
    const rows = await testDb
      .select()
      .from(studentTopicNames)
      .where(eq(studentTopicNames.student_id, a));
    expect(rows).toEqual([]);
  });
});

// ─── other entry points can't reach another student's topic ────────────────

describe("personal topics — no cross-student access", () => {
  it("resolveTopic rejects another student's personal topic", async () => {
    const { courseId, a, b } = await seedPair();
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;

    expect(await resolveTopic(a, { explicitTopicId: bTopic })).toEqual({
      ok: false,
      reason: "topic_mismatch",
    });
    expect(await resolveTopic(b, { explicitTopicId: bTopic })).toEqual({
      ok: true,
      courseId,
      topicId: bTopic,
    });
  });

  it("resolveTopic's fallback never picks another student's personal topic", async () => {
    const courseId = await seedCourse();
    const a = await seedStudent();
    const b = await seedStudent();
    await enroll(a, courseId);
    await enroll(b, courseId);
    // Only locked course topics → the only unlocked topic is B's personal one.
    await seedCourseTopic(courseId, "Locked", { is_locked: true });
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;

    expect(await resolveTopic(a)).toEqual({ ok: true, courseId, topicId: null });
    expect(await resolveTopic(b)).toEqual({ ok: true, courseId, topicId: bTopic });
  });

  it("a lesson can't be created for A on B's personal topic", async () => {
    const { courseId, a, b } = await seedPair();
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;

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

    expect((await create(a, bTopic)).status).toBe(404);
    expect((await create(a, aTopic)).status).toBe(201);
  });

  it("a lesson can't be created on another teacher's topic", async () => {
    const { a } = await seedPair();
    const otherCourse = await seedCourse(ctx.OTHER_TEACHER);
    const otherTopic = await seedCourseTopic(otherCourse, "X");
    asTeacher();
    const res = await lessonRoutes.request("/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ student_id: a, title: "T", topic_id: otherTopic }),
    });
    expect(res.status).toBe(404);
  });

  it("a material on a personal topic must be scoped to that same student", async () => {
    const { courseId, a, b } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;

    const sign = (studentId: string | null) => {
      asTeacher();
      return learningResourcesRoutes.request("/sign", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          file_name: "f.pdf",
          content_type: "application/pdf",
          size: 100,
          course_id: courseId,
          topic_id: aTopic,
          student_id: studentId,
        }),
      });
    };

    // Course-wide (every student) or for B → refused.
    expect((await sign(null)).status).toBe(404);
    expect((await sign(b)).status).toBe(404);
    // For A → allowed.
    expect((await sign(a)).status).toBe(200);
  });

  it("a lock override can't target another student's personal topic", async () => {
    const { courseId, a, b } = await seedPair();
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;
    asTeacher();
    const put = (sid: string) =>
      studentRoutes.request(`/${sid}/topic-lock`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic_id: bTopic, is_locked: true }),
      });
    expect((await put(a)).status).toBe(404);
    expect((await put(b)).status).toBe(200);
  });

  it("a syllabus topic can't hang under, or depend on, a personal topic", async () => {
    const { courseId, a } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;

    asTeacher();
    const post = (body: object) =>
      coursesRoutes.request(`/${courseId}/topics`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "New", ...body }),
      });
    expect((await post({ parent_topic_id: aTopic })).status).toBe(404);
    expect((await post({ prerequisite_topic_ids: [aTopic] })).status).toBe(404);
    expect((await post({})).status).toBe(201);
  });
});

// ─── the personal-topic routes themselves ──────────────────────────────────

describe("personal topic routes — authorization and scope", () => {
  it("another teacher can't add, rename, delete or rename-for a student", async () => {
    const { courseId, a, algebra } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;

    asTeacher(ctx.OTHER_TEACHER);
    const post = await studentRoutes.request(`/${a}/topics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ course_id: courseId, name: "X" }),
    });
    const patch = await studentRoutes.request(`/${a}/topics/${aTopic}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "X" }),
    });
    const del = await studentRoutes.request(`/${a}/topics/${aTopic}`, {
      method: "DELETE",
    });
    const rename = await setTopicName(
      a,
      { topic_id: algebra, name: "X" },
      ctx.OTHER_TEACHER
    );
    expect([post.status, patch.status, del.status, rename.status]).toEqual([
      404, 404, 404, 404,
    ]);
    expect(names((await teacherMap(a, courseId)).topics)).toContain("A-only");
  });

  it("can't add to a course the student isn't active in", async () => {
    const { a } = await seedPair();
    const otherCourse = await seedCourse();
    const res = await addPersonalTopic(a, { course_id: otherCourse, name: "X" });
    expect(res.status).toBe(404);
  });

  it("a parent must be a top-level topic this student sees", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;
    const sub = await seedCourseTopic(courseId, "Sub", { parent: algebra });

    const under = (parent: string) =>
      addPersonalTopic(a, { course_id: courseId, name: "X", parent_topic_id: parent });
    expect((await under(bTopic)).status).toBe(404); // another student's
    expect((await under(sub)).status).toBe(404); // not top-level
    expect((await under(algebra)).status).toBe(201);
  });

  it("starts unlocked for its student", async () => {
    const { courseId, a } = await seedPair();
    await markActive(a, courseId);
    const id = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "Open" })
    )).id;
    const t = flatten((await teacherMap(a, courseId)).topics).find((x) => x.id === id);
    expect(t.locked).toBe(false);
  });

  it("rename and delete work only on this student's own personal topics", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    const bTopic = (await json(
      await addPersonalTopic(b, { course_id: courseId, name: "B-only" })
    )).id;

    asTeacher();
    // B's topic through A's id → 404, and nothing changes.
    const patch = await studentRoutes.request(`/${a}/topics/${bTopic}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hacked" }),
    });
    const del = await studentRoutes.request(`/${a}/topics/${bTopic}`, {
      method: "DELETE",
    });
    // A course topic through the personal routes → 404.
    const patchCourse = await studentRoutes.request(`/${a}/topics/${algebra}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hacked" }),
    });
    const delCourse = await studentRoutes.request(`/${a}/topics/${algebra}`, {
      method: "DELETE",
    });
    expect([patch.status, del.status, patchCourse.status, delCourse.status]).toEqual(
      [404, 404, 404, 404]
    );
    const bNames = names((await teacherMap(b, courseId)).topics);
    expect(bNames).toContain("B-only");
    expect(bNames).toContain("Algebra");
  });

  it("syllabus routes can't edit or delete a personal topic", async () => {
    const { courseId, a } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;
    asTeacher();
    const patch = await coursesRoutes.request(`/${courseId}/topics/${aTopic}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Hacked" }),
    });
    const del = await coursesRoutes.request(`/${courseId}/topics/${aTopic}`, {
      method: "DELETE",
    });
    expect([patch.status, del.status]).toEqual([404, 404]);
    expect(names((await teacherMap(a, courseId)).topics)).toContain("A-only");
  });

  it("a custom name can only be set on a course topic", async () => {
    const { courseId, a } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "A-only" })
    )).id;
    expect((await setTopicName(a, { topic_id: aTopic, name: "X" })).status).toBe(404);
  });

  it("renaming a personal topic renames it and that student's lesson titles", async () => {
    const { courseId, a } = await seedPair();
    const aTopic = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "Old" })
    )).id;
    const lessonId = randomUUID();
    await testDb.insert(lessonSessions).values({
      id: lessonId,
      student_id: a,
      teacher_id: ctx.TEACHER,
      title: "Old — 2026-12-01",
      course_id: courseId,
      topic_id: aTopic,
      status: "active",
    });

    asTeacher();
    const res = await studentRoutes.request(`/${a}/topics/${aTopic}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "New" }),
    });
    expect(res.status).toBe(200);
    expect(names((await teacherMap(a, courseId)).topics)).toContain("New");
    const [lesson] = await testDb
      .select({ title: lessonSessions.title })
      .from(lessonSessions)
      .where(eq(lessonSessions.id, lessonId));
    expect(lesson!.title).toBe("New — 2026-12-01");
  });

  it("a custom name rewrites only that student's lesson titles", async () => {
    const { courseId, a, b, algebra } = await seedPair();
    const lesson = async (sid: string) => {
      const id = randomUUID();
      await testDb.insert(lessonSessions).values({
        id,
        student_id: sid,
        teacher_id: ctx.TEACHER,
        title: "Algebra — 2026-12-01",
        course_id: courseId,
        topic_id: algebra,
        status: "active",
      });
      return id;
    };
    const la = await lesson(a);
    const lb = await lesson(b);

    await setTopicName(a, { topic_id: algebra, name: "A-name" });
    const title = async (id: string) =>
      (
        await testDb
          .select({ title: lessonSessions.title })
          .from(lessonSessions)
          .where(eq(lessonSessions.id, id))
      )[0]!.title;
    expect(await title(la)).toBe("A-name — 2026-12-01");
    expect(await title(lb)).toBe("Algebra — 2026-12-01");

    await setTopicName(a, { topic_id: algebra, name: null });
    expect(await title(la)).toBe("Algebra — 2026-12-01");
  });

  it("deleting a personal topic removes its personal subtopics and keeps lessons", async () => {
    const { courseId, a } = await seedPair();
    const parent = (await json(
      await addPersonalTopic(a, { course_id: courseId, name: "P" })
    )).id;
    const child = (await json(
      await addPersonalTopic(a, {
        course_id: courseId,
        name: "P-sub",
        parent_topic_id: parent,
      })
    )).id;
    const lessonId = randomUUID();
    await testDb.insert(lessonSessions).values({
      id: lessonId,
      student_id: a,
      teacher_id: ctx.TEACHER,
      title: "L",
      course_id: courseId,
      topic_id: child,
      status: "active",
    });

    asTeacher();
    const res = await studentRoutes.request(`/${a}/topics/${parent}`, {
      method: "DELETE",
    });
    expect(res.status).toBe(200);

    const left = await testDb
      .select({ id: courseTopics.id })
      .from(courseTopics)
      .where(and(eq(courseTopics.course_id, courseId), eq(courseTopics.student_id, a)));
    expect(left).toEqual([]);
    const [lesson] = await testDb
      .select({ topic_id: lessonSessions.topic_id })
      .from(lessonSessions)
      .where(eq(lessonSessions.id, lessonId));
    expect(lesson).toBeDefined();
    expect(lesson!.topic_id).toBeNull();
  });
});
