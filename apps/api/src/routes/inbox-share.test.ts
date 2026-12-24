import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

const ctx = vi.hoisted(() => ({
  TEACHER_ID: "abababab-abab-abab-abab-abababababab",
  OTHER_TEACHER: "cdcdcdcd-cdcd-cdcd-cdcd-cdcdcdcdcdcd",
  files: new Map<string, Uint8Array<ArrayBuffer>>(),
  pending: [] as Promise<unknown>[],
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});
// The teacher's normal login must never be consulted by the share routes.
vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async () => { throw new Error("normal login used"); },
  requireRole: () => async () => { throw new Error("normal login used"); },
}));
vi.mock("../lib/supabase.js", () => ({
  createAdminSupabase: () => ({
    storage: {
      from: () => ({
        createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://x/${path}`, token: "tok", path }, error: null }),
        upload: async (path: string, bytes: Uint8Array<ArrayBuffer>) => { ctx.files.set(path, bytes); return { data: { path }, error: null }; },
        download: async () => ({ data: null, error: { message: "not needed" } }),
        remove: async () => ({ data: [], error: null }),
      }),
    },
  }),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: (p: Promise<unknown>) => { ctx.pending.push(p); } }));
vi.mock("../lib/notify.js", () => ({ escapeTelegramHtml: (s: string) => s, notifyTelegram: async () => undefined }));
vi.mock("../services/ai/claude.js", () => ({ callClaude: vi.fn(), callClaudeTool: vi.fn() }));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { inboxShareRoutes } from "./inbox-share.js";
import { profiles, teachers, students, lessonInbox, lessonSessions, lessonBookings, courses, courseTopics, studentCourses } from "../db/schema.js";
import { israelNow } from "../services/inbox/calendar-student.js";

const KEY = "k".repeat(20) + randomUUID().replace(/-/g, "");
const req = (path: string, opts: { method?: string; body?: unknown; key?: string | null } = {}) =>
  inboxShareRoutes.request(path, {
    method: opts.method ?? "GET",
    headers: {
      "Content-Type": "application/json",
      ...(opts.key === null ? {} : { Authorization: `Bearer ${opts.key ?? KEY}` }),
    },
    ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
  });

async function seedTeacher(id: string) {
  await testDb.insert(profiles).values({ id, role: "teacher", full_name: "T", email: `${id}@t.dev` });
  await testDb.insert(teachers).values({ id });
}
async function seedStudent(teacherId: string, name: string) {
  const id = randomUUID();
  await testDb.insert(profiles).values({ id, role: "student", full_name: name, email: `${id}@s.dev` });
  await testDb.insert(students).values({ id, teacher_id: teacherId });
  return id;
}

describe("iPad share key", () => {
  let mine: string, theirs: string;
  beforeAll(async () => {
    await initTestDb();
    await seedTeacher(ctx.TEACHER_ID);
    await seedTeacher(ctx.OTHER_TEACHER);
    mine = await seedStudent(ctx.TEACHER_ID, "נועה");
    theirs = await seedStudent(ctx.OTHER_TEACHER, "זר");
  });
  beforeEach(() => {
    process.env["INBOX_SHARE_KEY"] = KEY;
    process.env["INBOX_SHARE_TEACHER_ID"] = ctx.TEACHER_ID;
  });
  afterEach(() => {
    delete process.env["INBOX_SHARE_KEY"];
    delete process.env["INBOX_SHARE_TEACHER_ID"];
  });

  it("is closed when the key or teacher is not set, or the key is too short", async () => {
    delete process.env["INBOX_SHARE_KEY"];
    expect((await req("/students")).status).toBe(503);
    process.env["INBOX_SHARE_KEY"] = "short";
    expect((await req("/students", { key: "short" })).status).toBe(503);
    process.env["INBOX_SHARE_KEY"] = KEY;
    delete process.env["INBOX_SHARE_TEACHER_ID"];
    expect((await req("/students")).status).toBe(503);
    process.env["INBOX_SHARE_TEACHER_ID"] = randomUUID(); // not a teacher
    expect((await req("/students")).status).toBe(503);
  });

  it("refuses no key, a wrong key, and a key without 'Bearer'", async () => {
    expect((await req("/students", { key: null })).status).toBe(401);
    expect((await req("/students", { key: KEY + "x" })).status).toBe(401);
    const raw = await inboxShareRoutes.request("/students", { headers: { Authorization: KEY } });
    expect(raw.status).toBe(401);
  });

  it("lists only this teacher's students", async () => {
    const r = await req("/students");
    expect(r.status).toBe(200);
    const list = (await r.json()) as Array<{ id: string }>;
    expect(list.map((s) => s.id)).toContain(mine);
    expect(list.map((s) => s.id)).not.toContain(theirs);
  });

  it("gives the student menu as name to id, for this teacher only", async () => {
    const r = await req("/students-menu");
    expect(r.status).toBe(200);
    const menu = (await r.json()) as Record<string, string>;
    expect(menu["נועה"]).toBe(mine);
    expect(Object.values(menu)).not.toContain(theirs);
  });

  it("accepts the student's menu name instead of the id, for own students only", async () => {
    const s = await req("/sign", { method: "POST", body: { student_name: "נועה", content_type: "application/pdf" } });
    expect(s.status).toBe(200);
    const { path } = (await s.json()) as { path: string };
    const c = await req("/confirm", { method: "POST", body: { student_name: "נועה", path, file_name: "x.pdf" } });
    expect(c.status).toBe(201);
    await Promise.all(ctx.pending.splice(0));
    const { id } = (await c.json()) as { id: string };
    const [item] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.id, id));
    expect(item!.student_id).toBe(mine);
    for (const student_name of ["זר", "נוע", "unknown"]) {
      const r = await req("/sign", { method: "POST", body: { student_name, content_type: "application/pdf" } });
      expect(r.status).toBe(404);
    }
    const none = await req("/sign", { method: "POST", body: { content_type: "application/pdf" } });
    expect(none.status).toBe(400);
  });

  it("signs without a size (the Shortcut can't send one)", async () => {
    const s = await req("/sign", { method: "POST", body: { student_id: mine, content_type: "application/pdf" } });
    expect(s.status).toBe(200);
  });

  it("uploads end to end into a pending item, never a lesson", async () => {
    const s = await req("/sign", { method: "POST", body: { student_id: mine, content_type: "application/pdf", size: 1000 } });
    expect(s.status).toBe(200);
    const { path } = (await s.json()) as { path: string };
    expect(path.startsWith(`inbox/${ctx.TEACHER_ID}/`)).toBe(true);
    const c = await req("/confirm", { method: "POST", body: { student_id: mine, path, file_name: "גבולות.pdf" } });
    expect(c.status).toBe(201);
    await Promise.all(ctx.pending.splice(0));
    const { id } = (await c.json()) as { id: string };
    const [item] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.id, id));
    expect(item).toMatchObject({ teacher_id: ctx.TEACHER_ID, student_id: mine, status: "pending" });
    expect(await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, mine))).toHaveLength(0);
  });

  it("cannot reach another teacher's student", async () => {
    const s = await req("/sign", { method: "POST", body: { student_id: theirs, content_type: "application/pdf", size: 10 } });
    expect(s.status).toBe(404);
    const c = await req("/confirm", { method: "POST", body: { student_id: theirs, path: `inbox/${ctx.TEACHER_ID}/${randomUUID()}.pdf`, file_name: "x.pdf" } });
    expect(c.status).toBe(404);
  });

  const form = (student: string, bytes: Uint8Array<ArrayBuffer>, name = "טורי חזקות.pdf") => {
    const f = new FormData();
    f.set("student", student);
    f.set("file", new File([bytes], name, { type: "application/pdf" }));
    return f;
  };
  const pdf = (n = 100) => { const b = new Uint8Array(n); b.set(new TextEncoder().encode("%PDF-1.4")); return b; };
  const upload = (body: FormData, key: string | null = KEY) =>
    inboxShareRoutes.request("/upload", { method: "POST", body, headers: key ? { Authorization: `Bearer ${key}` } : {} });

  it("one request: stores the PDF and creates a pending item, answering in Hebrew", async () => {
    const r = await upload(form("נועה", pdf()));
    expect(r.status).toBe(201);
    expect(await r.text()).toContain("נשלח לסטודיק");
    await Promise.all(ctx.pending.splice(0));
    const items = await testDb.select().from(lessonInbox).where(eq(lessonInbox.student_id, mine));
    const item = items.find((i) => i.file_name === "טורי חזקות.pdf")!;
    expect(item).toMatchObject({ teacher_id: ctx.TEACHER_ID, status: "pending" });
    expect(ctx.files.has(item.file_path)).toBe(true);
    expect(await testDb.select().from(lessonSessions).where(eq(lessonSessions.student_id, mine))).toHaveLength(0);
  });

  it("one request: needs the key, a known student of this teacher, and a real PDF under the size limit", async () => {
    expect((await upload(form("נועה", pdf()), null)).status).toBe(401);
    expect((await upload(form("נועה", pdf()), KEY + "x")).status).toBe(401);
    expect((await upload(form("זר", pdf()))).status).toBe(404);
    expect((await upload(form(theirs, pdf()))).status).toBe(404);
    const notPdf = new Uint8Array(new TextEncoder().encode("hello world"));
    expect((await upload(form("נועה", notPdf))).status).toBe(400);
    expect((await upload(form("נועה", pdf(4_400_000)))).status).toBe(413);
    const noFile = new FormData(); noFile.set("student", "נועה");
    expect((await upload(noFile)).status).toBe(400);
  });

  const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
  const lessonNow = async (studentId: string, status: "approved" | "cancelled" = "approved") => {
    const { date, minutes } = israelNow(new Date());
    // A lesson that started 20 minutes ago and ends in 40 (clamped to today).
    const start = Math.max(0, minutes - 20), end = Math.min(23 * 60 + 59, minutes + 40);
    await testDb.insert(lessonBookings).values({ student_id: studentId, teacher_id: ctx.TEACHER_ID, date, start_time: hhmm(start), end_time: hhmm(end), status });
  };
  const noStudentForm = (bytes: Uint8Array<ArrayBuffer>, name = "גבולות.pdf") => {
    const f = new FormData();
    f.set("file", new File([bytes], name, { type: "application/pdf" }));
    return f;
  };

  it("without a student: no lesson in the calendar → waits for the teacher to pick, banner has no names", async () => {
    await testDb.delete(lessonBookings);
    const r = await upload(noStudentForm(pdf(), "בלי שיעור ביומן.pdf"));
    expect(r.status).toBe(201);
    const text = await r.text();
    expect(text).toBe("נשלח לסטודיק.");
    await Promise.all(ctx.pending.splice(0));
    const [item] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.file_name, "בלי שיעור ביומן.pdf"));
    expect(item).toMatchObject({ student_id: null, status: "pending", match_status: "no_match" });
  });

  it("without a student: the lesson running now in the calendar decides", async () => {
    await testDb.delete(lessonBookings);
    await lessonNow(mine);
    const r = await upload(noStudentForm(pdf(), "לפי היומן.pdf"));
    expect(r.status).toBe(201);
    await Promise.all(ctx.pending.splice(0));
    const [item] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.file_name, "לפי היומן.pdf"));
    expect(item!.student_id).toBe(mine);
  });

  it("without a student: a cancelled booking or another teacher's lesson is ignored", async () => {
    await testDb.delete(lessonBookings);
    await lessonNow(mine, "cancelled");
    const { date, minutes } = israelNow(new Date());
    await testDb.insert(lessonBookings).values({ student_id: theirs, teacher_id: ctx.OTHER_TEACHER, date, start_time: hhmm(Math.max(0, minutes - 10)), end_time: hhmm(Math.min(1439, minutes + 30)), status: "approved" });
    const r = await upload(noStudentForm(pdf(), "לא של אף אחד.pdf"));
    expect(r.status).toBe(201);
    await Promise.all(ctx.pending.splice(0));
    const [item] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.file_name, "לא של אף אחד.pdf"));
    expect(item!.student_id).toBeNull();
  });

  it("back-to-back lessons through the iPad route: the file name decides when it fits only one student", async () => {
    await testDb.delete(lessonBookings);
    const yuval = await seedStudent(ctx.TEACHER_ID, "יובל");
    const courseId = randomUUID();
    await testDb.insert(courses).values({ id: courseId, teacher_id: ctx.TEACHER_ID, name: "חדו״א" });
    await testDb.insert(studentCourses).values({ student_id: mine, course_id: courseId, is_active: true });
    await testDb.insert(courseTopics).values({ course_id: courseId, student_id: mine, name: "חקירה חלק שלישי", is_locked: false });
    // Noa's lesson ended 5 minutes ago, Yuval's started 5 minutes ago.
    const { date, minutes } = israelNow(new Date());
    if (minutes < 70 || minutes > 23 * 60) return; // too close to midnight for this scenario
    await testDb.insert(lessonBookings).values([
      { student_id: mine, teacher_id: ctx.TEACHER_ID, date, start_time: hhmm(minutes - 65), end_time: hhmm(minutes - 5), status: "approved" },
      { student_id: yuval, teacher_id: ctx.TEACHER_ID, date, start_time: hhmm(minutes - 5), end_time: hhmm(minutes + 55), status: "approved" },
    ]);
    const fits = await upload(noStudentForm(pdf(), "חקירה חלק שלישי.pdf"));
    expect(fits.status).toBe(201);
    const nofit = await upload(noStudentForm(pdf(), "פתק בהפסקה.pdf"));
    expect(nofit.status).toBe(201);
    await Promise.all(ctx.pending.splice(0));
    const [a] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.file_name, "חקירה חלק שלישי.pdf"));
    const [b] = await testDb.select().from(lessonInbox).where(eq(lessonInbox.file_name, "פתק בהפסקה.pdf"));
    expect(a!.student_id).toBe(mine);
    expect(b!.student_id).toBeNull();
  });

  it("has no way to approve, list, edit or discard pending lessons", async () => {
    const id = randomUUID();
    for (const [method, path] of [
      ["GET", "/"], ["POST", `/${id}/approve`], ["PATCH", `/${id}`], ["DELETE", `/${id}`], ["GET", "/settings"], ["PUT", "/settings"],
    ] as const) {
      const r = await req(path, { method, body: method === "GET" ? undefined : {} });
      expect(r.status).toBe(404);
    }
  });
});
