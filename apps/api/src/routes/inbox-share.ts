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
  confirmInboxUpload,
  listTeacherStudents,
  processInboxItem,
  signInboxUpload,
} from "../services/inbox/inbox.js";
import { confirmBody, signBody } from "./inbox.js";

const shareSignBody = signBody.extend({ size: signBody.shape.size.optional() });

const MIN_KEY_LENGTH = 32;

type Env = { Variables: { shareTeacherId: string } };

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

  // The same list as { "name": "id" }: the iOS Shortcut shows a dictionary's
  // keys as a menu with no extra steps. Duplicate names get a short suffix.
  .get("/students-menu", async (c) => {
    const menu: Record<string, string> = {};
    for (const s of await listTeacherStudents(c.get("shareTeacherId"))) {
      const key = menu[s.name] ? `${s.name} (${s.id.slice(0, 4)})` : s.name;
      menu[key] = s.id;
    }
    return c.json(menu);
  })

  // The Shortcut can't send a plain byte size, so size is optional here; the
  // bucket still enforces its own limit on the upload itself.
  .post("/sign", zValidator("json", shareSignBody), async (c) => {
    const r = await signInboxUpload(c.get("shareTeacherId"), c.req.valid("json").student_id);
    return r.ok ? c.json({ signedUrl: r.signedUrl, token: r.token, path: r.path }) : c.json({ error: r.error }, r.status);
  })

  .post("/confirm", zValidator("json", confirmBody), async (c) => {
    const { student_id, path, file_name } = c.req.valid("json");
    const r = await confirmInboxUpload(c.get("shareTeacherId"), student_id, path, file_name);
    if (!r.ok) return c.json({ error: r.error }, r.status);
    waitUntil(processInboxItem(r.id));
    return c.json({ id: r.id, match_status: r.match_status }, 201);
  });
