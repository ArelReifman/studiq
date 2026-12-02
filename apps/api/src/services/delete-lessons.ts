import { and, eq, inArray } from "drizzle-orm";
import { db } from "../db/client.js";
import {
  difficultyReports,
  homeworkItems,
  lessonSessions,
  teacherAiFeedback,
  todoItems,
} from "../db/schema.js";
import { createAdminSupabase } from "../lib/supabase.js";

/**
 * Hard-deletes lessons owned by `teacherId`. Ids the teacher doesn't own are
 * skipped. Returns the ids actually deleted.
 *
 * Shared by DELETE /lessons/:id and removing a topic from a student's map
 * with "delete its lessons" (PUT /students/:id/hidden-topics).
 */
export async function deleteLessons(
  teacherId: string,
  lessonIds: string[]
): Promise<string[]> {
  if (lessonIds.length === 0) return [];

  const owned = await db
    .select({ id: lessonSessions.id, material_name: lessonSessions.material_name })
    .from(lessonSessions)
    .where(
      and(
        inArray(lessonSessions.id, lessonIds),
        eq(lessonSessions.teacher_id, teacherId)
      )
    );
  if (owned.length === 0) return [];
  const ids = owned.map((l) => l.id);

  // Remove storage objects, if any (best-effort, doesn't block deletion).
  const paths = owned
    .filter((l) => l.material_name)
    .map((l) => {
      const ext = (l.material_name!.split(".").pop() || "bin").toLowerCase();
      return `lessons/${teacherId}/${l.id}.${ext}`;
    });
  if (paths.length > 0) {
    try {
      await createAdminSupabase().storage.from("uploads").remove(paths);
    } catch (err) {
      console.warn("[lessons] failed to remove storage object:", err);
    }
  }

  await db.transaction(async (tx) => {
    // difficulty_reports.source_id is a polymorphic reference to either a
    // homework_item or todo_item — there's no FK so the FK cascade can't
    // touch them. Wipe them explicitly before the cascade removes the
    // items they were pointing at, otherwise the teacher keeps seeing
    // stale "recent struggles" entries for a lesson that no longer exists.
    const [hw, td] = await Promise.all([
      tx
        .select({ id: homeworkItems.id })
        .from(homeworkItems)
        .where(inArray(homeworkItems.lesson_id, ids)),
      tx
        .select({ id: todoItems.id })
        .from(todoItems)
        .where(inArray(todoItems.lesson_id, ids)),
    ]);
    const sourceIds = [...hw.map((h) => h.id), ...td.map((t) => t.id)];
    if (sourceIds.length > 0) {
      await tx
        .delete(difficultyReports)
        .where(inArray(difficultyReports.source_id, sourceIds));
    }

    // teacher_ai_feedback.source_lesson_id references the lesson with a FK
    // that has no ON DELETE rule (defaults to NO ACTION / RESTRICT), so a
    // straight delete would be blocked whenever AI feedback points here.
    // Null the reference instead of deleting — preserves the teacher's
    // feedback history (which still trains the AI) while unblocking deletion.
    await tx
      .update(teacherAiFeedback)
      .set({ source_lesson_id: null })
      .where(inArray(teacherAiFeedback.source_lesson_id, ids));

    // DB cascade cleans up homework_items and todo_items (FK ON DELETE CASCADE).
    await tx.delete(lessonSessions).where(inArray(lessonSessions.id, ids));
  });

  return ids;
}
