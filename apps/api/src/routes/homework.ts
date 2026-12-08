import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, isNotNull } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import { db } from "../db/client.js";
import {
  homeworkItems,
  difficultyReports,
  students,
  studentAiProfiles,
  profiles,
  lessonSessions,
} from "../db/schema.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { getLessonTopicTags } from "../lib/topic-visibility.js";
import { uuidParamSchema } from "../lib/validators.js";

// "pending" is the undo path — student tapped completed/failed by mistake
// and wants to revert. We then also clean up any difficulty_report we
// created on a previous "failed" mark so the AI signals don't linger.
const markSchema = z.object({
  status: z.enum(["completed", "failed", "pending"]),
});

const lessonIdRequiredQuery = z.object({ lesson_id: z.string().uuid() });

export const homeworkRoutes = new Hono()
  .use(authMiddleware)

  // GET /homework/pending-submissions — teacher: all submitted files not yet reviewed
  .get("/pending-submissions", requireRole("teacher"), async (c) => {
    const teacherId = c.get("userId");

    const rows = await db
      .select({
        id: homeworkItems.id,
        title: homeworkItems.title,
        file_url: homeworkItems.file_url,
        file_name: homeworkItems.file_name,
        created_at: homeworkItems.created_at,
        student_id: homeworkItems.student_id,
        student_name: profiles.full_name,
      })
      .from(homeworkItems)
      .innerJoin(students, eq(students.id, homeworkItems.student_id))
      .innerJoin(profiles, eq(profiles.id, homeworkItems.student_id))
      .where(
        and(
          eq(students.teacher_id, teacherId),
          isNotNull(homeworkItems.file_url)
        )
      )
      .orderBy(homeworkItems.created_at);

    return c.json(rows);
  })

  // GET /homework?lesson_id=
  .get("/", zValidator("query", lessonIdRequiredQuery), async (c) => {
    const userId = c.get("userId");
    const role = c.get("userRole");
    const lessonId = c.req.valid("query").lesson_id;

    const whereClause =
      role === "student"
        ? and(
            eq(homeworkItems.lesson_id, lessonId),
            eq(homeworkItems.student_id, userId)
          )
        : eq(homeworkItems.lesson_id, lessonId);

    const items = await db
      .select()
      .from(homeworkItems)
      .where(whereClause)
      .orderBy(homeworkItems.order_index);

    return c.json(items);
  })

  // PATCH /homework/:id/mark — the critical route
  .patch(
    "/:id/mark",
    requireRole("student"),
    zValidator("param", uuidParamSchema),
    zValidator("json", markSchema),
    async (c) => {
      const studentId = c.get("userId");
      const itemId = c.req.valid("param").id;
      const { status } = c.req.valid("json");
      const now = new Date();

      // Update homework item (verify ownership via student_id). When
      // reverting to pending we clear marked_at too so the timeline is
      // truthful — the item is back to untouched.
      const [updated] = await db
        .update(homeworkItems)
        .set({
          status,
          marked_at: status === "pending" ? null : now,
        })
        .where(
          and(
            eq(homeworkItems.id, itemId),
            eq(homeworkItems.student_id, studentId)
          )
        )
        .returning();

      if (!updated) return c.json({ error: "Homework item not found" }, 404);

      // Undo path: drop any difficulty_reports tied to this item so the
      // AI doesn't keep treating the failure as real signal.
      if (status === "pending") {
        await db
          .delete(difficultyReports)
          .where(
            and(
              eq(difficultyReports.source_type, "homework"),
              eq(difficultyReports.source_id, itemId)
            )
          );
        return c.json({
          item: {
            id: updated.id,
            status: updated.status,
            marked_at: updated.marked_at,
          },
          difficulty_report: null,
        });
      }

      let difficultyReport = null;

      if (status === "failed") {
        // 1. Get teacher_id for this student
        const [student] = await db
          .select({ teacher_id: students.teacher_id })
          .from(students)
          .where(eq(students.id, studentId))
          .limit(1);

        if (!student) return c.json({ error: "Student not found" }, 500);

        // 2. Resolve this item's lesson's course, so the difficulty report
        // can be filtered by course later (weak-topics signal for the AI
        // profile) instead of mixing across the student's whole history.
        const [lesson] = await db
          .select({ course_id: lessonSessions.course_id })
          .from(lessonSessions)
          .where(eq(lessonSessions.id, updated.lesson_id))
          .limit(1);

        // 3. Create difficulty report immediately
        const [report] = await db
          .insert(difficultyReports)
          .values({
            student_id: studentId,
            teacher_id: student.teacher_id,
            source_type: "homework",
            source_id: itemId,
            course_id: lesson?.course_id ?? null,
            topic_tags: [],
            description: `קושי בשיעורי הבית: ${updated.title}`,
          })
          .returning();

        difficultyReport = report;

        // 4. Tag it with the lesson's topic (async — don't block response)
        if (report) {
          const tagging = getLessonTopicTags(updated.lesson_id, studentId)
            .then(async (tags) => {
              await db
                .update(difficultyReports)
                .set({ topic_tags: tags })
                .where(eq(difficultyReports.id, report.id));

              // Update AI profile weak topics
              const [profile] = await db
                .select()
                .from(studentAiProfiles)
                .where(eq(studentAiProfiles.student_id, studentId))
                .limit(1);

              if (profile) {
                const mergedWeak = Array.from(
                  new Set([...profile.weak_topics, ...tags])
                );
                await db
                  .update(studentAiProfiles)
                  .set({
                    weak_topics: mergedWeak,
                    total_failures: profile.total_failures + 1,
                    updated_at: new Date(),
                  })
                  .where(eq(studentAiProfiles.student_id, studentId));
              }
            })
            .catch(console.error);
          try {
            waitUntil(tagging);
          } catch {
            // Outside Vercel (local dev, tests) the job simply keeps running.
          }
        }
      }

      return c.json({
        item: { id: updated.id, status: updated.status, marked_at: updated.marked_at },
        difficulty_report: difficultyReport
          ? { id: difficultyReport.id }
          : null,
      });
    }
  );
