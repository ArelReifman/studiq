/**
 * /inbox: "שיעור מהאייפד". Teacher only.
 *
 * Upload happens in two steps (Vercel rejects request bodies over 4.5 MB):
 *   POST /inbox/sign    → a one-time upload link for inbox/<teacher>/<item>.pdf
 *   POST /inbox/confirm → creates the pending item; the page is read after
 *                         the response, then a Telegram message goes out.
 * Then the teacher reviews: GET /inbox, PATCH /inbox/:id, POST /inbox/:id/approve,
 * DELETE /inbox/:id. GET/PUT /inbox/settings switch page reading on and off.
 *
 * Nothing here is visible to students until an item is approved, and then it
 * is a normal lesson. The iPad share key (a later stage) will reach only
 * /students, /sign and /confirm.
 */
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { and, asc, eq } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import { db } from "../db/client.js";
import { lessonInbox, profiles, students } from "../db/schema.js";
import { authMiddleware, requireRole } from "../middleware/auth.js";
import { uuidParamSchema } from "../lib/validators.js";
import { createAdminSupabase } from "../lib/supabase.js";
import { findVisibleTopic } from "../lib/topic-visibility.js";
import {
  approveInboxItem,
  createInboxItem,
  discardInboxItem,
  getReadPages,
  inboxPathFor,
  InboxError,
  INBOX_MAX_BYTES,
  isInboxPathOf,
  listPending,
  loadCandidates,
  ownsStudent,
  processInboxItem,
  setReadPages,
} from "../services/inbox/inbox.js";

const todoSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).nullable().optional(),
});

const ERROR_STATUS: Record<InboxError["code"], 404 | 409 | 422> = {
  not_found: 404,
  not_pending: 409,
  no_topic: 422,
  topic_gone: 409,
  active_exists: 409,
  file_missing: 409,
};

export const inboxRoutes = new Hono()
  .use(authMiddleware)
  .use(requireRole("teacher"))

  // ── Settings: read the page or not ──
  .get("/settings", async (c) => {
    return c.json({ read_pages: await getReadPages(c.get("userId")) });
  })
  .put("/settings", zValidator("json", z.object({ read_pages: z.boolean() })), async (c) => {
    const { read_pages } = c.req.valid("json");
    await setReadPages(c.get("userId"), read_pages);
    return c.json({ read_pages });
  })

  // ── The student list the iPad shows ──
  .get("/students", async (c) => {
    const rows = await db
      .select({ id: students.id, name: profiles.full_name })
      .from(students)
      .innerJoin(profiles, eq(profiles.id, students.id))
      .where(eq(students.teacher_id, c.get("userId")))
      .orderBy(asc(profiles.full_name));
    return c.json(rows);
  })

  // ── Step 1: a one-time upload link ──
  .post(
    "/sign",
    zValidator(
      "json",
      z.object({
        student_id: z.string().uuid(),
        content_type: z.literal("application/pdf"),
        size: z.number().int().positive().max(INBOX_MAX_BYTES),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const { student_id } = c.req.valid("json");
      if (!(await ownsStudent(teacherId, student_id))) return c.json({ error: "Student not found" }, 404);

      const path = inboxPathFor(teacherId, randomUUID());
      const { data, error } = await createAdminSupabase().storage.from("uploads").createSignedUploadUrl(path);
      if (error || !data) {
        console.error("[inbox] signed URL error:", error?.message);
        return c.json({ error: "Failed to create upload URL" }, 500);
      }
      return c.json({ signedUrl: data.signedUrl, token: data.token, path: data.path });
    }
  )

  // ── Step 2: the file is up, create the pending item ──
  .post(
    "/confirm",
    zValidator(
      "json",
      z.object({
        student_id: z.string().uuid(),
        path: z.string().min(1).max(200),
        file_name: z.string().trim().min(1).max(255),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const { student_id, path, file_name } = c.req.valid("json");
      if (!(await ownsStudent(teacherId, student_id))) return c.json({ error: "Student not found" }, 404);
      const itemId = isInboxPathOf(path, teacherId);
      if (!itemId) return c.json({ error: "Invalid storage path" }, 400);

      const [already] = await db.select({ id: lessonInbox.id }).from(lessonInbox).where(eq(lessonInbox.id, itemId)).limit(1);
      if (already) return c.json({ error: "Already received" }, 409);

      const { match } = await createInboxItem({ teacherId, studentId: student_id, itemId, fileName: file_name });
      waitUntil(processInboxItem(itemId));
      return c.json({ id: itemId, match_status: match.kind }, 201);
    }
  )

  // ── Review ──
  .get("/", async (c) => c.json(await listPending(c.get("userId"))))

  .get("/:id/topics", zValidator("param", uuidParamSchema), async (c) => {
    const teacherId = c.get("userId");
    const [item] = await db
      .select({ student_id: lessonInbox.student_id })
      .from(lessonInbox)
      .where(and(eq(lessonInbox.id, c.req.valid("param").id), eq(lessonInbox.teacher_id, teacherId)))
      .limit(1);
    if (!item) return c.json({ error: "Not found" }, 404);
    return c.json(await loadCandidates(teacherId, item.student_id));
  })

  .patch(
    "/:id",
    zValidator("param", uuidParamSchema),
    zValidator(
      "json",
      z.object({
        topic_id: z.string().uuid().optional(),
        todos: z.array(todoSchema).min(1).max(12).optional(),
      })
    ),
    async (c) => {
      const teacherId = c.get("userId");
      const id = c.req.valid("param").id;
      const { topic_id, todos } = c.req.valid("json");
      const [item] = await db
        .select()
        .from(lessonInbox)
        .where(and(eq(lessonInbox.id, id), eq(lessonInbox.teacher_id, teacherId), eq(lessonInbox.status, "pending")))
        .limit(1);
      if (!item) return c.json({ error: "Not found" }, 404);

      const set: Partial<typeof lessonInbox.$inferInsert> = { updated_at: new Date() };
      if (topic_id) {
        // Only a leaf topic on this student's map.
        const candidates = await loadCandidates(teacherId, item.student_id);
        const picked = candidates.find((t) => t.id === topic_id);
        if (!picked || !(await findVisibleTopic(topic_id, picked.courseId, item.student_id)))
          return c.json({ error: "Topic not found" }, 404);
        Object.assign(set, {
          topic_id,
          course_id: picked.courseId,
          new_topic_name: null,
          new_topic_parent_id: null,
          match_status: "matched" as const,
        });
      }
      if (todos) set.todos = todos.map((t) => ({ title: t.title, description: t.description || null }));
      await db.update(lessonInbox).set(set).where(eq(lessonInbox.id, id));
      return c.json({ ok: true });
    }
  )

  .post("/:id/approve", zValidator("param", uuidParamSchema), async (c) => {
    try {
      const { lessonId } = await approveInboxItem(c.get("userId"), c.req.valid("param").id);
      return c.json({ lesson_id: lessonId }, 201);
    } catch (err) {
      if (err instanceof InboxError) return c.json({ error: err.code }, ERROR_STATUS[err.code]);
      throw err;
    }
  })

  .delete("/:id", zValidator("param", uuidParamSchema), async (c) => {
    const ok = await discardInboxItem(c.get("userId"), c.req.valid("param").id);
    return ok ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });
