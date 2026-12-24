import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const ctx = vi.hoisted(() => ({
  TEACHER_ID: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
  OTHER_TEACHER: "ffffffff-ffff-ffff-ffff-ffffffffffff",
  files: new Map<string, Uint8Array<ArrayBuffer>>(),
  pending: [] as Promise<unknown>[],
  claudeCalls: [] as Array<{ prompt: string; documents: unknown[] | undefined }>,
  claudeFails: false,
  telegram: [] as string[],
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.TEACHER_ID);
    c.set("userRole", "teacher");
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

// In-memory private bucket.
vi.mock("../lib/supabase.js", () => ({
  createAdminSupabase: () => ({
    storage: {
      from: () => ({
        createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://x/${path}`, token: "tok", path }, error: null }),
        download: async (path: string) => {
          const f = ctx.files.get(path);
          return f ? { data: new Blob([f]), error: null } : { data: null, error: { message: "not found" } };
        },
        copy: async (from: string, to: string) => {
          const f = ctx.files.get(from);
          if (!f) return { data: null, error: { message: "not found" } };
          ctx.files.set(to, f);
          return { data: { path: to }, error: null };
        },
        remove: async (paths: string[]) => {
          paths.forEach((p) => ctx.files.delete(p));
          return { data: [], error: null };
        },
        getPublicUrl: (path: string) => ({ data: { publicUrl: `https://s/storage/v1/object/public/uploads/${path}` } }),
        createSignedUrl: async (path: string) => ({ data: { signedUrl: `https://signed/${path}` }, error: null }),
      }),
    },
  }),
}));

vi.mock("@vercel/functions", () => ({
  waitUntil: (p: Promise<unknown>) => { ctx.pending.push(p); },
}));

vi.mock("../lib/notify.js", () => ({
  escapeTelegramHtml: (s: string) => s,
  notifyTelegram: async (m: string) => { ctx.telegram.push(m); },
}));

const DRAFT = {
  questions: [
    { label: "1", page: 1, status: "solved_in_lesson" },
    { label: "2", page: 2, status: "new" },
  ],
  todos: [
    { kind: "reproduce", title: "לשחזר את שאלה 1", note: "", note_basis: "none" },
    { kind: "solve_new", title: "לפתור את שאלה 2", note: "", note_basis: "none" },
  ],
};
vi.mock("../services/ai/claude.js", () => ({
  callClaude: vi.fn(),
  callClaudeTool: vi.fn(async (prompt: string, parse: (i: unknown) => unknown, options: { documents?: unknown[] }) => {
    ctx.claudeCalls.push({ prompt, documents: options.documents });
    if (ctx.claudeFails) throw new Error("boom");
    return parse(DRAFT);
  }),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { inboxRoutes } from "./inbox.js";
import { pickStudentByFileName } from "../services/inbox/inbox.js";
import { getLearningMap } from "../services/learning-map.js";
import {
  profiles, teachers, students, courses, courseTopics, studentCourses,
  lessonSessions, todoItems, lessonInbox, inboxSettings, studentTopicLocks,
} from "../db/schema.js";

const json = (method: string, body?: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const flush = async () => { await Promise.all(ctx.pending.splice(0)); };

async function seedTeacher(id: string) {
  await testDb.insert(profiles).values({ id, role: "teacher", full_name: "T", email: `${id}@t.dev` });
  await testDb.insert(teachers).values({ id });
}

/** A student in one course with: parent "חקירת פונקציה" > "חקירה חלק ראשון", "חקירה חלק שני"; and "טורי חזקות". */
async function seedWorld(teacherId = ctx.TEACHER_ID) {
  const studentId = randomUUID(), courseId = randomUUID();
  const parent = randomUUID(), part1 = randomUUID(), part2 = randomUUID(), power = randomUUID();
  await testDb.insert(profiles).values({ id: studentId, role: "student", full_name: "נועה בדיקה", email: `${studentId}@s.dev` });
  await testDb.insert(students).values({ id: studentId, teacher_id: teacherId });
  await testDb.insert(courses).values({ id: courseId, teacher_id: teacherId, name: "חדו״א" });
  await testDb.insert(studentCourses).values({ student_id: studentId, course_id: courseId, is_active: true });
  await testDb.insert(courseTopics).values([
    { id: parent, course_id: courseId, name: "חקירת פונקציה", order_index: 0, is_locked: false },
    { id: part1, course_id: courseId, name: "חקירה חלק ראשון", parent_topic_id: parent, order_index: 1, is_locked: false },
    { id: part2, course_id: courseId, name: "חקירה חלק שני", parent_topic_id: parent, order_index: 2, is_locked: false },
    { id: power, course_id: courseId, name: "טורי חזקות", order_index: 3, is_locked: false },
  ]);
  return { studentId, courseId, parent, part1, part2, power };
}

/** Simulates the iPad: sign, put the file in the bucket, confirm. */
async function share(studentId: string, fileName: string) {
  const sign = await inboxRoutes.request("/sign", json("POST", { student_id: studentId, content_type: "application/pdf", size: 1000 }));
  expect(sign.status).toBe(200);
  const { path } = (await sign.json()) as { path: string };
  ctx.files.set(path, new Uint8Array(new TextEncoder().encode("%PDF-1.4 test")));
  const res = await inboxRoutes.request("/confirm", json("POST", { student_id: studentId, path, file_name: fileName }));
  const body = (await res.json()) as { id: string; match_status: string };
  await flush();
  return { res, body, path };
}

const itemOf = async (id: string) => (await testDb.select().from(lessonInbox).where(eq(lessonInbox.id, id)))[0]!;

describe("inbox: share from the iPad, approve into a lesson", () => {
  beforeAll(async () => {
    await initTestDb();
    await seedTeacher(ctx.TEACHER_ID);
    await seedTeacher(ctx.OTHER_TEACHER);
  });
  beforeEach(async () => {
    ctx.claudeCalls.length = 0;
    ctx.telegram.length = 0;
    ctx.claudeFails = false;
    await testDb.delete(inboxSettings);
  });

  it("refuses a student of another teacher, and non-PDF files", async () => {
    const other = await seedWorld(ctx.OTHER_TEACHER);
    const r1 = await inboxRoutes.request("/sign", json("POST", { student_id: other.studentId, content_type: "application/pdf", size: 10 }));
    expect(r1.status).toBe(404);
    const w = await seedWorld();
    const r2 = await inboxRoutes.request("/sign", json("POST", { student_id: w.studentId, content_type: "image/png", size: 10 }));
    expect(r2.status).toBe(400);
  });

  it("refuses paths outside this teacher's inbox", async () => {
    const w = await seedWorld();
    const bad = [
      `lessons/${ctx.TEACHER_ID}/${randomUUID()}.pdf`,
      `inbox/${ctx.OTHER_TEACHER}/${randomUUID()}.pdf`,
      `inbox/${ctx.TEACHER_ID}/../${randomUUID()}.pdf`,
      `solutions/${w.studentId}/${randomUUID()}.pdf`,
    ];
    for (const path of bad) {
      const r = await inboxRoutes.request("/confirm", json("POST", { student_id: w.studentId, path, file_name: "x.pdf" }));
      expect(r.status).toBe(400);
    }
  });

  it("matches the topic by file name, reads the page, and tells the teacher", async () => {
    const w = await seedWorld();
    const { res, body } = await share(w.studentId, "טורי חזקות ללא פתרון (2).pdf");
    expect(res.status).toBe(201);
    expect(body.match_status).toBe("matched");
    const item = await itemOf(body.id);
    expect(item.topic_id).toBe(w.power);
    expect(item.read_status).toBe("done");
    expect(item.todos.map((t) => t.title)).toEqual(["לשחזר שאלה אחת", "לפתור שאלה אחת"]);
    // The AI got the PDF, and neither the student's name nor the file name.
    expect(ctx.claudeCalls).toHaveLength(1);
    expect(ctx.claudeCalls[0]!.documents).toHaveLength(1);
    expect(ctx.claudeCalls[0]!.prompt).not.toContain("נועה");
    expect(ctx.claudeCalls[0]!.prompt).not.toContain("ללא פתרון (2)");
    expect(ctx.telegram).toHaveLength(1);
  });

  it("with page reading switched off, makes no AI call and uses the default to-do", async () => {
    const w = await seedWorld();
    const put = await inboxRoutes.request("/settings", json("PUT", { read_pages: false }));
    expect(put.status).toBe(200);
    const { body } = await share(w.studentId, "טורי חזקות.pdf");
    expect(ctx.claudeCalls).toHaveLength(0);
    const item = await itemOf(body.id);
    expect(item.read_status).toBe("off");
    expect(item.todos).toEqual([{ title: "לשחזר ולפתור את השאלות בקובץ", description: null }]);
  });

  it("a failed read still leaves an item the teacher can approve", async () => {
    const w = await seedWorld();
    ctx.claudeFails = true;
    const { body } = await share(w.studentId, "טורי חזקות.pdf");
    const item = await itemOf(body.id);
    expect(item.read_status).toBe("failed");
    expect(item.todos).toHaveLength(1);
    expect(ctx.telegram).toHaveLength(1);
  });

  it("students see nothing before approval, and the learning map is unchanged", async () => {
    const w = await seedWorld();
    const before = await getLearningMap(w.courseId, w.studentId, { forTeacher: true });
    await share(w.studentId, "טורי חזקות.pdf");
    await share(w.studentId, "חקירה חלק שלישי.pdf");
    const after = await getLearningMap(w.courseId, w.studentId, { forTeacher: true });
    expect(before).not.toBeNull();
    expect(JSON.stringify(before)).toContain("טורי חזקות");
    expect(after).toEqual(before);
    const lessons = await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, w.studentId));
    expect(lessons).toHaveLength(0);
  });

  it("approving a matched item creates a normal lesson with the file and to-dos", async () => {
    const w = await seedWorld();
    const { body, path } = await share(w.studentId, "טורי חזקות.pdf");
    const r = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r.status).toBe(201);
    const { lesson_id } = (await r.json()) as { lesson_id: string };
    const [lesson] = await testDb.select().from(lessonSessions).where(eq(lessonSessions.id, lesson_id));
    expect(lesson).toMatchObject({
      student_id: w.studentId, course_id: w.courseId, topic_id: w.power,
      title: "טורי חזקות", ai_generated: false, status: "active", material_name: "טורי חזקות.pdf",
    });
    expect(lesson!.material_url).toContain(`/uploads/lessons/${ctx.TEACHER_ID}/${lesson_id}.pdf`);
    expect(ctx.files.has(`lessons/${ctx.TEACHER_ID}/${lesson_id}.pdf`)).toBe(true);
    expect(ctx.files.has(path)).toBe(false);
    const todos = await testDb.select().from(todoItems).where(eq(todoItems.lesson_id, lesson_id)).orderBy(todoItems.order_index);
    expect(todos.map((t) => t.title)).toEqual(["לשחזר שאלה אחת", "לפתור שאלה אחת"]);
    expect((await itemOf(body.id)).status).toBe("approved");
    // Approving twice does nothing more.
    const again = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(again.status).toBe(409);
  });

  it("a new part becomes a personal subtopic for this student only, next to the previous part", async () => {
    const w = await seedWorld();
    const { body } = await share(w.studentId, "חקירה חלק שלישי.pdf");
    expect(body.match_status).toBe("new_part");
    const r = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r.status).toBe(201);
    const { lesson_id } = (await r.json()) as { lesson_id: string };
    const [lesson] = await testDb.select().from(lessonSessions).where(eq(lessonSessions.id, lesson_id));
    const [topic] = await testDb.select().from(courseTopics).where(eq(courseTopics.id, lesson!.topic_id!));
    expect(topic).toMatchObject({ name: "חקירה חלק שלישי", student_id: w.studentId, parent_topic_id: w.parent, is_locked: false, course_id: w.courseId });
    expect(lesson!.title).toBe("חקירה חלק שלישי");
  });

  it("approving opens a locked topic, and its parent, on this student's map only", async () => {
    const w = await seedWorld();
    const other = await seedWorld();
    await testDb.update(courseTopics).set({ is_locked: true }).where(eq(courseTopics.id, w.part2));
    await testDb.update(courseTopics).set({ is_locked: true }).where(eq(courseTopics.id, w.parent));
    // Locked for this student by the teacher's own switch, too.
    await testDb.insert(studentTopicLocks).values({ student_id: w.studentId, topic_id: w.parent, is_locked: true });
    // Another student in the same course, sharing the syllabus topic id.
    await testDb.insert(studentCourses).values({ student_id: other.studentId, course_id: w.courseId, is_active: true });

    const { body } = await share(w.studentId, "חקירה חלק שני.pdf");
    expect((await inboxRoutes.request(`/${body.id}/approve`, json("POST"))).status).toBe(201);

    const locks = await testDb.select().from(studentTopicLocks).where(eq(studentTopicLocks.student_id, w.studentId));
    expect(Object.fromEntries(locks.map((l) => [l.topic_id, l.is_locked]))).toEqual({ [w.parent]: false, [w.part2]: false });
    const map = (await getLearningMap(w.courseId, w.studentId))!;
    const parentNode = map.topics.find((t) => t.id === w.parent)!;
    expect(parentNode.locked).toBe(false);
    expect(parentNode.children.find((c) => c.id === w.part2)!.locked).toBe(false);
    // The syllabus and the other student are untouched.
    const [syllabus] = await testDb.select().from(courseTopics).where(eq(courseTopics.id, w.part2));
    expect(syllabus!.is_locked).toBe(true);
    expect(await testDb.select().from(studentTopicLocks).where(eq(studentTopicLocks.student_id, other.studentId))).toEqual([]);
  });

  it("approving writes nothing to the map switches when the topic is already open", async () => {
    const w = await seedWorld();
    const { body } = await share(w.studentId, "טורי חזקות.pdf");
    expect((await inboxRoutes.request(`/${body.id}/approve`, json("POST"))).status).toBe(201);
    expect(await testDb.select().from(studentTopicLocks).where(eq(studentTopicLocks.student_id, w.studentId))).toEqual([]);
  });

  it("never overwrites an active lesson on the same topic", async () => {
    const w = await seedWorld();
    const [existing] = await testDb.insert(lessonSessions).values({
      student_id: w.studentId, teacher_id: ctx.TEACHER_ID, title: "קיים", ai_generated: false,
      status: "active", course_id: w.courseId, topic_id: w.power, material_url: "keep", material_name: "keep.pdf",
    }).returning();
    const { body } = await share(w.studentId, "טורי חזקות.pdf");
    const r = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: "active_exists" });
    const [still] = await testDb.select().from(lessonSessions).where(eq(lessonSessions.id, existing!.id));
    expect(still!.material_url).toBe("keep");
    const all = await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, w.studentId));
    expect(all).toHaveLength(1);
    expect((await itemOf(body.id)).status).toBe("pending");
  });

  it("an unmatched name waits; the teacher picks a topic and approves", async () => {
    const w = await seedWorld();
    const { body } = await share(w.studentId, "פתק 15 בדצמ׳ 2026.pdf");
    expect(body.match_status).toBe("no_match");
    const r1 = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r1.status).toBe(422);
    const p = await inboxRoutes.request(`/${body.id}`, json("PATCH", { topic_id: w.part2, todos: [{ title: "לשחזר הכול" }] }));
    expect(p.status).toBe(200);
    const r2 = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r2.status).toBe(201);
    const { lesson_id } = (await r2.json()) as { lesson_id: string };
    const todos = await testDb.select().from(todoItems).where(eq(todoItems.lesson_id, lesson_id));
    expect(todos.map((t) => t.title)).toEqual(["לשחזר הכול"]);
  });

  it("cannot pick a parent topic or another student's personal topic", async () => {
    const w = await seedWorld();
    const other = await seedWorld();
    const [personal] = await testDb.insert(courseTopics).values({ course_id: other.courseId, student_id: other.studentId, name: "אישי" }).returning();
    const { body } = await share(w.studentId, "משהו.pdf");
    for (const topic_id of [w.parent, personal!.id]) {
      const r = await inboxRoutes.request(`/${body.id}`, json("PATCH", { topic_id }));
      expect(r.status).toBe(404);
    }
  });

  it("discarding removes the file and the item can't be approved", async () => {
    const w = await seedWorld();
    const { body, path } = await share(w.studentId, "טורי חזקות.pdf");
    const d = await inboxRoutes.request(`/${body.id}`, json("DELETE"));
    expect(d.status).toBe(200);
    expect(ctx.files.has(path)).toBe(false);
    const r = await inboxRoutes.request(`/${body.id}/approve`, json("POST"));
    expect(r.status).toBe(409);
  });

  it("gives a short link to a pending file, only to its teacher", async () => {
    const w = await seedWorld();
    const { body, path } = await share(w.studentId, "טורי חזקות.pdf");
    const r = await inboxRoutes.request(`/${body.id}/file`, { method: "GET" });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { url: string }).url).toContain(path);
    const [other] = await testDb.insert(lessonInbox).values({
      teacher_id: ctx.OTHER_TEACHER, student_id: (await seedWorld(ctx.OTHER_TEACHER)).studentId,
      file_path: "inbox/x/z.pdf", file_name: "z.pdf", match_status: "no_match",
    }).returning();
    expect((await inboxRoutes.request(`/${other!.id}/file`, { method: "GET" })).status).toBe(404);
  });

  it("a file without a student can't be approved until the teacher picks one; then the topic is found", async () => {
    const w = await seedWorld();
    const id = randomUUID();
    const path = `inbox/${ctx.TEACHER_ID}/${id}.pdf`;
    ctx.files.set(path, new Uint8Array(new TextEncoder().encode("%PDF-1.4")));
    await testDb.insert(lessonInbox).values({ id, teacher_id: ctx.TEACHER_ID, student_id: null, file_path: path, file_name: "טורי חזקות.pdf", match_status: "no_match", read_status: "done", todos: [{ title: "לשחזר", description: null }] });

    const r1 = await inboxRoutes.request(`/${id}/approve`, json("POST"));
    expect(r1.status).toBe(422);
    expect(await r1.json()).toEqual({ error: "no_student" });
    expect(await (await inboxRoutes.request(`/${id}/topics`, { method: "GET" })).json()).toEqual([]);

    // Another teacher's student can't be picked.
    const other = await seedWorld(ctx.OTHER_TEACHER);
    expect((await inboxRoutes.request(`/${id}`, json("PATCH", { student_id: other.studentId }))).status).toBe(404);

    const p = await inboxRoutes.request(`/${id}`, json("PATCH", { student_id: w.studentId }));
    expect(p.status).toBe(200);
    expect(await itemOf(id)).toMatchObject({ student_id: w.studentId, topic_id: w.power, match_status: "matched" });

    const r2 = await inboxRoutes.request(`/${id}/approve`, json("POST"));
    expect(r2.status).toBe(201);
  });

  it("back-to-back lessons: the file name settles the student only when it fits exactly one of them", async () => {
    const roy = await seedWorld();   // has "חקירה חלק ראשון/שני" and "טורי חזקות"
    const noa = await seedWorld();   // same course structure, separate course
    // Give Noa a topic Roy doesn't have.
    await testDb.insert(courseTopics).values({ course_id: noa.courseId, name: "לופיטל", order_index: 9, is_locked: false });
    await testDb.delete(courseTopics).where(eq(courseTopics.id, noa.power));

    const both = [roy.studentId, noa.studentId];
    expect(await pickStudentByFileName(ctx.TEACHER_ID, "טורי חזקות.pdf", both)).toBe(roy.studentId);
    expect(await pickStudentByFileName(ctx.TEACHER_ID, "לופיטל.pdf", both)).toBe(noa.studentId);
    // Fits both (both have "חקירה חלק שני"): no guess.
    expect(await pickStudentByFileName(ctx.TEACHER_ID, "חקירה חלק שני.pdf", both)).toBeNull();
    // Fits neither: no guess.
    expect(await pickStudentByFileName(ctx.TEACHER_ID, "פתק 22 בדצמ׳.pdf", both)).toBeNull();
    // Another teacher's student is never picked.
    const other = await seedWorld(ctx.OTHER_TEACHER);
    expect(await pickStudentByFileName(ctx.TEACHER_ID, "טורי חזקות.pdf", [other.studentId, noa.studentId])).toBeNull();
  });

  it("lists only this teacher's pending items", async () => {
    const w = await seedWorld();
    await share(w.studentId, "טורי חזקות.pdf");
    await testDb.insert(lessonInbox).values({
      teacher_id: ctx.OTHER_TEACHER, student_id: (await seedWorld(ctx.OTHER_TEACHER)).studentId,
      file_path: "inbox/x/y.pdf", file_name: "secret.pdf", match_status: "no_match",
    });
    const r = await inboxRoutes.request("/", { method: "GET" });
    const list = (await r.json()) as Array<{ file_name: string; status?: string }>;
    expect(list.some((i) => i.file_name === "secret.pdf")).toBe(false);
    const mine = await testDb.select().from(lessonInbox).where(and(eq(lessonInbox.teacher_id, ctx.TEACHER_ID), eq(lessonInbox.status, "pending")));
    expect(list).toHaveLength(mine.length);
  });
});
