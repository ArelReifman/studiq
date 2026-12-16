import { and, eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { studentCourses } from "../db/schema.js";

/** The plain db or a transaction handle, so callers can run this inside theirs. */
type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type EnsureActiveCourseResult = "inserted" | "reactivated" | "already_active";

/**
 * Makes sure the student is actively enrolled in the course, without ever
 * duplicating the student_courses row:
 *   - no row              → insert one              → "inserted"
 *   - archived row        → set is_active = true    → "reactivated"
 *   - already active row  → leave it                → "already_active"
 *
 * It does not touch primary_course_id; each caller decides that. Used by
 * POST /students/:id/courses (the teacher adds a course) and by approving a
 * locked student's course request (routes/approvals.ts).
 */
export async function ensureActiveCourse(
  exec: Executor,
  studentId: string,
  courseId: string
): Promise<EnsureActiveCourseResult> {
  const [existing] = await exec
    .select({ is_active: studentCourses.is_active })
    .from(studentCourses)
    .where(and(eq(studentCourses.student_id, studentId), eq(studentCourses.course_id, courseId)))
    .limit(1);

  if (existing) {
    if (existing.is_active) return "already_active";
    await exec
      .update(studentCourses)
      .set({ is_active: true })
      .where(and(eq(studentCourses.student_id, studentId), eq(studentCourses.course_id, courseId)));
    return "reactivated";
  }

  await exec
    .insert(studentCourses)
    .values({ student_id: studentId, course_id: courseId })
    .onConflictDoNothing();
  return "inserted";
}
