import { and, eq, inArray, isNotNull, or } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  activityEvents,
  courseTopics,
  difficultyReports,
  homeworkItems,
  learningResources,
  lessonBookings,
  lessonSessions,
  profiles,
  studentReports,
  students,
  teacherAiFeedback,
  todoItems,
} from "../db/schema.js";
import { createAdminSupabase } from "../lib/supabase.js";
import { isSlotInPastIsrael } from "../lib/time.js";
import { deleteCalendarEvent } from "./google-calendar.js";

export type DeleteStudentResult =
  | { ok: true }
  | { ok: false; reason: "not_found" | "auth_delete_failed" };

/**
 * Removes a student completely: every row of theirs, their uploaded files,
 * their upcoming lessons on the teacher's Google Calendar, and their login.
 * With the login gone the same email can register again, and lands as a new
 * pending sign-up that the teacher has to approve.
 *
 * Order matters:
 * 1. Rows whose FK to the student has no ON DELETE rule would block the
 *    cascade, so they go first, in one transaction.
 * 2. Then the login. On the live database auth.users → profiles → students
 *    cascades through everything else in a single statement. If this step
 *    fails the student is still there and the teacher can simply retry,
 *    instead of being left with a login that has no data behind it.
 * 3. Then the profile row explicitly. A no-op on the live database (the
 *    cascade already removed it), but it keeps the result right wherever
 *    that cascade isn't present, such as the test database.
 * 4. Files and calendar events last, best-effort: a failure there is logged
 *    and never undoes or fails the deletion.
 */
export async function deleteStudent(
  teacherId: string,
  studentId: string
): Promise<DeleteStudentResult> {
  const [student] = await db
    .select({ id: students.id })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
    .limit(1);
  if (!student) return { ok: false, reason: "not_found" };

  // ── Collect what lives outside the database, before the rows are gone ──
  const lessons = await db
    .select({
      id: lessonSessions.id,
      teacher_id: lessonSessions.teacher_id,
      material_name: lessonSessions.material_name,
    })
    .from(lessonSessions)
    .where(eq(lessonSessions.student_id, studentId));
  const lessonIds = lessons.map((l) => l.id);

  // Same path the upload route writes: lessons/{teacherId}/{lessonId}.{ext}
  const lessonFiles = lessons
    .filter((l) => l.material_name)
    .map((l) => {
      const ext = (l.material_name!.split(".").pop() || "bin").toLowerCase();
      return `lessons/${l.teacher_id}/${l.id}.${ext}`;
    });

  // Resources that belong to this student only: assigned to them directly,
  // or attached to one of their personal topics.
  const personalTopics = await db
    .select({ id: courseTopics.id })
    .from(courseTopics)
    .where(eq(courseTopics.student_id, studentId));
  const personalTopicIds = personalTopics.map((t) => t.id);
  const resources = await db
    .select({ storage_path: learningResources.storage_path })
    .from(learningResources)
    .where(
      personalTopicIds.length > 0
        ? or(
            eq(learningResources.student_id, studentId),
            inArray(learningResources.topic_id, personalTopicIds)
          )
        : eq(learningResources.student_id, studentId)
    );
  const resourceFiles = resources.map((r) => r.storage_path);

  // Upcoming lessons on the teacher's calendar. One lesson can span several
  // booking rows that share an event, so an event counts as upcoming only if
  // none of its parts has started yet (a lesson in progress stays put).
  const calendarRows = await db
    .select({
      gcal_event_id: lessonBookings.gcal_event_id,
      date: lessonBookings.date,
      start_time: lessonBookings.start_time,
    })
    .from(lessonBookings)
    .where(
      and(
        eq(lessonBookings.student_id, studentId),
        eq(lessonBookings.status, "approved"),
        isNotNull(lessonBookings.gcal_event_id)
      )
    );
  const startedEvents = new Set(
    calendarRows
      .filter((b) => isSlotInPastIsrael(b.date, b.start_time))
      .map((b) => b.gcal_event_id!)
  );
  const upcomingEvents = [
    ...new Set(calendarRows.map((b) => b.gcal_event_id!)),
  ].filter((id) => !startedEvents.has(id));

  // ── 1. Rows that would block the cascade, plus logs with no FK at all ──
  await db.transaction(async (tx) => {
    await tx.delete(difficultyReports).where(eq(difficultyReports.student_id, studentId));
    await tx.delete(teacherAiFeedback).where(eq(teacherAiFeedback.student_id, studentId));
    // Feedback filed under another student can still point at one of these
    // lessons; keep it, just drop the link (same as deleteLessons does).
    if (lessonIds.length > 0) {
      await tx
        .update(teacherAiFeedback)
        .set({ source_lesson_id: null })
        .where(inArray(teacherAiFeedback.source_lesson_id, lessonIds));
    }
    await tx.delete(studentReports).where(eq(studentReports.student_id, studentId));
    await tx.delete(homeworkItems).where(eq(homeworkItems.student_id, studentId));
    await tx.delete(todoItems).where(eq(todoItems.student_id, studentId));
    await tx
      .delete(activityEvents)
      .where(
        or(
          eq(activityEvents.student_id, studentId),
          eq(activityEvents.actor_id, studentId)
        )
      );
  });

  // ── 2. The login ──
  const supabase = createAdminSupabase();
  const { error: authError } = await supabase.auth.admin.deleteUser(studentId);
  // 404 means the login is already gone, which is the state we want.
  if (authError && authError.status !== 404) {
    console.error("[students] failed to delete auth user:", authError.message);
    return { ok: false, reason: "auth_delete_failed" };
  }

  // ── 3. The profile (cascades to students and everything under it) ──
  await db.delete(profiles).where(eq(profiles.id, studentId));

  // ── 4. Files and calendar, best-effort ──
  await Promise.allSettled([
    removeFiles(supabase, [...lessonFiles, ...resourceFiles], studentId),
    ...upcomingEvents.map((eventId) => deleteCalendarEvent(teacherId, eventId)),
  ]).then((results) => {
    for (const r of results) {
      if (r.status === "rejected") {
        console.warn("[students] cleanup after delete failed:", r.reason);
      }
    }
  });

  return { ok: true };
}

/**
 * Removes the given storage paths plus everything in the student's own
 * folders: homework/{studentId}/ and solutions/{studentId}/.
 */
async function removeFiles(
  supabase: ReturnType<typeof createAdminSupabase>,
  paths: string[],
  studentId: string
): Promise<void> {
  const bucket = supabase.storage.from("uploads");
  const all = [...paths];
  for (const folder of [`homework/${studentId}`, `solutions/${studentId}`]) {
    const { data, error } = await bucket.list(folder, { limit: 1000 });
    if (error) {
      console.warn(`[students] failed to list ${folder}:`, error.message);
      continue;
    }
    for (const f of data ?? []) all.push(`${folder}/${f.name}`);
  }
  if (all.length === 0) return;
  const { error } = await bucket.remove(all);
  if (error) console.warn("[students] failed to remove files:", error.message);
}
