import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, asc, isNull, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import { courses, courseTopics, lessonSessions, students } from "../db/schema.js";
import { sql } from "drizzle-orm";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { uuidParamSchema, courseTopicParamSchema } from "../lib/validators.js";
import {
  findVisibleTopic,
  getTopicNameOverrides,
  topicsVisibleTo,
} from "../lib/topic-visibility.js";

const courseSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  // ISO timestamp ("2026-08-05T09:00:00Z") or null to clear. Accepts either
  // a full timestamp or a YYYY-MM-DD date — the client picker emits date
  // strings; we let the DB parse them as UTC midnight.
  exam_date: z.string().nullable().optional(),
});

const topicSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).optional(),
  is_shared: z.boolean().default(false),
  prerequisite_topic_ids: z.array(z.string().uuid()).default([]),
  order_index: z.number().int().min(0).default(0),
  parent_topic_id: z.string().uuid().nullable().optional(),
  // Manual gate the teacher can toggle from the learning map. Defaults
  // to locked so new topics stay hidden until the teacher unlocks them.
  is_locked: z.boolean().default(true),
  // Per-topic deadline (YYYY-MM-DD). When NULL the learning map falls back
  // to the course's exam_date.
  target_date: z.string().nullable().optional(),
});

const topicUpdateSchema = topicSchema.partial();

/** Course topics by order_index, then personal topics oldest first —
 *  the same order the learning map uses. */
function topicOrder(
  a: typeof courseTopics.$inferSelect,
  b: typeof courseTopics.$inferSelect
) {
  const pa = a.student_id !== null ? 1 : 0;
  const pb = b.student_id !== null ? 1 : 0;
  if (pa !== pb) return pa - pb;
  if (pa === 1) return a.created_at.getTime() - b.created_at.getTime();
  return a.order_index - b.order_index;
}

/** Build a 2-level tree from a flat list of topics */
function buildTree(flat: typeof courseTopics.$inferSelect[]) {
  const parents = flat
    .filter((t) => t.parent_topic_id === null)
    .sort(topicOrder);
  return parents.map((p) => ({
    ...p,
    children: flat
      .filter((t) => t.parent_topic_id === p.id)
      .sort(topicOrder),
  }));
}

/**
 * GET /courses/:id and /:id/tree return the SYLLABUS (course topics only).
 * With ?student_id=<a student this teacher owns>, they also include that
 * student's personal topics and show that student's custom names, so the
 * create-lesson form opened from the student's map lists what the student
 * sees. Any other student_id → 404, never another student's topics.
 */
const courseTopicsQuerySchema = z.object({
  student_id: z.string().uuid().optional(),
});

async function loadCourseTopics(
  teacherId: string,
  courseId: string,
  studentId: string | undefined
): Promise<typeof courseTopics.$inferSelect[] | "student_not_found"> {
  if (studentId) {
    const [owner] = await db
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
      .limit(1);
    if (!owner) return "student_not_found";
  }
  const rows = await db
    .select()
    .from(courseTopics)
    .where(
      and(
        eq(courseTopics.course_id, courseId),
        topicsVisibleTo(studentId ?? null)
      )
    )
    .orderBy(asc(courseTopics.order_index), asc(courseTopics.created_at));
  if (!studentId) return rows;
  const names = await getTopicNameOverrides(
    studentId,
    rows.filter((t) => t.student_id === null).map((t) => t.id)
  );
  return [...rows].sort(topicOrder).map((t) => ({
    ...t,
    name: names.get(t.id) ?? t.name,
  }));
}

/**
 * A course topic's parent must be a COURSE topic of the same course. A
 * syllabus topic hanging under one student's personal topic would show up
 * on every other student's map without its parent.
 */
async function isValidCourseParent(courseId: string, parentId: string) {
  return (await findVisibleTopic(parentId, courseId, null)) !== null;
}

/** Prerequisites of a course topic must be course topics too. */
async function arePrereqsCourseTopics(courseId: string, ids: string[]) {
  if (ids.length === 0) return true;
  const rows = await db
    .select({ id: courseTopics.id })
    .from(courseTopics)
    .where(
      and(
        eq(courseTopics.course_id, courseId),
        isNull(courseTopics.student_id),
        inArray(courseTopics.id, ids)
      )
    );
  return rows.length === new Set(ids).size;
}

export const coursesRoutes = new Hono()
  .use(authMiddleware)
  .use(requireRole("teacher"))

  // ─── List courses for the teacher ──────────────────────────────────────────
  .get("/", async (c) => {
    const teacherId = c.get("userId")!;
    const rows = await db
      .select()
      .from(courses)
      .where(eq(courses.teacher_id, teacherId))
      .orderBy(asc(courses.created_at));
    return c.json(rows);
  })

  // ─── Create a course ──────────────────────────────────────────────────────
  .post("/", zValidator("json", courseSchema), async (c) => {
    const teacherId = c.get("userId")!;
    const body = c.req.valid("json");
    const [row] = await db
      .insert(courses)
      .values({
        teacher_id: teacherId,
        name: body.name.trim(),
        description: body.description?.trim() || null,
        exam_date: body.exam_date ? new Date(body.exam_date) : null,
      })
      .returning();
    return c.json(row, 201);
  })

  // ─── Get one course + flat topics ────────────────────────────────────────
  .get("/:id", zValidator("param", uuidParamSchema), zValidator("query", courseTopicsQuerySchema), async (c) => {
    const teacherId = c.get("userId")!;
    const courseId = c.req.valid("param").id;
    const studentId = c.req.valid("query").student_id;
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
      .limit(1);
    if (!course) return c.json({ error: "Course not found" }, 404);

    const topics = await loadCourseTopics(teacherId, courseId, studentId);
    if (topics === "student_not_found")
      return c.json({ error: "Student not found" }, 404);

    return c.json({ ...course, topics });
  })

  // ─── Get one course as a 2-level tree ─────────────────────────────────────
  .get("/:id/tree", zValidator("param", uuidParamSchema), zValidator("query", courseTopicsQuerySchema), async (c) => {
    const teacherId = c.get("userId")!;
    const courseId = c.req.valid("param").id;
    const studentId = c.req.valid("query").student_id;
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
      .limit(1);
    if (!course) return c.json({ error: "Course not found" }, 404);

    const allTopics = await loadCourseTopics(teacherId, courseId, studentId);
    if (allTopics === "student_not_found")
      return c.json({ error: "Student not found" }, 404);

    return c.json({ ...course, topics: buildTree(allTopics) });
  })

  // ─── Update a course ──────────────────────────────────────────────────────
  .patch("/:id", zValidator("param", uuidParamSchema), zValidator("json", courseSchema.partial()), async (c) => {
    const teacherId = c.get("userId")!;
    const courseId = c.req.valid("param").id;
    const body = c.req.valid("json");
    const [updated] = await db
      .update(courses)
      .set({
        ...(body.name !== undefined ? { name: body.name.trim() } : {}),
        ...(body.description !== undefined
          ? { description: body.description?.trim() || null }
          : {}),
        ...(body.exam_date !== undefined
          ? { exam_date: body.exam_date ? new Date(body.exam_date) : null }
          : {}),
        updated_at: new Date(),
      })
      .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
      .returning();
    if (!updated) return c.json({ error: "Course not found" }, 404);
    return c.json(updated);
  })

  // ─── Delete a course ──────────────────────────────────────────────────────
  .delete("/:id", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId")!;
    const courseId = c.req.valid("param").id;
    const [deleted] = await db
      .delete(courses)
      .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
      .returning();
    if (!deleted) return c.json({ error: "Course not found" }, 404);
    return c.json({ message: "Course deleted" });
  })

  // ─── Topics ────────────────────────────────────────────────────────────────
  .post(
    "/:id/topics",
    zValidator("param", uuidParamSchema),
    zValidator("json", topicSchema),
    async (c) => {
      const teacherId = c.get("userId")!;
      const courseId = c.req.valid("param").id;
      // Verify ownership
      const [course] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
        .limit(1);
      if (!course) return c.json({ error: "Course not found" }, 404);

      const body = c.req.valid("json");
      if (
        body.parent_topic_id &&
        !(await isValidCourseParent(courseId, body.parent_topic_id))
      )
        return c.json({ error: "Parent topic not found in course" }, 404);
      if (!(await arePrereqsCourseTopics(courseId, body.prerequisite_topic_ids)))
        return c.json({ error: "Prerequisite topic not found in course" }, 404);

      const [topic] = await db
        .insert(courseTopics)
        .values({
          course_id: courseId,
          name: body.name.trim(),
          description: body.description?.trim() || null,
          is_shared: body.is_shared,
          prerequisite_topic_ids: body.prerequisite_topic_ids,
          order_index: body.order_index,
          parent_topic_id: body.parent_topic_id ?? null,
          target_date: body.target_date || null,
        })
        .returning();
      return c.json(topic, 201);
    }
  )

  .patch(
    "/:courseId/topics/:topicId",
    zValidator("param", courseTopicParamSchema),
    zValidator("json", topicUpdateSchema),
    async (c) => {
      const teacherId = c.get("userId")!;
      const { courseId, topicId } = c.req.valid("param");
      // Verify ownership
      const [course] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
        .limit(1);
      if (!course) return c.json({ error: "Course not found" }, 404);

      const body = c.req.valid("json");
      if (
        body.parent_topic_id &&
        !(await isValidCourseParent(courseId, body.parent_topic_id))
      )
        return c.json({ error: "Parent topic not found in course" }, 404);
      if (
        body.prerequisite_topic_ids &&
        !(await arePrereqsCourseTopics(courseId, body.prerequisite_topic_ids))
      )
        return c.json({ error: "Prerequisite topic not found in course" }, 404);
      const newName = body.name?.trim();

      // Capture the previous topic name before the update so we can
      // rewrite auto-generated lesson titles that started with it. The
      // create-lesson form sets titles as "TopicName — YYYY-MM-DD" by
      // default, so renaming a topic should propagate to every lesson
      // that still uses that prefix.
      const [previous] = newName
        ? await db
            .select({ name: courseTopics.name })
            .from(courseTopics)
            .where(
              and(
                eq(courseTopics.id, topicId),
                eq(courseTopics.course_id, courseId),
                isNull(courseTopics.student_id)
              )
            )
            .limit(1)
        : [undefined];

      const [updated] = await db
        .update(courseTopics)
        .set({
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.description !== undefined
            ? { description: body.description?.trim() || null }
            : {}),
          ...(body.is_shared !== undefined ? { is_shared: body.is_shared } : {}),
          ...(body.prerequisite_topic_ids !== undefined
            ? { prerequisite_topic_ids: body.prerequisite_topic_ids }
            : {}),
          ...(body.order_index !== undefined
            ? { order_index: body.order_index }
            : {}),
          ...(body.is_locked !== undefined
            ? { is_locked: body.is_locked }
            : {}),
          ...(body.target_date !== undefined
            ? { target_date: body.target_date || null }
            : {}),
        })
        .where(
          and(
            eq(courseTopics.id, topicId),
            eq(courseTopics.course_id, courseId),
            // Syllabus routes edit course topics only. Personal topics are
            // edited through /students/:id/topics.
            isNull(courseTopics.student_id)
          )
        )
        .returning();
      if (!updated) return c.json({ error: "Topic not found" }, 404);

      // If the name actually changed, rewrite the prefix of any lesson
      // title still using "<oldName> — ". Custom titles the teacher
      // typed by hand are left untouched because they don't match the
      // exact prefix.
      if (newName && previous && previous.name !== newName) {
        const oldPrefix = `${previous.name} — `;
        const newPrefix = `${newName} — `;
        await db
          .update(lessonSessions)
          .set({
            title: sql`${newPrefix} || substring(${lessonSessions.title} from ${oldPrefix.length + 1})`,
          })
          .where(
            and(
              eq(lessonSessions.topic_id, topicId),
              sql`${lessonSessions.title} LIKE ${oldPrefix + "%"}`
            )
          );
      }

      return c.json(updated);
    }
  )

  .delete("/:courseId/topics/:topicId", zValidator("param", courseTopicParamSchema), async (c) => {
    const teacherId = c.get("userId")!;
    const { courseId, topicId } = c.req.valid("param");
    const [course] = await db
      .select({ id: courses.id })
      .from(courses)
      .where(and(eq(courses.id, courseId), eq(courses.teacher_id, teacherId)))
      .limit(1);
    if (!course) return c.json({ error: "Course not found" }, 404);

    const [deleted] = await db
      .delete(courseTopics)
      .where(
        and(
          eq(courseTopics.id, topicId),
          eq(courseTopics.course_id, courseId),
          isNull(courseTopics.student_id)
        )
      )
      .returning();
    if (!deleted) return c.json({ error: "Topic not found" }, 404);
    return c.json({ message: "Topic deleted" });
  });
