/**
 * "שיעור מהאייפד": the lesson inbox.
 *
 * A PDF shared from the teacher's iPad lands in inbox/<teacher>/<item>.pdf in
 * the private uploads bucket, with a lesson_inbox row. The file name finds the
 * topic (services/inbox/match-topic.ts), the page is read for the to-dos when
 * the teacher has that switched on, and the item waits. Approving it creates a
 * normal lesson, exactly like a manual one; until then students see nothing.
 *
 * Everything here sits beside the existing lesson code: it inserts the same
 * rows the manual create route inserts and never changes existing ones.
 */
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "../../db/client.js";
import {
  courseTopics,
  courses,
  inboxSettings,
  lessonInbox,
  lessonSessions,
  profiles,
  studentCourses,
  students,
  studentTopicLocks,
  todoItems,
} from "../../db/schema.js";
import { createAdminSupabase } from "../../lib/supabase.js";
import { escapeTelegramHtml, notifyTelegram } from "../../lib/notify.js";
import { findVisibleTopic, getTopicNameOverrides, topicsVisibleTo } from "../../lib/topic-visibility.js";
import { buildDraftContext, draftTodosFromPdf, DRAFT_MODEL } from "../ai/draft-from-file.js";
import { matchTopic, type MatchCandidate, type MatchResult } from "./match-topic.js";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const BUCKET = "uploads";
export const INBOX_MAX_BYTES = 20 * 1024 * 1024;
/** Used when page reading is switched off or failed; the teacher edits it before approving. */
export const DEFAULT_TODO: { title: string; description: string | null } = { title: "לשחזר ולפתור את השאלות בקובץ", description: null };

export function inboxPathFor(teacherId: string, itemId: string): string {
  return `inbox/${teacherId}/${itemId}.pdf`;
}

export function isInboxPathOf(path: string, teacherId: string): string | null {
  const m = path.match(/^inbox\/([0-9a-f-]{36})\/([0-9a-f-]{36})\.pdf$/);
  return m && m[1] === teacherId ? (m[2] ?? null) : null;
}

// ─── Settings ─────────────────────────────────────────────────────────────────

export async function getReadPages(teacherId: string): Promise<boolean> {
  const [row] = await db
    .select({ read_pages: inboxSettings.read_pages })
    .from(inboxSettings)
    .where(eq(inboxSettings.teacher_id, teacherId))
    .limit(1);
  return row?.read_pages ?? true;
}

export async function setReadPages(teacherId: string, readPages: boolean): Promise<void> {
  await db
    .insert(inboxSettings)
    .values({ teacher_id: teacherId, read_pages: readPages })
    .onConflictDoUpdate({
      target: inboxSettings.teacher_id,
      set: { read_pages: readPages, updated_at: new Date() },
    });
}

// ─── The student's map ────────────────────────────────────────────────────────

/** Topics a lesson can go on: leaf topics the student sees, in their active courses of this teacher. */
export async function loadCandidates(teacherId: string, studentId: string): Promise<MatchCandidate[]> {
  const rows = await db
    .select({
      id: courseTopics.id,
      name: courseTopics.name,
      parent_topic_id: courseTopics.parent_topic_id,
      course_id: courseTopics.course_id,
    })
    .from(courseTopics)
    .innerJoin(studentCourses, eq(studentCourses.course_id, courseTopics.course_id))
    .innerJoin(courses, eq(courses.id, courseTopics.course_id))
    .where(
      and(
        eq(studentCourses.student_id, studentId),
        eq(studentCourses.is_active, true),
        eq(courses.teacher_id, teacherId),
        topicsVisibleTo(studentId)
      )
    );
  const parents = new Set(rows.map((r) => r.parent_topic_id).filter(Boolean));
  const leaves = rows.filter((r) => !parents.has(r.id));
  const renamed = await getTopicNameOverrides(studentId, leaves.map((l) => l.id));
  return leaves.map((l) => ({
    id: l.id,
    name: renamed.get(l.id) ?? l.name,
    baseName: l.name,
    parentId: l.parent_topic_id,
    courseId: l.course_id,
  }));
}

export async function ownsStudent(teacherId: string, studentId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: students.id })
    .from(students)
    .where(and(eq(students.id, studentId), eq(students.teacher_id, teacherId)))
    .limit(1);
  return !!row;
}

// ─── Receiving a file ─────────────────────────────────────────────────────────

/** Creates the inbox row for a file already uploaded to its inbox path. Returns the item id. */
export async function createInboxItem(input: {
  teacherId: string;
  /** Null when nobody knows yet (the calendar couldn't tell); the teacher picks later. */
  studentId: string | null;
  itemId: string;
  fileName: string;
}): Promise<{ id: string; match: MatchResult }> {
  const match: MatchResult = input.studentId
    ? matchTopic(input.fileName, await loadCandidates(input.teacherId, input.studentId))
    : { kind: "no_match" };
  await db.insert(lessonInbox).values({
    id: input.itemId,
    teacher_id: input.teacherId,
    student_id: input.studentId,
    file_path: inboxPathFor(input.teacherId, input.itemId),
    file_name: input.fileName.slice(0, 255),
    course_id: match.kind === "matched" || match.kind === "new_part" ? match.courseId : null,
    topic_id: match.kind === "matched" ? match.topicId : null,
    new_topic_name: match.kind === "new_part" ? match.name.slice(0, 120) : null,
    new_topic_parent_id: match.kind === "new_part" ? match.parentId : null,
    match_status: match.kind,
    read_status: "pending",
  });
  return { id: input.itemId, match };
}

/**
 * Reads the page (when switched on) and tells the teacher on Telegram. Runs
 * after the response; it never throws, and a failed read leaves an item the
 * teacher can still approve with a to-do they write.
 */
export async function processInboxItem(itemId: string): Promise<void> {
  try {
    const [item] = await db.select().from(lessonInbox).where(eq(lessonInbox.id, itemId)).limit(1);
    if (!item || item.status !== "pending") return;

    let todos = [DEFAULT_TODO];
    let readStatus: "done" | "failed" | "off" = "off";
    let aiDraft: unknown = null;

    if (await getReadPages(item.teacher_id)) {
      try {
        const { data, error } = await createAdminSupabase().storage.from(BUCKET).download(item.file_path);
        if (error || !data) throw new Error("file_missing");
        const pdf = Buffer.from(await data.arrayBuffer());
        const topicName = await topicNameOf(item);
        const ctx = item.student_id
          ? await buildDraftContext(item.teacher_id, item.student_id, item.course_id, { includeProfile: true, topicName })
          : await buildDraftContext(item.teacher_id, "", null, { topicName });
        const draft = await draftTodosFromPdf(pdf, ctx);
        if (draft.todos.length) todos = draft.todos;
        readStatus = "done";
        aiDraft = { v: 1, model: DRAFT_MODEL, questions: draft.questions, todos: draft.todos };
      } catch (err) {
        readStatus = "failed";
        console.warn(`[inbox] page read failed: ${(err as Error).name}`);
      }
    }

    await db
      .update(lessonInbox)
      .set({ todos, read_status: readStatus, ai_draft: aiDraft, updated_at: new Date() })
      .where(and(eq(lessonInbox.id, itemId), eq(lessonInbox.status, "pending")));

    await notifyTelegram(await telegramText(item, todos.length, readStatus));
  } catch (err) {
    console.warn(`[inbox] processing failed: ${(err as Error).name}`);
  }
}

async function topicNameOf(item: typeof lessonInbox.$inferSelect): Promise<string | null> {
  if (item.new_topic_name) return item.new_topic_name;
  if (!item.topic_id || !item.student_id) return null;
  const renamed = await getTopicNameOverrides(item.student_id, [item.topic_id]);
  if (renamed.has(item.topic_id)) return renamed.get(item.topic_id) ?? null;
  const [t] = await db.select({ name: courseTopics.name }).from(courseTopics).where(eq(courseTopics.id, item.topic_id)).limit(1);
  return t?.name ?? null;
}

async function telegramText(
  item: typeof lessonInbox.$inferSelect,
  todoCount: number,
  readStatus: string
): Promise<string> {
  const [p] = item.student_id
    ? await db
        .select({ name: profiles.full_name })
        .from(students)
        .innerJoin(profiles, eq(profiles.id, students.id))
        .where(eq(students.id, item.student_id))
        .limit(1)
    : [];
  const who = item.student_id ? escapeTelegramHtml(p?.name ?? "תלמיד") : "צריך לבחור תלמיד";
  const topic = await topicNameOf(item);
  const where = topic ? escapeTelegramHtml(topic) + (item.new_topic_name ? " (חלק חדש)" : "") : "צריך לבחור נושא";
  const tasks = readStatus === "done" ? `${todoCount} משימות` : readStatus === "failed" ? "לא הצלחתי לקרוא את הדף" : "קריאת דפים כבויה";
  return `📥 <b>שיעור ממתין לאישור</b>\n${who} · ${where}\n${tasks}`;
}

// ─── Approving ────────────────────────────────────────────────────────────────

export class InboxError extends Error {
  constructor(public code: "not_found" | "no_student" | "no_topic" | "topic_gone" | "active_exists" | "file_missing" | "not_pending") {
    super(code);
  }
}

/**
 * Opens the lesson's topic, and any parent above it, on THIS student's map.
 * Uses the same per-student switch as the lock button on the teacher's map
 * (student_topic_locks), and only writes where the topic is locked for this
 * student now. Other students and the syllabus are untouched. A topic waiting
 * on an unmastered prerequisite stays locked: that rule is the map's own.
 */
async function openOnMap(tx: Tx, studentId: string, topicId: string): Promise<void> {
  let id: string | null = topicId;
  for (let depth = 0; id && depth < 10; depth++) {
    const [row] = await tx
      .select({
        parent: courseTopics.parent_topic_id,
        base: courseTopics.is_locked,
        override: studentTopicLocks.is_locked,
      })
      .from(courseTopics)
      .leftJoin(
        studentTopicLocks,
        and(eq(studentTopicLocks.topic_id, courseTopics.id), eq(studentTopicLocks.student_id, studentId))
      )
      .where(eq(courseTopics.id, id))
      .limit(1);
    if (!row) return;
    if ((row.override ?? row.base) === true) {
      await tx
        .insert(studentTopicLocks)
        .values({ student_id: studentId, topic_id: id, is_locked: false })
        .onConflictDoUpdate({
          target: [studentTopicLocks.student_id, studentTopicLocks.topic_id],
          set: { is_locked: false, updated_at: new Date() },
        });
    }
    id = row.parent;
  }
}

/**
 * Turns a pending item into a normal lesson. Order matters so a failure leaves
 * nothing half-made: the file is copied to the lesson's path first (invisible
 * without a lesson row), then one transaction adds the personal subtopic if
 * needed, the lesson, its to-dos and marks the item approved. If the
 * transaction fails, the copied file is removed and the item stays pending.
 */
export async function approveInboxItem(teacherId: string, itemId: string): Promise<{ lessonId: string }> {
  const [item] = await db
    .select()
    .from(lessonInbox)
    .where(and(eq(lessonInbox.id, itemId), eq(lessonInbox.teacher_id, teacherId)))
    .limit(1);
  if (!item) throw new InboxError("not_found");
  if (item.status !== "pending") throw new InboxError("not_pending");
  if (!item.student_id) throw new InboxError("no_student");
  const studentId = item.student_id;
  if (!item.course_id || (!item.topic_id && !item.new_topic_name)) throw new InboxError("no_topic");
  const courseId = item.course_id;

  // The topic must still be on the student's map.
  let existingTopicId: string | null = null;
  if (item.topic_id) {
    if (!(await findVisibleTopic(item.topic_id, courseId, studentId))) throw new InboxError("topic_gone");
    existingTopicId = item.topic_id;
    const [active] = await db
      .select({ id: lessonSessions.id })
      .from(lessonSessions)
      .where(
        and(
          eq(lessonSessions.student_id, studentId),
          eq(lessonSessions.course_id, courseId),
          eq(lessonSessions.topic_id, item.topic_id),
          eq(lessonSessions.status, "active")
        )
      )
      .limit(1);
    if (active) throw new InboxError("active_exists");
  } else {
    // The course must still be active for the student, and a parent still visible.
    const [enrolled] = await db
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
    if (!enrolled) throw new InboxError("topic_gone");
    if (item.new_topic_parent_id && !(await findVisibleTopic(item.new_topic_parent_id, courseId, studentId))) {
      throw new InboxError("topic_gone");
    }
  }

  const lessonId = randomUUID();
  const lessonPath = `lessons/${teacherId}/${lessonId}.pdf`;
  const storage = createAdminSupabase().storage.from(BUCKET);
  const { error: copyError } = await storage.copy(item.file_path, lessonPath);
  if (copyError) throw new InboxError("file_missing");
  const materialUrl = storage.getPublicUrl(lessonPath).data.publicUrl;

  const topicTitle = (await topicNameOf(item)) ?? "שיעור";
  try {
    await db.transaction(async (tx) => {
      let topicId = existingTopicId;
      if (!topicId) {
        // Same insert as POST /students/:id/topics: personal, unlocked, last at its level.
        const [orderRow] = await tx
          .select({ maxOrder: sql<number>`coalesce(max(${courseTopics.order_index}), -1)` })
          .from(courseTopics)
          .where(and(eq(courseTopics.course_id, courseId), topicsVisibleTo(studentId)));
        const [topic] = await tx
          .insert(courseTopics)
          .values({
            course_id: courseId,
            student_id: studentId,
            name: item.new_topic_name!,
            parent_topic_id: item.new_topic_parent_id,
            order_index: Number(orderRow?.maxOrder ?? -1) + 1,
            is_locked: false,
          })
          .returning({ id: courseTopics.id });
        topicId = topic!.id;
      }

      await openOnMap(tx, studentId, topicId);

      // Same row the manual create route writes.
      await tx.insert(lessonSessions).values({
        id: lessonId,
        student_id: studentId,
        teacher_id: teacherId,
        title: topicTitle.slice(0, 200),
        description: null,
        ai_generated: false,
        status: "active",
        course_id: courseId,
        topic_id: topicId,
        material_url: materialUrl,
        material_name: item.file_name,
        ai_generation_context: item.ai_draft ? { mode: "inbox", draft: item.ai_draft } : null,
      });
      const todos = item.todos.length ? item.todos : [DEFAULT_TODO];
      await tx.insert(todoItems).values(
        todos.map((t, i) => ({
          lesson_id: lessonId,
          student_id: studentId,
          title: t.title.slice(0, 200),
          description: t.description ? t.description.slice(0, 1000) : null,
          order_index: i,
        }))
      );
      const done = await tx
        .update(lessonInbox)
        .set({ status: "approved", lesson_id: lessonId, topic_id: topicId, updated_at: new Date() })
        .where(and(eq(lessonInbox.id, itemId), eq(lessonInbox.status, "pending")))
        .returning({ id: lessonInbox.id });
      if (!done.length) throw new InboxError("not_pending"); // approved twice at once
    });
  } catch (err) {
    await storage.remove([lessonPath]).catch(() => undefined);
    throw err;
  }

  await storage.remove([item.file_path]).catch(() => undefined);
  return { lessonId };
}

/**
 * The teacher picks (or changes) the student of a waiting file. The file-name
 * rule runs again on that student's map, so the topic is found as usual.
 */
export async function assignStudent(teacherId: string, itemId: string, studentId: string): Promise<boolean> {
  if (!(await ownsStudent(teacherId, studentId))) return false;
  const [item] = await db
    .select({ file_name: lessonInbox.file_name })
    .from(lessonInbox)
    .where(and(eq(lessonInbox.id, itemId), eq(lessonInbox.teacher_id, teacherId), eq(lessonInbox.status, "pending")))
    .limit(1);
  if (!item) return false;
  const match = matchTopic(item.file_name, await loadCandidates(teacherId, studentId));
  await db
    .update(lessonInbox)
    .set({
      student_id: studentId,
      course_id: match.kind === "matched" || match.kind === "new_part" ? match.courseId : null,
      topic_id: match.kind === "matched" ? match.topicId : null,
      new_topic_name: match.kind === "new_part" ? match.name.slice(0, 120) : null,
      new_topic_parent_id: match.kind === "new_part" ? match.parentId : null,
      match_status: match.kind,
      updated_at: new Date(),
    })
    .where(eq(lessonInbox.id, itemId));
  return true;
}

/**
 * Back-to-back lessons: the calendar can't tell which student a file is for.
 * The file-name rule runs on each student's map; if the name fits a topic (or a
 * new part) for exactly one of them, that's the student. Otherwise null, and
 * the file waits for the teacher. Never a guess.
 */
export async function pickStudentByFileName(
  teacherId: string,
  fileName: string,
  studentIds: string[]
): Promise<string | null> {
  const fits: string[] = [];
  for (const id of [...new Set(studentIds)]) {
    if (!(await ownsStudent(teacherId, id))) continue;
    const m = matchTopic(fileName, await loadCandidates(teacherId, id));
    if (m.kind === "matched" || m.kind === "new_part") fits.push(id);
  }
  return fits.length === 1 ? fits[0]! : null;
}

/** Throws the item away and removes its file. */
export async function discardInboxItem(teacherId: string, itemId: string): Promise<boolean> {
  const rows = await db
    .update(lessonInbox)
    .set({ status: "discarded", updated_at: new Date() })
    .where(and(eq(lessonInbox.id, itemId), eq(lessonInbox.teacher_id, teacherId), eq(lessonInbox.status, "pending")))
    .returning({ file_path: lessonInbox.file_path });
  const row = rows[0];
  if (!row) return false;
  await createAdminSupabase().storage.from(BUCKET).remove([row.file_path]).catch(() => undefined);
  return true;
}

/** Pending items with the names the teacher needs to decide. */
export async function listPending(teacherId: string) {
  const items = await db
    .select()
    .from(lessonInbox)
    .where(and(eq(lessonInbox.teacher_id, teacherId), eq(lessonInbox.status, "pending")))
    .orderBy(lessonInbox.created_at);
  const studentIds = [...new Set(items.map((i) => i.student_id).filter((x): x is string => !!x))];
  const names = studentIds.length
    ? await db
        .select({ id: students.id, name: profiles.full_name })
        .from(students)
        .innerJoin(profiles, eq(profiles.id, students.id))
        .where(inArray(students.id, studentIds))
    : [];
  const nameOf = new Map(names.map((n) => [n.id, n.name]));
  return Promise.all(
    items.map(async (i) => ({
      id: i.id,
      student_id: i.student_id,
      student_name: i.student_id ? (nameOf.get(i.student_id) ?? null) : null,
      file_name: i.file_name,
      course_id: i.course_id,
      topic_id: i.topic_id,
      topic_name: await topicNameOf(i),
      is_new_part: !!i.new_topic_name,
      match_status: i.match_status,
      read_status: i.read_status,
      todos: i.todos,
      created_at: i.created_at,
    }))
  );
}

// ─── The three upload actions (website and iPad share key use the same code) ──

export async function listTeacherStudents(teacherId: string) {
  return db
    .select({ id: students.id, name: profiles.full_name })
    .from(students)
    .innerJoin(profiles, eq(profiles.id, students.id))
    .where(eq(students.teacher_id, teacherId))
    .orderBy(profiles.full_name);
}

export type SignResult =
  | { ok: true; signedUrl: string; token: string; path: string }
  | { ok: false; status: 404 | 500; error: string };

export async function signInboxUpload(teacherId: string, studentId: string): Promise<SignResult> {
  if (!(await ownsStudent(teacherId, studentId))) return { ok: false, status: 404, error: "Student not found" };
  const path = inboxPathFor(teacherId, randomUUID());
  const { data, error } = await createAdminSupabase().storage.from(BUCKET).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("[inbox] signed URL error:", error?.message);
    return { ok: false, status: 500, error: "Failed to create upload URL" };
  }
  return { ok: true, signedUrl: data.signedUrl, token: data.token, path: data.path };
}

export type ConfirmResult =
  | { ok: true; id: string; match_status: MatchResult["kind"] }
  | { ok: false; status: 400 | 404 | 409; error: string };

/** Creates the pending item for an uploaded file; the caller runs processInboxItem after responding. */
export async function confirmInboxUpload(
  teacherId: string,
  studentId: string | null,
  path: string,
  fileName: string
): Promise<ConfirmResult> {
  if (studentId && !(await ownsStudent(teacherId, studentId))) return { ok: false, status: 404, error: "Student not found" };
  const itemId = isInboxPathOf(path, teacherId);
  if (!itemId) return { ok: false, status: 400, error: "Invalid storage path" };
  const [already] = await db.select({ id: lessonInbox.id }).from(lessonInbox).where(eq(lessonInbox.id, itemId)).limit(1);
  if (already) return { ok: false, status: 409, error: "Already received" };
  const { match } = await createInboxItem({ teacherId, studentId, itemId, fileName });
  return { ok: true, id: itemId, match_status: match.kind };
}

/** Bigger bodies never reach the function on Vercel (4.5 MB request limit). */
export const ONE_STEP_MAX_BYTES = 4_300_000;

/**
 * The one-request path for the iPad: the server stores the bytes itself, then
 * creates the pending item exactly like /confirm. Only real PDFs are accepted.
 */
export async function receiveSharedPdf(
  teacherId: string,
  studentId: string | null,
  fileName: string,
  bytes: Uint8Array
): Promise<ConfirmResult | { ok: false; status: 400 | 413 | 500; error: string }> {
  if (bytes.byteLength > ONE_STEP_MAX_BYTES) return { ok: false, status: 413, error: "too_large" };
  const head = new TextDecoder().decode(bytes.subarray(0, 5));
  if (head !== "%PDF-") return { ok: false, status: 400, error: "not_pdf" };
  if (studentId && !(await ownsStudent(teacherId, studentId))) return { ok: false, status: 404, error: "Student not found" };
  const path = inboxPathFor(teacherId, randomUUID());
  const { error } = await createAdminSupabase()
    .storage.from(BUCKET)
    .upload(path, bytes, { contentType: "application/pdf", upsert: false });
  if (error) {
    console.error("[inbox] storage upload failed:", error.message);
    return { ok: false, status: 500, error: "upload_failed" };
  }
  return confirmInboxUpload(teacherId, studentId, path, fileName);
}
