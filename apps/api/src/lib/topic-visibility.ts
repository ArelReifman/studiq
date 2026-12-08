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
import { and, eq, exists, inArray, isNull, notExists, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "../db/client.js";
import {
  courseTopics,
  lessonSessions,
  studentHiddenTopics,
  studentTopicNames,
  studentTopicOrder,
} from "../db/schema.js";

/**
 * WHERE fragment for the topics a viewer may see.
 *   studentId = null → course topics only (the syllabus).
 *   studentId = S    → course topics + S's own personal topics, minus the
 *                      topics the teacher removed from S's map (migration
 *                      036) and their subtopics.
 *
 * Must be used on a query FROM course_topics (unaliased): the hidden-topic
 * check is correlated on course_topics.id / parent_topic_id.
 */
export function topicsVisibleTo(studentId: string | null): SQL {
  if (!studentId) return isNull(courseTopics.student_id);
  return and(ownedOrShared(studentId), notExists(hiddenRowFor(studentId)))!;
}

/**
 * WHERE fragment for the topics the teacher removed from this student's map:
 * ones S would otherwise see, hidden directly or through their parent. The
 * exact complement of topicsVisibleTo(S) within S's own/shared topics.
 */
export function topicsHiddenFrom(studentId: string): SQL {
  return and(ownedOrShared(studentId), exists(hiddenRowFor(studentId)))!;
}

function ownedOrShared(studentId: string): SQL {
  return or(isNull(courseTopics.student_id), eq(courseTopics.student_id, studentId))!;
}

/** Correlated subquery: a student_hidden_topics row of S for this topic or its parent. */
function hiddenRowFor(studentId: string) {
  return db
    .select({ one: sql`1` })
    .from(studentHiddenTopics)
    .where(
      and(
        eq(studentHiddenTopics.student_id, studentId),
        or(
          eq(studentHiddenTopics.topic_id, courseTopics.id),
          eq(studentHiddenTopics.topic_id, courseTopics.parent_topic_id)
        )
      )
    );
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

/**
 * Topic tag for a task the student got stuck on: the map topic of its lesson,
 * by the names this student sees. A subtopic comes with its main topic
 * ("גבולות: חלק שני"), because many subtopic names say little on their own.
 * A lesson that is not linked to a topic is tagged with its title.
 *
 * The topic is reached through the student's own lesson, so it can't be
 * another student's personal topic.
 */
export async function getLessonTopicTags(
  lessonId: string,
  studentId: string
): Promise<string[]> {
  const mainTopics = alias(courseTopics, "main_topics");
  const [lesson] = await db
    .select({
      title: lessonSessions.title,
      topicId: courseTopics.id,
      topicName: courseTopics.name,
      mainId: mainTopics.id,
      mainName: mainTopics.name,
    })
    .from(lessonSessions)
    .leftJoin(courseTopics, eq(courseTopics.id, lessonSessions.topic_id))
    .leftJoin(mainTopics, eq(mainTopics.id, courseTopics.parent_topic_id))
    .where(eq(lessonSessions.id, lessonId))
    .limit(1);

  if (!lesson) return [];
  if (!lesson.topicId || !lesson.topicName) return [lesson.title];

  const custom = await getTopicNameOverrides(
    studentId,
    lesson.mainId ? [lesson.topicId, lesson.mainId] : [lesson.topicId]
  );
  const topic = custom.get(lesson.topicId) ?? lesson.topicName;
  if (!lesson.mainId) return [topic];
  return [`${custom.get(lesson.mainId) ?? lesson.mainName}: ${topic}`];
}

/** topic_id → this student's position among its siblings (migration 035). */
export async function getTopicPositions(
  studentId: string,
  topicIds: string[]
): Promise<Map<string, number>> {
  if (topicIds.length === 0) return new Map();
  const rows = await db
    .select({ topic_id: studentTopicOrder.topic_id, position: studentTopicOrder.position })
    .from(studentTopicOrder)
    .where(
      and(
        eq(studentTopicOrder.student_id, studentId),
        inArray(studentTopicOrder.topic_id, topicIds)
      )
    );
  return new Map(rows.map((r) => [r.topic_id, r.position]));
}

type OrderableTopic = {
  id: string;
  student_id: string | null;
  order_index: number;
  created_at: Date;
};

/**
 * The order of sibling topics on one student's map:
 *   1. topics the teacher placed for this student, by position;
 *   2. then the rest in the default order: course topics by order_index,
 *      then personal topics oldest first.
 * With no positions this is exactly the default (syllabus) order, so a
 * topic added later always lands at the end for a customised student.
 */
export function topicComparator(positions: Map<string, number> = new Map()) {
  return (a: OrderableTopic, b: OrderableTopic): number => {
    const pa = positions.get(a.id);
    const pb = positions.get(b.id);
    if (pa !== undefined || pb !== undefined) {
      if (pa === undefined) return 1;
      if (pb === undefined) return -1;
      if (pa !== pb) return pa - pb;
    }
    const personalA = a.student_id !== null ? 1 : 0;
    const personalB = b.student_id !== null ? 1 : 0;
    if (personalA !== personalB) return personalA - personalB;
    if (personalA === 1) return a.created_at.getTime() - b.created_at.getTime();
    return a.order_index - b.order_index;
  };
}
