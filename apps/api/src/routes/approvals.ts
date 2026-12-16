/**
 * Teacher approvals — review pending student registrations and approve/reject.
 *
 * SECURITY MODEL
 * - All endpoints require an authenticated teacher (role gate).
 * - Approving a student creates the `students` row pointing at the approving
 *   teacher, plus an empty `student_ai_profiles` row. This is done atomically
 *   inside a Drizzle transaction so a partial state can never be observed.
 * - Race condition: if two teachers approve the same student simultaneously,
 *   the second transaction sees status != 'pending' and aborts with 409.
 * - Reject, like approve, only acts on a student who is still pending.
 * - Rejected accounts are kept (not deleted) so the same email cannot
 *   re-register cheaply, and so an audit trail exists.
 */
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, desc, sql, or, isNull, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client.js";
import { profiles, students, studentAiProfiles, studentCourses, courses } from "../db/schema.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { userIdParamSchema } from "../lib/validators.js";
import { audit } from "../lib/audit.js";
import { ensureActiveCourse } from "../services/student-courses.js";

// A student the teacher locked by hand (POST /students/:id/lock) is 'pending'
// from the moment of the lock, but only belongs on this page once they try to
// come back, which stamps reapproval_requested_at (lib/inactivity.ts).
const waitingForTeacher = and(
  eq(profiles.status, "pending"),
  or(isNull(profiles.lock_reason), isNotNull(profiles.reapproval_requested_at))
);

const requestedCourse = alias(courses, "requested_course");

const approveSchema = z.object({
  grade_level: z.string().max(20).optional(),
  notes: z.string().max(1000).optional(),
});

export const approvalsRoutes = new Hono()
  .use("*", authMiddleware)
  .use("*", requireRole("teacher"))

  // GET /approvals — list pending students.
  // Joins courses by signup_course_id so the teacher sees which course the
  // student picked at signup right inside the approval row — saves a round
  // trip and gives one-glance context.
  .get("/", async (c) => {
    const pending = await db
      .select({
        id: profiles.id,
        email: profiles.email,
        full_name: profiles.full_name,
        signup_note: profiles.signup_note,
        signup_course_id: profiles.signup_course_id,
        signup_course_name: courses.name,
        created_at: profiles.created_at,
        // Set only for a student sent back to 'pending' after a long break
        // (lib/inactivity.ts). The UI labels those rows "returning".
        reapproval_requested_at: profiles.reapproval_requested_at,
        last_seen_at: profiles.last_seen_at,
        // Set when the teacher locked the student by hand; the UI labels the
        // row "locked" with this reason instead of "returning".
        lock_reason: profiles.lock_reason,
        locked_at: profiles.locked_at,
        // The course a locked student asked to join, and whether they had it
        // before ("repeat a course").
        requested_course_id: profiles.requested_course_id,
        requested_course_name: requestedCourse.name,
        requested_course_repeat: sql<boolean>`exists (
          select 1 from ${studentCourses}
          where ${studentCourses.student_id} = ${profiles.id}
            and ${studentCourses.course_id} = ${profiles.requested_course_id})`,
        course_requested_at: profiles.course_requested_at,
      })
      .from(profiles)
      .leftJoin(courses, eq(courses.id, profiles.signup_course_id))
      .leftJoin(requestedCourse, eq(requestedCourse.id, profiles.requested_course_id))
      .where(waitingForTeacher)
      // Newest request first. A returning student signed up long ago, so
      // sorting by created_at alone would bury them at the bottom.
      .orderBy(
        desc(
          sql`coalesce(${profiles.course_requested_at}, ${profiles.reapproval_requested_at}, ${profiles.created_at})`
        )
      );

    return c.json({ pending });
  })

  // GET /approvals/count — quick badge count for the dashboard nav
  .get("/count", async (c) => {
    const rows = await db
      .select({ id: profiles.id })
      .from(profiles)
      .where(waitingForTeacher);
    return c.json({ count: rows.length });
  })

  // POST /approvals/:userId/approve — assign student to this teacher
  .post(
    "/:userId/approve",
    zValidator("param", userIdParamSchema),
    zValidator("json", approveSchema),
    async (c) => {
      const userId = c.req.valid("param").userId;
      const teacherId = c.get("userId");
      const body = c.req.valid("json");
      const now = new Date();

      // Pre-flight: confirm the target is a pending student before opening
      // a transaction. Cheaper than rolling back, and avoids a misleading 500.
      // Also pulls signup_course_id so we can carry it across to the
      // students row — gives the new account a primed learning map.
      const [target] = await db
        .select({
          status: profiles.status,
          role: profiles.role,
          signup_course_id: profiles.signup_course_id,
          // A locked student's course request; approving enrolls them in it.
          requested_course_id: profiles.requested_course_id,
          lock_reason: profiles.lock_reason,
        })
        .from(profiles)
        .where(eq(profiles.id, userId))
        .limit(1);

      if (!target) return c.json({ error: "User not found" }, 404);
      if (target.role !== "student") return c.json({ error: "User is not a student" }, 400);
      if (target.status === "approved") return c.json({ error: "Already approved" }, 409);
      if (target.status === "rejected") return c.json({ error: "Account was rejected" }, 409);

      try {
        await db.transaction(async (tx) => {
          // Atomic guard: only flip pending → approved. The status='pending'
          // predicate prevents two teachers from double-approving.
          const updated = await tx
            .update(profiles)
            .set({
              status: "approved",
              approved_at: now,
              approved_by: teacherId,
              updated_at: now,
              // Restart the inactivity clock. Without this a returning
              // student would still look idle and be sent straight back to
              // 'pending' on their very next request.
              last_seen_at: now,
              reapproval_requested_at: null,
              // Approving also ends a manual lock and its course request.
              lock_reason: null,
              locked_at: null,
              requested_course_id: null,
              course_requested_at: null,
            })
            .where(and(eq(profiles.id, userId), eq(profiles.status, "pending")))
            .returning({ id: profiles.id });

          if (updated.length === 0) {
            // Lost the race — another teacher approved/rejected in the meantime.
            throw new Error("RACE_LOST");
          }

          // Idempotent inserts so a retry after partial failure stays safe.
          const existingStudent = await tx
            .select({ id: students.id })
            .from(students)
            .where(eq(students.id, userId))
            .limit(1);

          if (existingStudent.length === 0) {
            await tx.insert(students).values({
              id: userId,
              teacher_id: teacherId,
              grade_level: body.grade_level ?? null,
              notes: body.notes ?? null,
              primary_course_id: target.signup_course_id ?? null,
            });
            await tx.insert(studentAiProfiles).values({ student_id: userId });
            if (target.signup_course_id) {
              await tx
                .insert(studentCourses)
                .values({ student_id: userId, course_id: target.signup_course_id })
                .onConflictDoNothing();
            }
          } else if (target.lock_reason && target.requested_course_id) {
            // A locked student who asked for a course: enroll them (or bring
            // the course back from the archive for a repeat) and make it
            // their primary course, so the map opens on it. Their other
            // courses stay as they are. A student back after 60 days has no
            // request and is approved without touching courses, as before.
            await ensureActiveCourse(tx, userId, target.requested_course_id);
            await tx
              .update(students)
              .set({ primary_course_id: target.requested_course_id })
              .where(eq(students.id, userId));
          }
        });
      } catch (err) {
        const msg = (err as Error).message;
        if (msg === "RACE_LOST") return c.json({ error: "Status changed concurrently" }, 409);
        console.error("[APPROVALS] approve failed:", err);
        return c.json({ error: "Failed to approve" }, 500);
      }

      await audit(c, {
        event: "approvals.student_approved",
        target_id: userId,
        detail: { grade_level: body.grade_level, has_notes: !!body.notes },
      });

      return c.json({ message: "Approved", userId });
    }
  )

  // POST /approvals/:userId/reject — turn down a pending student registration.
  // Same guards as approve: only a student who is still pending. Without
  // them any teacher could reject any account, including another teacher's
  // or an approved student's, and lock them out of the app.
  .post("/:userId/reject", zValidator("param", userIdParamSchema), async (c) => {
    const userId = c.req.valid("param").userId;
    const now = new Date();

    const [target] = await db
      .select({ status: profiles.status, role: profiles.role })
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    if (!target) return c.json({ error: "User not found" }, 404);
    if (target.role !== "student") return c.json({ error: "User is not a student" }, 400);
    if (target.status !== "pending") return c.json({ error: "Not pending approval" }, 409);

    // The status predicate keeps this atomic against a concurrent approve.
    const updated = await db
      .update(profiles)
      .set({ status: "rejected", rejected_at: now, updated_at: now })
      .where(and(eq(profiles.id, userId), eq(profiles.status, "pending")))
      .returning({ id: profiles.id });

    if (updated.length === 0) {
      return c.json({ error: "Status changed concurrently" }, 409);
    }

    await audit(c, {
      event: "approvals.student_rejected",
      target_id: userId,
    });

    return c.json({ message: "Rejected", userId });
  });
