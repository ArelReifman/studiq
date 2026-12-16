import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, or, sql, desc, gte, inArray, isNull, isNotNull } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  students,
  studentInvites,
  profiles,
  studentAiProfiles,
  studentCourseAiProfiles,
  studentReports,
  lessonSessions,
  homeworkItems,
  todoItems,
  difficultyReports,
  studentInsights,
  studentCourseExamDates,
  studentTopicLocks,
  studentCourses,
  courses,
  courseTopics,
  studentTopicNames,
  studentTopicOrder,
  studentHiddenTopics,
  lessonBookings,
} from "../db/schema.js";
import {
  findVisibleTopic,
  getTopicNameOverrides,
  topicsVisibleTo,
} from "../lib/topic-visibility.js";
import { deleteLessons } from "../services/delete-lessons.js";
import { ensureActiveCourse } from "../services/student-courses.js";
import { deleteStudent } from "../services/delete-student.js";
import { getIsraelToday } from "../lib/time.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { uuidParamSchema, courseIdQuerySchema } from "../lib/validators.js";

const studentTopicParamSchema = z.object({
  id: z.string().uuid(),
  topicId: z.string().uuid(),
});

async function ownsStudent(teacherId: string, studentId: string) {
  const [row] = await db
    .select({ id: students.id })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
    .limit(1);
  return !!row;
}

/** The course is this teacher's and active for this student. */
async function isActiveTeacherCourse(
  teacherId: string,
  studentId: string,
  courseId: string
) {
  const [row] = await db
    .select({ id: studentCourses.course_id })
    .from(studentCourses)
    .innerJoin(courses, eq(courses.id, studentCourses.course_id))
    .where(
      and(
        eq(studentCourses.student_id, studentId),
        eq(studentCourses.course_id, courseId),
        eq(studentCourses.is_active, true),
        eq(courses.teacher_id, teacherId)
      )
    )
    .limit(1);
  return !!row;
}

/**
 * When a topic's name changes for one student, rewrite the auto-generated
 * titles ("<topic name> — YYYY-MM-DD") of THAT student's lessons on it, the
 * same way PATCH /courses/:id/topics/:topicId does for the whole course.
 * Titles the teacher typed by hand don't start with the exact prefix and
 * stay as they are.
 */
async function renameLessonTitlePrefix(
  studentId: string,
  topicId: string,
  oldName: string,
  newName: string
) {
  if (oldName === newName) return;
  const oldPrefix = `${oldName} — `;
  const newPrefix = `${newName} — `;
  await db
    .update(lessonSessions)
    .set({
      // Explicit ::int — an untyped parameter makes Postgres pick the
      // regex form of substring, which returns NULL.
      title: sql`${newPrefix} || substr(${lessonSessions.title}, ${oldPrefix.length + 1}::int)`,
    })
    .where(
      and(
        eq(lessonSessions.student_id, studentId),
        eq(lessonSessions.topic_id, topicId),
        sql`left(${lessonSessions.title}, ${oldPrefix.length}::int) = ${oldPrefix}`
      )
    );
}

const inviteSchema = z.object({
  full_name: z.string().min(1),
  grade_level: z.string().optional(),
  notes: z.string().optional(),
});

export const studentRoutes = new Hono()
  .use(authMiddleware)
  .use(requireRole("teacher"))

  // GET /students — teacher's roster
  // Includes unreviewed_difficulties count per student so the dashboard
  // can surface "needs attention" right on each student card without
  // needing a separate global difficulties feed.
  .get("/", async (c) => {
    const teacherId = c.get("userId");

    const roster = await db
      .select({
        id: students.id,
        teacher_id: students.teacher_id,
        onboarded_at: students.onboarded_at,
        grade_level: students.grade_level,
        notes: students.notes,
        full_name: profiles.full_name,
        email: profiles.email,
        avatar_url: profiles.avatar_url,
        ai_summary: studentAiProfiles.ai_summary,
        avg_completion_rate: studentAiProfiles.avg_completion_rate,
        weak_topics: studentAiProfiles.weak_topics,
        // Correlated subquery: cheap because difficulty_reports has an
        // index on (reviewed) and joining student_id is keyed.
        unreviewed_difficulties: sql<number>`(
          SELECT COUNT(*)::int FROM ${difficultyReports}
          WHERE ${difficultyReports.student_id} = ${students.id}
            AND ${difficultyReports.reviewed} = false
        )`,
      })
      .from(students)
      .innerJoin(profiles, eq(profiles.id, students.id))
      .leftJoin(
        studentAiProfiles,
        eq(studentAiProfiles.student_id, students.id)
      )
      .where(eq(students.teacher_id, teacherId));

    const studentIds = roster.map((s) => s.id);
    const activeCourses = studentIds.length
      ? await db
          .select({
            student_id: studentCourses.student_id,
            course_name: courses.name,
          })
          .from(studentCourses)
          .innerJoin(courses, eq(courses.id, studentCourses.course_id))
          .where(
            and(
              inArray(studentCourses.student_id, studentIds),
              eq(studentCourses.is_active, true)
            )
          )
      : [];

    return c.json(
      roster.map((s) => ({
        ...s,
        courses: activeCourses
          .filter((r) => r.student_id === s.id)
          .map((r) => r.course_name),
      }))
    );
  })

  // GET /students/:id — student detail
  .get("/:id", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const studentId = c.req.valid("param").id;

    const [student] = await db
      .select({
        id: students.id,
        teacher_id: students.teacher_id,
        onboarded_at: students.onboarded_at,
        grade_level: students.grade_level,
        notes: students.notes,
        background_note: students.background_note,
        primary_course_id: students.primary_course_id,
        full_name: profiles.full_name,
        email: profiles.email,
        // Access state, for the lock banner on the teacher's student page.
        status: profiles.status,
        lock_reason: profiles.lock_reason,
        locked_at: profiles.locked_at,
        // Pre-session briefing — generated by Claude after each lesson review.
        // Surfaced at the top of the student page so the teacher knows where
        // to pick up without scrolling history.
        next_session_briefing: studentAiProfiles.next_session_briefing,
      })
      .from(students)
      .innerJoin(profiles, eq(profiles.id, students.id))
      .leftJoin(
        studentAiProfiles,
        eq(studentAiProfiles.student_id, students.id)
      )
      .where(
        and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
      )
      .limit(1);

    if (!student) return c.json({ error: "Student not found" }, 404);

    const studentCoursesList = await db
      .select({ id: courses.id, name: courses.name })
      .from(studentCourses)
      .innerJoin(courses, eq(courses.id, studentCourses.course_id))
      .where(and(eq(studentCourses.student_id, studentId), eq(studentCourses.is_active, true)))
      .orderBy(studentCourses.added_at);

    // Ensure primary_course_id is included even when it has no corresponding
    // student_courses row (legacy students whose course was set directly on the
    // student record before the student_courses join table existed).
    // Prepend so it appears first; skip if already present to avoid duplicates.
    //
    // IMPORTANT: only apply the fallback when there is NO student_courses row
    // at all (not even an archived one). If a row exists with is_active=false,
    // the course was archived by the teacher — respect that and do not re-surface
    // it here. The original check (course not in active list) is necessary but
    // not sufficient: after archive, the row exists but is filtered out above,
    // which is exactly the case we must NOT fall through to.
    if (
      student.primary_course_id &&
      !studentCoursesList.some((c) => c.id === student.primary_course_id)
    ) {
      // Check for any student_courses row (active OR archived).
      // • No row found → true legacy; add the fallback course.
      // • Row found (is_active=false) → archived; respect the archive, skip.
      const [anyRow] = await db
        .select({ course_id: studentCourses.course_id })
        .from(studentCourses)
        .where(
          and(
            eq(studentCourses.student_id, studentId),
            eq(studentCourses.course_id, student.primary_course_id)
          )
        )
        .limit(1);

      if (!anyRow) {
        const [primaryCourse] = await db
          .select({ id: courses.id, name: courses.name })
          .from(courses)
          .where(
            and(
              eq(courses.id, student.primary_course_id),
              eq(courses.teacher_id, teacherId)
            )
          )
          .limit(1);
        if (primaryCourse) {
          studentCoursesList.unshift(primaryCourse);
        }
      }
    }

    return c.json({ ...student, courses: studentCoursesList });
  })

  // ── Background note (long-form static context, rarely changes) ────────────
  .patch(
    "/:id/background",
    zValidator("param", uuidParamSchema),
    zValidator("json", z.object({ background_note: z.string().max(4000) })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { background_note } = c.req.valid("json");

      const trimmed = background_note.trim();

      const [updated] = await db
        .update(students)
        .set({ background_note: trimmed === "" ? null : trimmed })
        .where(
          and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
        )
        .returning({ id: students.id, background_note: students.background_note });

      if (!updated) return c.json({ error: "Student not found" }, 404);
      return c.json(updated);
    }
  )

  // ── Insights (append-only log of "what helps this student") ───────────────
  // GET — newest first; the UI shows them in reverse chronological order
  .get("/:id/insights", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const studentId = c.req.valid("param").id;

    // Verify ownership
    const [owner] = await db
      .select({ id: students.id })
      .from(students)
      .where(
        and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
      )
      .limit(1);
    if (!owner) return c.json({ error: "Student not found" }, 404);

    const rows = await db
      .select()
      .from(studentInsights)
      .where(eq(studentInsights.student_id, studentId))
      .orderBy(desc(studentInsights.created_at));

    return c.json(rows);
  })

  // POST — add a new insight (append-only; old ones never edited)
  .post(
    "/:id/insights",
    zValidator("param", uuidParamSchema),
    zValidator("json", z.object({ content: z.string().min(1).max(500) })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { content } = c.req.valid("json");

      // Verify ownership
      const [owner] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
        )
        .limit(1);
      if (!owner) return c.json({ error: "Student not found" }, 404);

      const [inserted] = await db
        .insert(studentInsights)
        .values({
          student_id: studentId,
          teacher_id: teacherId,
          content: content.trim(),
        })
        .returning();

      return c.json(inserted, 201);
    }
  )

  // DELETE — remove an outdated insight (e.g. you got it wrong, or it's no
  // longer true). Path includes student_id so we can verify ownership cheaply.
  .delete(
    "/:id/insights/:insightId",
    zValidator(
      "param",
      z.object({
        id: z.string().uuid(),
        insightId: z.string().uuid(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const { id: studentId, insightId } = c.req.valid("param");

      const [deleted] = await db
        .delete(studentInsights)
        .where(
          and(
            eq(studentInsights.id, insightId),
            eq(studentInsights.student_id, studentId),
            eq(studentInsights.teacher_id, teacherId)
          )
        )
        .returning({ id: studentInsights.id });

      if (!deleted) return c.json({ error: "Insight not found" }, 404);
      return c.json({ message: "Insight removed" });
    }
  )

  // GET /students/:id/profile — AI profile + stats
  // Optional course_id: when sent, returns the per-course profile
  // (student_course_ai_profiles) instead of the student-wide one. Additive —
  // absent course_id behaves exactly as before this param existed.
  .get(
    "/:id/profile",
    zValidator("param", uuidParamSchema),
    zValidator("query", courseIdQuerySchema),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const courseIdParam = c.req.valid("query").course_id;

      // Verify ownership
      const [owner] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
        )
        .limit(1);

      if (!owner) return c.json({ error: "Student not found" }, 404);

      if (courseIdParam) {
        const [enrollment] = await db
          .select({ course_id: studentCourses.course_id })
          .from(studentCourses)
          .where(
            and(
              eq(studentCourses.student_id, studentId),
              eq(studentCourses.course_id, courseIdParam),
              eq(studentCourses.is_active, true)
            )
          )
          .limit(1);

        if (!enrollment) {
          return c.json({ error: "Student not enrolled in this course" }, 403);
        }

        const [courseProfile] = await db
          .select()
          .from(studentCourseAiProfiles)
          .where(
            and(
              eq(studentCourseAiProfiles.student_id, studentId),
              eq(studentCourseAiProfiles.course_id, courseIdParam)
            )
          )
          .limit(1);

        if (courseProfile) return c.json(courseProfile);

        // No course-scoped profile generated yet — seed one from the global
        // (student-wide) profile's current snapshot, so the card doesn't go
        // from populated to empty the moment this feature ships. This is a
        // one-time copy, not a live fallback: the global row keeps changing
        // as ANY course's lessons get reviewed (pre-existing behavior,
        // unrelated to this course), so serving it live would make an
        // untouched course's card silently mutate with other courses'
        // content. Seeding once means this course's card is now independent
        // and only changes when ITS OWN lessons trigger an update.
        const [globalProfile] = await db
          .select()
          .from(studentAiProfiles)
          .where(eq(studentAiProfiles.student_id, studentId))
          .limit(1);

        if (!globalProfile) return c.json(null);

        const [seeded] = await db
          .insert(studentCourseAiProfiles)
          .values({
            student_id: studentId,
            course_id: courseIdParam,
            ai_summary: globalProfile.ai_summary,
            strong_topics: globalProfile.strong_topics,
            weak_topics: globalProfile.weak_topics,
            next_session_briefing: globalProfile.next_session_briefing,
            avg_completion_rate: globalProfile.avg_completion_rate,
            total_lessons: globalProfile.total_lessons,
            total_homework: globalProfile.total_homework,
            total_failures: globalProfile.total_failures,
          })
          .onConflictDoNothing({
            target: [studentCourseAiProfiles.student_id, studentCourseAiProfiles.course_id],
          })
          .returning();

        if (seeded) return c.json(seeded);

        // Lost a race with a concurrent request that seeded it first (or an
        // update-profile.ts write landed in between) — re-read the row.
        const [raceWinner] = await db
          .select()
          .from(studentCourseAiProfiles)
          .where(
            and(
              eq(studentCourseAiProfiles.student_id, studentId),
              eq(studentCourseAiProfiles.course_id, courseIdParam)
            )
          )
          .limit(1);

        return c.json(raceWinner ?? null);
      }

      const [aiProfile] = await db
        .select()
        .from(studentAiProfiles)
        .where(eq(studentAiProfiles.student_id, studentId))
        .limit(1);

      return c.json(aiProfile ?? null);
    }
  )

  // GET /students/:id/report — latest report
  .get("/:id/report", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const studentId = c.req.valid("param").id;

    const [owner] = await db
      .select({ id: students.id })
      .from(students)
      .where(
        and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
      )
      .limit(1);

    if (!owner) return c.json({ error: "Student not found" }, 404);

    const [report] = await db
      .select()
      .from(studentReports)
      .where(eq(studentReports.student_id, studentId))
      .orderBy(studentReports.generated_at)
      .limit(1);

    return c.json(report ?? null);
  })

  // PATCH /students/:id/notes
  .patch(
    "/:id/notes",
    zValidator("param", uuidParamSchema),
    zValidator("json", z.object({ notes: z.string() })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { notes } = c.req.valid("json");

      const [updated] = await db
        .update(students)
        .set({ notes })
        .where(
          and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
        )
        .returning();

      if (!updated) return c.json({ error: "Student not found" }, 404);
      return c.json(updated);
    }
  )

  // DELETE /students/:id — remove a student entirely: every row, their files,
  // their upcoming calendar events and their login. See services/delete-student.ts.
  .delete("/:id", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const studentId = c.req.valid("param").id;

    const result = await deleteStudent(teacherId, studentId);
    if (!result.ok) {
      if (result.reason === "not_found") {
        return c.json({ error: "Student not found" }, 404);
      }
      return c.json({ error: "Failed to delete the student's login" }, 500);
    }

    return c.json({ message: "Student deleted" });
  })

  // POST /students/:id/lock — lock the student's access by hand, with a reason
  // they will see (e.g. "the course has ended"). Same mechanism as the 60-day
  // re-approval (lib/inactivity.ts): status goes to 'pending' and the teacher
  // approves them again on the approvals page. Nothing else changes: courses,
  // lessons and history stay exactly as they are. The student only shows up on
  // the approvals page once they try to come back.
  .post(
    "/:id/lock",
    zValidator("param", uuidParamSchema),
    zValidator("json", z.object({ reason: z.string().trim().min(1).max(300) })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { reason } = c.req.valid("json");

      const [owned] = await db
        .select({ id: students.id })
        .from(students)
        .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
        .limit(1);
      if (!owned) return c.json({ error: "Student not found" }, 404);

      // Only an approved student can be locked; a pending one is already
      // waiting on the approvals page, and a rejected one has no access at all.
      const now = new Date();
      const locked = await db
        .update(profiles)
        .set({
          status: "pending",
          lock_reason: reason,
          locked_at: now,
          reapproval_requested_at: null,
          requested_course_id: null,
          course_requested_at: null,
          updated_at: now,
        })
        .where(and(eq(profiles.id, studentId), eq(profiles.status, "approved")))
        .returning({ id: profiles.id });
      if (locked.length === 0) {
        return c.json({ error: "Only an approved student can be locked" }, 409);
      }

      return c.json({ student_id: studentId, status: "pending", lock_reason: reason, locked_at: now });
    }
  )

  // POST /students/:id/unlock — undo a manual lock at any time, even before
  // the student tried to come back. Restores access as it was, without adding
  // a course (to grant a requested course, approve it on the approvals page).
  .post("/:id/unlock", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const studentId = c.req.valid("param").id;

    const [owned] = await db
      .select({ id: students.id })
      .from(students)
      .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
      .limit(1);
    if (!owned) return c.json({ error: "Student not found" }, 404);

    const now = new Date();
    const unlocked = await db
      .update(profiles)
      .set({
        status: "approved",
        lock_reason: null,
        locked_at: null,
        reapproval_requested_at: null,
        requested_course_id: null,
        course_requested_at: null,
        // Restart the 60-day clock, like approving does.
        last_seen_at: now,
        updated_at: now,
      })
      .where(
        and(
          eq(profiles.id, studentId),
          eq(profiles.status, "pending"),
          isNotNull(profiles.lock_reason)
        )
      )
      .returning({ id: profiles.id });
    if (unlocked.length === 0) {
      return c.json({ error: "Student is not locked" }, 409);
    }

    return c.json({ student_id: studentId, status: "approved" });
  })

  // PUT /students/:id/exam-date — set or clear the per-(student, course) exam
  // date override. The learning-map endpoint reads this with priority over
  // courses.exam_date, so each student can have their own deadline even when
  // they're working through the same course as another student.
  //
  // Body: { course_id, exam_date }  — exam_date null/undefined clears the row.
  .put(
    "/:id/exam-date",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        course_id: z.string().uuid(),
        exam_date: z.string().nullable().optional(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id, exam_date } = c.req.valid("json");

      // Ownership: verify the teacher owns both the student and the course.
      // Without this either side could leak data via crafted IDs.
      const [owner] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(
            eq(students.id, studentId),
            eq(students.teacher_id, teacherId)
          )
        )
        .limit(1);
      if (!owner) return c.json({ error: "Student not found" }, 404);

      const [courseOwner] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(
          and(eq(courses.id, course_id), eq(courses.teacher_id, teacherId))
        )
        .limit(1);
      if (!courseOwner) return c.json({ error: "Course not found" }, 404);

      // null/empty clears the override. Any value sets/replaces it.
      if (!exam_date) {
        await db
          .delete(studentCourseExamDates)
          .where(
            and(
              eq(studentCourseExamDates.student_id, studentId),
              eq(studentCourseExamDates.course_id, course_id)
            )
          );
        return c.json({ exam_date: null });
      }

      const dt = new Date(exam_date);
      if (isNaN(dt.getTime())) {
        return c.json({ error: "Invalid exam_date" }, 400);
      }

      // Upsert. The (student_id, course_id) tuple is unique by index.
      await db
        .insert(studentCourseExamDates)
        .values({
          student_id: studentId,
          course_id,
          exam_date: dt,
        })
        .onConflictDoUpdate({
          target: [
            studentCourseExamDates.student_id,
            studentCourseExamDates.course_id,
          ],
          set: { exam_date: dt, updated_at: new Date() },
        });

      return c.json({ exam_date: dt.toISOString() });
    }
  )

  // GET /students/:id/exam-date?course_id=X — read the current effective exam
  // date for this student in this course. Returns the override if set,
  // otherwise the course default. Used by the teacher's student-map UI to
  // pre-fill the date picker.
  .get(
    "/:id/exam-date",
    zValidator("param", uuidParamSchema),
    zValidator(
      "query",
      z.object({ course_id: z.string().uuid() })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id } = c.req.valid("query");

      const [owner] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(
            eq(students.id, studentId),
            eq(students.teacher_id, teacherId)
          )
        )
        .limit(1);
      if (!owner) return c.json({ error: "Student not found" }, 404);

      const [override] = await db
        .select({ exam_date: studentCourseExamDates.exam_date })
        .from(studentCourseExamDates)
        .where(
          and(
            eq(studentCourseExamDates.student_id, studentId),
            eq(studentCourseExamDates.course_id, course_id)
          )
        )
        .limit(1);

      const [course] = await db
        .select({ exam_date: courses.exam_date })
        .from(courses)
        .where(eq(courses.id, course_id))
        .limit(1);

      return c.json({
        override_exam_date: override?.exam_date?.toISOString() ?? null,
        course_exam_date: course?.exam_date?.toISOString() ?? null,
        effective_exam_date:
          override?.exam_date?.toISOString() ??
          course?.exam_date?.toISOString() ??
          null,
      });
    }
  )

  // PUT /students/:id/topic-lock — set or clear a per-(student, topic) lock
  // override. course_topics.is_locked is the default for the whole course;
  // the learning-map endpoint reads this override with priority over it, so
  // a teacher can open one topic for one student without opening it for
  // every other student in the same course.
  //
  // Body: { topic_id, is_locked }  — is_locked null/undefined clears the
  // override, falling back to course_topics.is_locked for this student.
  .put(
    "/:id/topic-lock",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        topic_id: z.string().uuid(),
        is_locked: z.boolean().nullable().optional(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { topic_id, is_locked } = c.req.valid("json");

      // Ownership: verify the teacher owns both the student and the course
      // that the topic belongs to. Without this either side could leak
      // writes via crafted IDs.
      const [owner] = await db
        .select({ id: students.id })
        .from(students)
        .where(
          and(eq(students.id, studentId), eq(students.teacher_id, teacherId))
        )
        .limit(1);
      if (!owner) return c.json({ error: "Student not found" }, 404);

      const [topicOwner] = await db
        .select({ id: courseTopics.id })
        .from(courseTopics)
        .innerJoin(courses, eq(courses.id, courseTopics.course_id))
        .where(
          and(
            eq(courseTopics.id, topic_id),
            eq(courses.teacher_id, teacherId),
            // A course topic or this student's own personal topic only.
            topicsVisibleTo(studentId)
          )
        )
        .limit(1);
      if (!topicOwner) return c.json({ error: "Topic not found" }, 404);

      // null/undefined clears the override. Any boolean sets/replaces it.
      if (is_locked === null || is_locked === undefined) {
        await db
          .delete(studentTopicLocks)
          .where(
            and(
              eq(studentTopicLocks.student_id, studentId),
              eq(studentTopicLocks.topic_id, topic_id)
            )
          );
        return c.json({ is_locked: null });
      }

      // Upsert. The (student_id, topic_id) tuple is unique by index.
      await db
        .insert(studentTopicLocks)
        .values({
          student_id: studentId,
          topic_id,
          is_locked,
        })
        .onConflictDoUpdate({
          target: [studentTopicLocks.student_id, studentTopicLocks.topic_id],
          set: { is_locked, updated_at: new Date() },
        });

      return c.json({ is_locked });
    }
  )

  // ─── Personal topics (migration 034) ──────────────────────────────────
  // A personal topic is a course_topics row with student_id set: it exists
  // only on that student's learning map, never in the syllabus or on
  // another student's map (lib/topic-visibility.ts). Every route below
  // checks that the teacher owns the student, and only ever touches topics
  // whose student_id is THIS student.

  // POST /students/:id/topics — add a topic (or a subtopic, with
  // parent_topic_id) to this student's map only. It goes after everything
  // at its level, and starts unlocked: the teacher created it for this
  // student on purpose.
  .post(
    "/:id/topics",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        course_id: z.string().uuid(),
        name: z.string().trim().min(1).max(120),
        parent_topic_id: z.string().uuid().nullable().optional(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id, name, parent_topic_id } = c.req.valid("json");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);

      // The course must be the teacher's AND active for this student.
      const [enrolled] = await db
        .select({ id: studentCourses.course_id })
        .from(studentCourses)
        .innerJoin(courses, eq(courses.id, studentCourses.course_id))
        .where(
          and(
            eq(studentCourses.student_id, studentId),
            eq(studentCourses.course_id, course_id),
            eq(studentCourses.is_active, true),
            eq(courses.teacher_id, teacherId)
          )
        )
        .limit(1);
      if (!enrolled) return c.json({ error: "Course not found" }, 404);

      // A parent must be a top-level topic this student sees (a course
      // topic or their own personal one) in the same course. The map is two
      // levels deep: root topics and their subtopics.
      if (parent_topic_id) {
        const [parent] = await db
          .select({ parent_topic_id: courseTopics.parent_topic_id })
          .from(courseTopics)
          .where(
            and(
              eq(courseTopics.id, parent_topic_id),
              eq(courseTopics.course_id, course_id),
              topicsVisibleTo(studentId)
            )
          )
          .limit(1);
        if (!parent || parent.parent_topic_id !== null)
          return c.json({ error: "Parent topic not found" }, 404);
      }

      const [orderRow] = await db
        .select({
          maxOrder: sql<number>`coalesce(max(${courseTopics.order_index}), -1)`,
        })
        .from(courseTopics)
        .where(
          and(eq(courseTopics.course_id, course_id), topicsVisibleTo(studentId))
        );

      const [topic] = await db
        .insert(courseTopics)
        .values({
          course_id,
          student_id: studentId,
          name,
          parent_topic_id: parent_topic_id ?? null,
          order_index: Number(orderRow?.maxOrder ?? -1) + 1,
          is_locked: false,
        })
        .returning();
      return c.json(topic, 201);
    }
  )

  // PATCH /students/:id/topics/:topicId — rename one of this student's
  // personal topics. Course topics are renamed per student through
  // PUT /:id/topic-name instead, so the syllabus never changes from here.
  .patch(
    "/:id/topics/:topicId",
    zValidator("param", studentTopicParamSchema),
    zValidator("json", z.object({ name: z.string().trim().min(1).max(120) })),
    async (c) => {
      const teacherId = c.get("userId");
      const { id: studentId, topicId } = c.req.valid("param");
      const { name } = c.req.valid("json");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);

      const [previous] = await db
        .select({ name: courseTopics.name })
        .from(courseTopics)
        .where(
          and(eq(courseTopics.id, topicId), eq(courseTopics.student_id, studentId))
        )
        .limit(1);
      if (!previous) return c.json({ error: "Topic not found" }, 404);

      const [updated] = await db
        .update(courseTopics)
        .set({ name })
        .where(
          and(eq(courseTopics.id, topicId), eq(courseTopics.student_id, studentId))
        )
        .returning();

      await renameLessonTitlePrefix(studentId, topicId, previous.name, name);
      return c.json(updated);
    }
  )

  // DELETE /students/:id/topics/:topicId — delete one of this student's
  // personal topics, together with its personal subtopics. Lessons on them
  // stay, without a topic (lesson_sessions.topic_id is ON DELETE SET NULL);
  // materials attached to them are deleted (ON DELETE CASCADE).
  .delete(
    "/:id/topics/:topicId",
    zValidator("param", studentTopicParamSchema),
    async (c) => {
      const teacherId = c.get("userId");
      const { id: studentId, topicId } = c.req.valid("param");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);

      const [deleted] = await db.transaction(async (tx) => {
        await tx
          .delete(courseTopics)
          .where(
            and(
              eq(courseTopics.parent_topic_id, topicId),
              eq(courseTopics.student_id, studentId)
            )
          );
        return tx
          .delete(courseTopics)
          .where(
            and(
              eq(courseTopics.id, topicId),
              eq(courseTopics.student_id, studentId)
            )
          )
          .returning({ id: courseTopics.id });
      });
      if (!deleted) return c.json({ error: "Topic not found" }, 404);
      return c.json({ message: "Topic deleted" });
    }
  )

  // PUT /students/:id/topic-name — show a COURSE topic under a different
  // name on this student's map only. name: null restores the course name.
  .put(
    "/:id/topic-name",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        topic_id: z.string().uuid(),
        name: z.string().trim().min(1).max(120).nullable(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { topic_id, name } = c.req.valid("json");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);

      // Course topics only, in a course this teacher owns. A personal
      // topic is renamed directly (PATCH /:id/topics/:topicId).
      const [topic] = await db
        .select({ name: courseTopics.name })
        .from(courseTopics)
        .innerJoin(courses, eq(courses.id, courseTopics.course_id))
        .where(
          and(
            eq(courseTopics.id, topic_id),
            isNull(courseTopics.student_id),
            eq(courses.teacher_id, teacherId)
          )
        )
        .limit(1);
      if (!topic) return c.json({ error: "Topic not found" }, 404);

      const current =
        (await getTopicNameOverrides(studentId, [topic_id])).get(topic_id) ??
        topic.name;

      // Same as the course name → no override needed.
      if (name === null || name === topic.name) {
        await db
          .delete(studentTopicNames)
          .where(
            and(
              eq(studentTopicNames.student_id, studentId),
              eq(studentTopicNames.topic_id, topic_id)
            )
          );
      } else {
        await db
          .insert(studentTopicNames)
          .values({ student_id: studentId, topic_id, name })
          .onConflictDoUpdate({
            target: [studentTopicNames.student_id, studentTopicNames.topic_id],
            set: { name, updated_at: new Date() },
          });
      }

      const effective = name ?? topic.name;
      await renameLessonTitlePrefix(studentId, topic_id, current, effective);
      return c.json({
        name: effective,
        original_name: effective === topic.name ? null : topic.name,
      });
    }
  )

  // PUT /students/:id/topic-order — reorder topics on THIS student's map
  // only (migration 035). The syllabus order never changes from here.
  //
  // Body: { course_id, parent_topic_id, topic_ids } where topic_ids is the
  // new order of ALL siblings at that level (the top-level topics when
  // parent_topic_id is null, else that parent's subtopics), exactly as this
  // student sees them. Anything else (a missing or extra id, another
  // student's personal topic, a topic from another level) is rejected.
  .put(
    "/:id/topic-order",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        course_id: z.string().uuid(),
        parent_topic_id: z.string().uuid().nullable(),
        topic_ids: z.array(z.string().uuid()).min(1).max(500),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id, parent_topic_id, topic_ids } = c.req.valid("json");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);
      if (!(await isActiveTeacherCourse(teacherId, studentId, course_id)))
        return c.json({ error: "Course not found" }, 404);

      const siblings = await db
        .select({ id: courseTopics.id })
        .from(courseTopics)
        .where(
          and(
            eq(courseTopics.course_id, course_id),
            topicsVisibleTo(studentId),
            parent_topic_id
              ? eq(courseTopics.parent_topic_id, parent_topic_id)
              : isNull(courseTopics.parent_topic_id)
          )
        );
      const siblingIds = new Set(siblings.map((r) => r.id));
      const given = new Set(topic_ids);
      const sameSet =
        given.size === topic_ids.length &&
        given.size === siblingIds.size &&
        topic_ids.every((tid) => siblingIds.has(tid));
      if (!sameSet)
        return c.json({ error: "topic_ids must list every topic at that level" }, 400);

      await db.transaction(async (tx) => {
        for (const [position, topic_id] of topic_ids.entries()) {
          await tx
            .insert(studentTopicOrder)
            .values({ student_id: studentId, topic_id, position })
            .onConflictDoUpdate({
              target: [studentTopicOrder.student_id, studentTopicOrder.topic_id],
              set: { position, updated_at: new Date() },
            });
        }
      });
      return c.json({ ok: true });
    }
  )

  // DELETE /students/:id/topic-order?course_id= — back to the course order
  // for this student in this course. Other students and courses untouched.
  .delete(
    "/:id/topic-order",
    zValidator("param", uuidParamSchema),
    zValidator("query", z.object({ course_id: z.string().uuid() })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id } = c.req.valid("query");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);
      const [course] = await db
        .select({ id: courses.id })
        .from(courses)
        .where(and(eq(courses.id, course_id), eq(courses.teacher_id, teacherId)))
        .limit(1);
      if (!course) return c.json({ error: "Course not found" }, 404);

      await db
        .delete(studentTopicOrder)
        .where(
          and(
            eq(studentTopicOrder.student_id, studentId),
            inArray(
              studentTopicOrder.topic_id,
              db
                .select({ id: courseTopics.id })
                .from(courseTopics)
                .where(eq(courseTopics.course_id, course_id))
            )
          )
        );
      return c.json({ ok: true });
    }
  )

  // PUT /students/:id/hidden-topics — remove a COURSE topic (and its
  // subtopics) from this student's map only (migration 036). The syllabus and
  // other students are untouched. Lessons, resources and progress are kept
  // unless delete_lessons is set, which hard-deletes THIS student's lessons on
  // the topic and its subtopics. A personal topic is deleted, not hidden
  // (DELETE /:id/topics/:topicId).
  .put(
    "/:id/hidden-topics",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        course_id: z.string().uuid(),
        topic_id: z.string().uuid(),
        delete_lessons: z.boolean().optional(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id, topic_id, delete_lessons } = c.req.valid("json");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);
      if (!(await isActiveTeacherCourse(teacherId, studentId, course_id)))
        return c.json({ error: "Course not found" }, 404);
      // Only a topic this student sees right now (not already hidden).
      const topic = await findVisibleTopic(topic_id, course_id, studentId);
      if (!topic) return c.json({ error: "Topic not found" }, 404);
      if (topic.student_id)
        return c.json({ error: "A personal topic is deleted, not hidden" }, 400);

      // Delete first, while the topic is still visible: if it fails, nothing
      // is hidden and the teacher can simply retry.
      let deletedLessons = 0;
      if (delete_lessons) {
        const subtree = await db
          .select({ id: courseTopics.id })
          .from(courseTopics)
          .where(
            and(
              eq(courseTopics.course_id, course_id),
              topicsVisibleTo(studentId),
              or(
                eq(courseTopics.id, topic_id),
                eq(courseTopics.parent_topic_id, topic_id)
              )
            )
          );
        const lessonRows = await db
          .select({ id: lessonSessions.id })
          .from(lessonSessions)
          .where(
            and(
              eq(lessonSessions.student_id, studentId),
              inArray(
                lessonSessions.topic_id,
                subtree.map((t) => t.id)
              )
            )
          );
        deletedLessons = (
          await deleteLessons(
            teacherId,
            lessonRows.map((l) => l.id)
          )
        ).length;
      }

      await db
        .insert(studentHiddenTopics)
        .values({ student_id: studentId, topic_id })
        .onConflictDoNothing();
      return c.json({ ok: true, deleted_lessons: deletedLessons });
    }
  )

  // DELETE /students/:id/hidden-topics/:topicId — put a removed topic back on
  // this student's map, with whatever lessons and progress it still has.
  .delete(
    "/:id/hidden-topics/:topicId",
    zValidator("param", studentTopicParamSchema),
    async (c) => {
      const teacherId = c.get("userId");
      const { id: studentId, topicId } = c.req.valid("param");

      if (!(await ownsStudent(teacherId, studentId)))
        return c.json({ error: "Student not found" }, 404);

      const restored = await db
        .delete(studentHiddenTopics)
        .where(
          and(
            eq(studentHiddenTopics.student_id, studentId),
            eq(studentHiddenTopics.topic_id, topicId)
          )
        )
        .returning({ topic_id: studentHiddenTopics.topic_id });
      if (restored.length === 0)
        return c.json({ error: "Topic not found" }, 404);
      return c.json({ ok: true });
    }
  )

  // POST /students/:id/courses — assign a course to a student (or replace
  // the current primary course). The learning-map endpoint uses primary_course_id
  // as the fallback when the student has no lessons yet, so this is the
  // canonical way to prime the map for a freshly-onboarded student or to
  // switch their active course.
  //
  // Idempotent: calling with the same course_id twice is a no-op (returns 200).
  // Conflict: if the student already has this exact course set, returns 200.
  .post(
    "/:id/courses",
    zValidator("param", uuidParamSchema),
    zValidator("json", z.object({ course_id: z.string().uuid() })),
    async (c) => {
      const teacherId = c.get("userId");
      const studentId = c.req.valid("param").id;
      const { course_id } = c.req.valid("json");

      // Verify teacher owns the student
      const [student] = await db
        .select({ id: students.id, primary_course_id: students.primary_course_id })
        .from(students)
        .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
        .limit(1);
      if (!student) return c.json({ error: "Student not found" }, 404);

      // Verify teacher owns the course
      const [course] = await db
        .select({ id: courses.id, name: courses.name })
        .from(courses)
        .where(and(eq(courses.id, course_id), eq(courses.teacher_id, teacherId)))
        .limit(1);
      if (!course) return c.json({ error: "Course not found" }, 404);

      // Enroll without ever duplicating the student_courses row:
      // • is_active = true  → already enrolled, nothing to do (409)
      // • is_active = false → previously archived; reactivated in place (200)
      // • no row            → inserted (201)
      const result = await ensureActiveCourse(db, studentId, course_id);
      if (result === "already_active") {
        return c.json({ error: "Course already assigned to student" }, 409);
      }
      if (result === "reactivated") {
        return c.json({ student_id: studentId, course_id, course_name: course.name }, 200);
      }

      // Set primary_course_id only when the student has none yet.
      // Subsequent course additions must NOT overwrite the existing primary
      // course — otherwise the original course (e.g. "Algebra 1") would
      // disappear from the course picker once a second course is added.
      // The learning-map fallback path (primary_course_id → student_courses)
      // continues to work correctly because the first-assigned course remains
      // the primary.
      if (!student.primary_course_id) {
        await db
          .update(students)
          .set({ primary_course_id: course_id })
          .where(eq(students.id, studentId));
      }

      return c.json({ student_id: studentId, course_id, course_name: course.name }, 201);
    }
  )

  // PATCH /students/:id/courses/:courseId/archive
  // Soft-disables a course for a student by setting is_active = false.
  // Does NOT delete any rows, lessons, or session history.
  //
  // 404 — student not found, or course not assigned to student.
  // 409 — course is already archived.
  // 409 — student has future active lessons for this course (unless ?force=true).
  //        Body: { error: string, futureCount: number }
  // 200 — success.
  //
  // Reactivation: POST /students/:id/courses with the same course_id will
  // set is_active = true again.
  .patch(
    "/:id/courses/:courseId/archive",
    zValidator(
      "param",
      z.object({ id: z.string().uuid(), courseId: z.string().uuid() })
    ),
    zValidator(
      "query",
      z.object({ force: z.enum(["true", "false"]).optional() })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const { id: studentId, courseId } = c.req.valid("param");
      const force = c.req.valid("query").force === "true";

      // Verify teacher owns the student
      const [student] = await db
        .select({ id: students.id, primary_course_id: students.primary_course_id })
        .from(students)
        .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
        .limit(1);
      if (!student) return c.json({ error: "Student not found" }, 404);

      // Verify the student_courses row exists
      const [row] = await db
        .select({ is_active: studentCourses.is_active })
        .from(studentCourses)
        .where(
          and(
            eq(studentCourses.student_id, studentId),
            eq(studentCourses.course_id, courseId)
          )
        )
        .limit(1);

      if (!row) return c.json({ error: "Course not assigned to this student" }, 404);
      if (!row.is_active) return c.json({ error: "Course is already archived" }, 409);

      // Unless force=true, block if there are upcoming active lessons for this
      // student/course combination. "Future" = date >= Israel today; "active" =
      // status in approved / pending / cancel_requested.
      //
      // futureCount reports REAL LESSON GROUPS, not lesson_bookings rows.
      // A 1-hour lesson is stored as 2 consecutive 30-min slots; a 1.5-hour
      // lesson as 3; etc.
      //
      // Grouping rule (in priority order):
      //   1. gcal_event_id is the authoritative group key — slots created
      //      together always share one gcal_event_id (set atomically by
      //      bookings.ts after the GCal event is created). This means
      //      back-to-back lessons (e.g. 10:00-11:00 and 11:00-12:00) with
      //      DIFFERENT gcal_event_ids are correctly counted as TWO lessons
      //      even though their times are consecutive.
      //   2. NULL gcal_event_id (rare — gcal creation failed at the time, or
      //      a very old booking pre-dates that field) falls back to the
      //      consecutive-slot rule: same date + same status + previous
      //      end_time === current start_time → same lesson.
      //
      // A gcal-tagged slot ALWAYS breaks any synthetic (null-gcal) chain,
      // so a slot with gcal_event_id cannot be merged with a null-gcal
      // neighbour. This is the safe direction (over-warn, never under-warn).
      if (!force) {
        const today = getIsraelToday();
        const futureSlots = await db
          .select({
            date: lessonBookings.date,
            start_time: lessonBookings.start_time,
            end_time: lessonBookings.end_time,
            status: lessonBookings.status,
            gcal_event_id: lessonBookings.gcal_event_id,
          })
          .from(lessonBookings)
          .where(
            and(
              eq(lessonBookings.student_id, studentId),
              eq(lessonBookings.course_id, courseId),
              gte(lessonBookings.date, today),
              inArray(lessonBookings.status, ["approved", "pending", "cancel_requested"])
            )
          )
          .orderBy(lessonBookings.date, lessonBookings.start_time);

        const groupKeys = new Set<string>();
        let lastDate: string | null = null;
        let lastEnd: string | null = null;
        let lastStatus: string | null = null;
        let activeSyntheticKey: string | null = null;
        let syntheticIdx = 0;

        for (const s of futureSlots) {
          if (s.gcal_event_id) {
            // Real lesson group — every slot of the same lesson shares this id.
            groupKeys.add(`g:${s.gcal_event_id}`);
            // A gcal-tagged slot breaks any in-flight synthetic chain so a
            // null-gcal neighbour can never merge into it.
            activeSyntheticKey = null;
            lastDate = null;
            lastEnd = null;
            lastStatus = null;
          } else {
            const continuesChain =
              activeSyntheticKey !== null &&
              s.date === lastDate &&
              s.start_time === lastEnd &&
              s.status === lastStatus;
            if (!continuesChain) {
              activeSyntheticKey = `s:${syntheticIdx++}`;
            }
            groupKeys.add(activeSyntheticKey!);
            lastDate = s.date;
            lastEnd = s.end_time;
            lastStatus = s.status;
          }
        }

        if (groupKeys.size > 0) {
          return c.json(
            {
              error: "Student has future active lessons for this course",
              futureCount: groupKeys.size,
            },
            409
          );
        }
      }

      // Soft-archive: flip the flag. No rows are deleted.
      await db
        .update(studentCourses)
        .set({ is_active: false })
        .where(
          and(
            eq(studentCourses.student_id, studentId),
            eq(studentCourses.course_id, courseId)
          )
        );

      // Keep primary_course_id pointing at an active course only. If we just
      // archived the primary, move it to the oldest remaining active course,
      // or null when none remain. Other consumers (e.g. the learning-map
      // fallback) rely on primary never pointing at an archived course.
      if (student.primary_course_id === courseId) {
        const [nextActive] = await db
          .select({ course_id: studentCourses.course_id })
          .from(studentCourses)
          .where(
            and(
              eq(studentCourses.student_id, studentId),
              eq(studentCourses.is_active, true)
            )
          )
          .orderBy(studentCourses.added_at)
          .limit(1);
        await db
          .update(students)
          .set({ primary_course_id: nextActive?.course_id ?? null })
          .where(eq(students.id, studentId));
      }

      return c.json({ student_id: studentId, course_id: courseId, is_active: false });
    }
  )

  // POST /students/invite — create a pending invite token (no auth user yet)
  // The student will use the token to register with their own email+password.
  .post("/invite", zValidator("json", inviteSchema), async (c) => {
    const teacherId = c.get("userId");
    const body = c.req.valid("json");

    const token = crypto.randomUUID();

    const [invite] = await db
      .insert(studentInvites)
      .values({
        token,
        teacher_id: teacherId,
        full_name: body.full_name,
        grade_level: body.grade_level,
        notes: body.notes,
      })
      .returning();

    const inviteUrl = `${process.env["NEXT_PUBLIC_APP_URL"]}/register?token=${token}`;

    return c.json({
      invite_token: invite!.token,
      invite_url: inviteUrl,
      full_name: invite!.full_name,
    });
  });
