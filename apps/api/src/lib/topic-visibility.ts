/**
 * Who may see which course topic (migration 034).
 *
 * A course_topics row is either
 *   - a COURSE topic   (student_id IS NULL)  → part of the syllabus, every
 *     student in the course sees it;
 *   - a PERSONAL topic (student_id = S)      → exists only on student S's
 *     map. No other student, and not the course syllabus page, may ever
 *     see it, its name, or anything attached to it.
 *
 * Every read of a course's topics must use one of these helpers. A query on
 * course_topics filtered only by course_id would leak personal topics.
 */
import { and, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { db } from "../db/client.js";
import { courseTopics, studentTopicNames } from "../db/schema.js";

/**
 * WHERE fragment for the topics a viewer may see.
 *   studentId = null → course topics only (the syllabus).
 *   studentId = S    → course topics + S's own personal topics.
 */
export function topicsVisibleTo(studentId: string | null): SQL {
  if (!studentId) return isNull(courseTopics.student_id);
  return or(
    isNull(courseTopics.student_id),
    eq(courseTopics.student_id, studentId)
  )!;
}

/**
 * Looks up one topic of `courseId` that `studentId` may see (pass null for
 * "course topics only"). Returns null when the topic doesn't exist, belongs
 * to another course, or is another student's personal topic, so callers can
 * answer 404 without revealing which of those it was.
 */
export async function findVisibleTopic(
  topicId: string,
  courseId: string | null,
  studentId: string | null
): Promise<{ id: string; course_id: string; student_id: string | null } | null> {
  const [row] = await db
    .select({
      id: courseTopics.id,
      course_id: courseTopics.course_id,
      student_id: courseTopics.student_id,
    })
    .from(courseTopics)
    .where(
      and(
        eq(courseTopics.id, topicId),
        courseId ? eq(courseTopics.course_id, courseId) : undefined,
        topicsVisibleTo(studentId)
      )
    )
    .limit(1);
  return row ?? null;
}

/** topic_id → this student's custom name, for the given topics. */
export async function getTopicNameOverrides(
  studentId: string,
  topicIds: string[]
): Promise<Map<string, string>> {
  if (topicIds.length === 0) return new Map();
  const rows = await db
    .select({ topic_id: studentTopicNames.topic_id, name: studentTopicNames.name })
    .from(studentTopicNames)
    .where(
      and(
        eq(studentTopicNames.student_id, studentId),
        inArray(studentTopicNames.topic_id, topicIds)
      )
    );
  return new Map(rows.map((r) => [r.topic_id, r.name]));
}
