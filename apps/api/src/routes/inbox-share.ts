/**
 * /inbox-share: the iPad share key ("שיעור מהאייפד", stage 3).
 *
 * The iOS Shortcut sends `Authorization: Bearer <INBOX_SHARE_KEY>`. The key can
 * do three things only, all for the one teacher in INBOX_SHARE_TEACHER_ID:
 * list the student names, get a one-time upload link, and confirm an upload
 * (which adds a pending item). It cannot approve, read lessons or change
 * anything else; the teacher's normal login is not involved at all.
 *
 * Same gate as routes/cron.ts: constant-time compare, and when the key is not
 * set the routes are closed (503). Rotating = changing the env var.
 */
import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { eq } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import { db } from "../db/client.js";
import { teachers } from "../db/schema.js";
import { safeEqual } from "../lib/safe-equal.js";
import {
  pickStudentByFileName,
  ONE_STEP_MAX_BYTES,
  receiveSharedPdf,
  confirmInboxUpload,
  listTeacherStudents,
  processInboxItem,
  signInboxUpload,
} from "../services/inbox/inbox.js";
import { z } from "zod";
import { confirmBody, signBody } from "./inbox.js";
import { studentFromCalendar } from "../services/inbox/calendar-student.js";

const MIN_KEY_LENGTH = 32;

type Env = { Variables: { shareTeacherId: string } };

/** { "shown name": id }, the menu the iOS Shortcut shows. Duplicate names get a short suffix. */
async function studentMenu(teacherId: string): Promise<Record<string, string>> {
  const menu: Record<string, string> = {};
  for (const s of await listTeacherStudents(teacherId)) {
    const key = menu[s.name] ? `${s.name} (${s.id.slice(0, 4)})` : s.name;
    menu[key] = s.id;
  }
  return menu;
}

/**
 * The Shortcut may send the name it showed instead of the id (a dictionary
 * lookup in Shortcuts is fragile). Only an exact menu name of this teacher's
 * students resolves; anything else is "not found".
 */
async function resolveStudent(teacherId: string, body: { student_id?: string | undefined; student_name?: string | undefined }): Promise<string | null> {
  if (body.student_id) return body.student_id;
  const name = body.student_name?.trim();
  if (!name) return null;
  return (await studentMenu(teacherId))[name] ?? null;
}

const byStudent = {
  student_id: z.string().uuid().optional(),
  student_name: z.string().trim().min(1).max(200).optional(),
};
const shareSignBody = z
  .object({ ...byStudent, content_type: z.literal("application/pdf"), size: signBody.shape.size.optional() })
  .refine((b) => b.student_id || b.student_name, { message: "student_id or student_name is required" });
const shareConfirmBody = z
  .object({ ...byStudent, path: confirmBody.shape.path, file_name: confirmBody.shape.file_name })
  .refine((b) => b.student_id || b.student_name, { message: "student_id or student_name is required" });

export const inboxShareRoutes = new Hono<Env>()
  .use("*", async (c, next) => {
    const expected = process.env["INBOX_SHARE_KEY"]?.trim();
    const teacherId = process.env["INBOX_SHARE_TEACHER_ID"]?.trim();
    if (!expected || expected.length < MIN_KEY_LENGTH || !teacherId) {
      return c.json({ error: "Sharing not configured" }, 503);
    }
    const auth = c.req.header("authorization") ?? "";
    if (!safeEqual(auth, `Bearer ${expected}`)) {
      return c.json({ error: "Unauthorized" }, 401);
    }
    const [teacher] = await db.select({ id: teachers.id }).from(teachers).where(eq(teachers.id, teacherId)).limit(1);
    if (!teacher) return c.json({ error: "Sharing not configured" }, 503);
    c.set("shareTeacherId", teacher.id);
    await next();
  })

  .get("/students", async (c) => c.json(await listTeacherStudents(c.get("shareTeacherId"))))

  // The menu as { "name": "id" }: Shortcuts shows a dictionary's keys as a list.
  .get("/students-menu", async (c) => c.json(await studentMenu(c.get("shareTeacherId"))))

  // The Shortcut can't send a plain byte size, so size is optional here; the
  // bucket still enforces its own limit on the upload itself.
  .post("/sign", zValidator("json", shareSignBody), async (c) => {
    const teacherId = c.get("shareTeacherId");
    const studentId = await resolveStudent(teacherId, c.req.valid("json"));
    if (!studentId) return c.json({ error: "Student not found" }, 404);
    const r = await signInboxUpload(teacherId, studentId);
    return r.ok ? c.json({ signedUrl: r.signedUrl, token: r.token, path: r.path }) : c.json({ error: r.error }, r.status);
  })

  .post("/confirm", zValidator("json", shareConfirmBody), async (c) => {
    const body = c.req.valid("json");
    const teacherId = c.get("shareTeacherId");
    const studentId = await resolveStudent(teacherId, body);
    if (!studentId) return c.json({ error: "Student not found" }, 404);
    const r = await confirmInboxUpload(teacherId, studentId, body.path, body.file_name);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    waitUntil(processInboxItem(r.id));
    return c.json({ id: r.id, match_status: r.match_status }, 201);
  })

  // ── One request from the iPad (the simple Shortcut) ──
  // Form fields: "student" (the menu name, or student_id) and "file" (the PDF).
  // Answers in plain Hebrew so the Shortcut can show it as a notification.
  .post("/upload", async (c) => {
    const teacherId = c.get("shareTeacherId");
    const len = Number(c.req.header("content-length") ?? 0);
    if (len > ONE_STEP_MAX_BYTES + 64_000) return c.text("הקובץ גדול מדי לשיתוף. אפשר להעלות אותו מהאתר.", 413);
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.text("לא התקבל קובץ.", 400);
    }
    const file = form.get("file");
    const student = String(form.get("student") ?? "").trim();
    if (!(file instanceof File)) return c.text("לא התקבל קובץ.", 400);
    // With a student (the older Shortcut) it works as before. Without one, the
    // calendar decides; if it can't tell, the file waits for the teacher to pick.
    let studentId: string | null = null;
    if (student) {
      studentId = await resolveStudent(
        teacherId,
        /^[0-9a-f-]{36}$/i.test(student) ? { student_id: student } : { student_name: student }
      );
      if (!studentId) return c.text("התלמיד לא נמצא.", 404);
    } else {
      const pick = await studentFromCalendar(teacherId);
      if (pick.kind === "found") studentId = pick.studentId;
      // Back-to-back lessons: the file name may fit only one of the two students.
      else if (pick.kind === "ambiguous") studentId = await pickStudentByFileName(teacherId, file.name || "", pick.studentIds);
    }

    const r = await receiveSharedPdf(teacherId, studentId, file.name || "שיעור.pdf", new Uint8Array(await file.arrayBuffer()));
    if (!r.ok) {
      const msg: Record<string, string> = {
        too_large: "הקובץ גדול מדי לשיתוף. אפשר להעלות אותו מהאתר.",
        not_pdf: "אפשר לשתף רק קובץ PDF.",
        upload_failed: "השמירה נכשלה. נסה שוב.",
      };
      return c.text(msg[r.error] ?? "לא הצלחתי לקבל את הקובץ.", r.status);
    }
    waitUntil(processInboxItem(r.id));
    // Short and without names: the iPad screen may be shared with the student.
    return c.text("נשלח לסטודיק.", 201);
  });
