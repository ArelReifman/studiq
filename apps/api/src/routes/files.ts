import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { db } from "../db/client.js";
import { homeworkItems, learningResources, lessonSessions, students } from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { uuidParamSchema } from "../lib/validators.js";
import { signUploadsPath, storagePathFromUrl } from "../lib/file-links.js";

/** Long enough to start the download, short enough that a copied link is useless soon after. */
const LINK_SECONDS = 120;

/**
 * Who may open which file. The browser asks here, with its normal login, and
 * gets a signed link that expires in two minutes; nobody opens a file by
 * guessing or sharing an address.
 *
 *  - lesson material / solution: the lesson's student and the lesson's teacher
 *  - homework file: the student who owns it, and the teacher of its lesson
 *  - learning resource: its teacher; a student only when it is marked
 *    student_visible, belongs to their teacher and is shared or theirs
 *    (the same rule as GET /learning-resources/student)
 */
async function respond(c: Context, path: string | null, name: string | null) {
  if (!path) return c.json({ error: "File not found" }, 404);
  const url = await signUploadsPath(path, LINK_SECONDS, name ?? true);
  if (!url) return c.json({ error: "Could not prepare the file" }, 502);
  c.header("Cache-Control", "no-store");
  return c.json({ url });
}

async function lessonFor(c: Context, lessonId: string) {
  const userId = c.get("userId");
  const role = c.get("userRole");
  const [lesson] = await db
    .select({
      student_id: lessonSessions.student_id,
      teacher_id: lessonSessions.teacher_id,
      material_url: lessonSessions.material_url,
      material_name: lessonSessions.material_name,
      student_solution_url: lessonSessions.student_solution_url,
      student_solution_name: lessonSessions.student_solution_name,
    })
    .from(lessonSessions)
    .where(eq(lessonSessions.id, lessonId))
    .limit(1);
  if (!lesson) return { error: c.json({ error: "Lesson not found" }, 404) };
  const allowed = role === "student" ? lesson.student_id === userId : lesson.teacher_id === userId;
  if (!allowed) return { error: c.json({ error: "Forbidden" }, 403) };
  return { lesson };
}

export const fileRoutes = new Hono()
  .use(authMiddleware)

  // GET /files/lesson/:id/material
  .get("/lesson/:id/material", zValidator("param", uuidParamSchema), async (c) => {
    const found = await lessonFor(c, c.req.valid("param").id);
    if (found.error) return found.error;
    const { lesson } = found;
    return respond(c, lesson.material_url ? storagePathFromUrl(lesson.material_url) : null, lesson.material_name);
  })

  // GET /files/lesson/:id/solution
  .get("/lesson/:id/solution", zValidator("param", uuidParamSchema), async (c) => {
    const found = await lessonFor(c, c.req.valid("param").id);
    if (found.error) return found.error;
    const { lesson } = found;
    return respond(
      c,
      lesson.student_solution_url ? storagePathFromUrl(lesson.student_solution_url) : null,
      lesson.student_solution_name
    );
  })

  // GET /files/homework/:id
  .get("/homework/:id", zValidator("param", uuidParamSchema), async (c) => {
    const userId = c.get("userId");
    const role = c.get("userRole");
    const [item] = await db
      .select({
        student_id: homeworkItems.student_id,
        teacher_id: lessonSessions.teacher_id,
        file_url: homeworkItems.file_url,
        file_name: homeworkItems.file_name,
      })
      .from(homeworkItems)
      .innerJoin(lessonSessions, eq(lessonSessions.id, homeworkItems.lesson_id))
      .where(eq(homeworkItems.id, c.req.valid("param").id))
      .limit(1);
    if (!item) return c.json({ error: "Homework item not found" }, 404);
    const allowed = role === "student" ? item.student_id === userId : item.teacher_id === userId;
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    return respond(c, item.file_url ? storagePathFromUrl(item.file_url) : null, item.file_name);
  })

  // GET /files/resource/:id
  .get("/resource/:id", zValidator("param", uuidParamSchema), async (c) => {
    const userId = c.get("userId");
    const role = c.get("userRole");
    const [resource] = await db
      .select({
        teacher_id: learningResources.teacher_id,
        student_id: learningResources.student_id,
        visibility: learningResources.visibility,
        storage_path: learningResources.storage_path,
        file_name: learningResources.file_name,
      })
      .from(learningResources)
      .where(eq(learningResources.id, c.req.valid("param").id))
      .limit(1);
    if (!resource) return c.json({ error: "Resource not found" }, 404);

    let allowed = false;
    if (role === "teacher") {
      allowed = resource.teacher_id === userId;
    } else {
      const [student] = await db
        .select({ teacher_id: students.teacher_id })
        .from(students)
        .where(eq(students.id, userId))
        .limit(1);
      allowed =
        !!student &&
        student.teacher_id === resource.teacher_id &&
        resource.visibility === "student_visible" &&
        (resource.student_id === null || resource.student_id === userId);
    }
    if (!allowed) return c.json({ error: "Forbidden" }, 403);
    return respond(c, resource.storage_path, resource.file_name);
  });
