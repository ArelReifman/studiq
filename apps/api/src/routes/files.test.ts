/**
 * Opening a file: who may, and what they get.
 *
 * GET /files/... checks the user may see the file, then returns a signed link
 * that expires in two minutes. Supabase Storage is faked: the fake records
 * which path was signed, for how long, and under which download name.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const ctx = vi.hoisted(() => ({
  USER_ID: "" as string,
  ROLE: "student" as "student" | "teacher",
  signed: [] as Array<{ path: string; expiresIn: number; options: unknown }>,
  failSigning: false,
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.USER_ID);
    c.set("userRole", ctx.ROLE);
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

vi.mock("../lib/supabase.js", () => ({
  createAdminSupabase: () => ({
    storage: {
      from: () => ({
        createSignedUrl: async (path: string, expiresIn: number, options?: unknown) => {
          if (ctx.failSigning) return { data: null, error: { message: "boom" } };
          ctx.signed.push({ path, expiresIn, options });
          return { data: { signedUrl: `https://signed.test/${path}?token=T` }, error: null };
        },
      }),
    },
  }),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { fileRoutes } from "./files.js";
import { signedFromStoredUrl, storagePathFromUrl } from "../lib/file-links.js";
import { profiles, teachers, students, courses, lessonSessions, homeworkItems, learningResources } from "../db/schema.js";

const PUB = "https://x.supabase.co/storage/v1/object/public/uploads/";
const T1 = randomUUID();
const T2 = randomUUID();
const S1 = randomUUID(); // T1's student, owns the lessons below
const S2 = randomUUID(); // T1's other student
const S3 = randomUUID(); // T2's student

let lessonId = "";
let emptyLessonId = "";
let hwId = "";
let courseId = "";
const res = { shared: "", mine: "", others: "", hidden: "" };

async function user(id: string, role: "teacher" | "student", teacherId?: string) {
  await testDb.insert(profiles).values({ id, role, full_name: role, email: `${id}@test.dev` });
  if (role === "teacher") await testDb.insert(teachers).values({ id });
  else await testDb.insert(students).values({ id, teacher_id: teacherId! });
}

async function resource(over: Partial<typeof learningResources.$inferInsert>) {
  const id = randomUUID();
  await testDb.insert(learningResources).values({
    id,
    teacher_id: T1,
    course_id: courseId,
    title: "R",
    file_name: "notes.pdf",
    file_url: `${PUB}resources/${T1}/${courseId}/${id}.pdf`,
    storage_path: `resources/${T1}/${courseId}/${id}.pdf`,
    file_type: "application/pdf",
    visibility: "student_visible",
    ...over,
  });
  return id;
}

beforeAll(async () => {
  await initTestDb();
  await user(T1, "teacher");
  await user(T2, "teacher");
  await user(S1, "student", T1);
  await user(S2, "student", T1);
  await user(S3, "student", T2);

  courseId = randomUUID();
  await testDb.insert(courses).values({ id: courseId, teacher_id: T1, name: "Calc" });

  lessonId = randomUUID();
  await testDb.insert(lessonSessions).values({
    id: lessonId,
    student_id: S1,
    teacher_id: T1,
    title: "L",
    material_url: `${PUB}lessons/${T1}/${lessonId}.pdf`,
    material_name: "Chapter 1.pdf",
    student_solution_url: `${PUB}solutions/${S1}/${lessonId}.pdf`,
    student_solution_name: "my solution.pdf",
  });
  emptyLessonId = randomUUID();
  await testDb.insert(lessonSessions).values({ id: emptyLessonId, student_id: S1, teacher_id: T1, title: "No files" });

  hwId = randomUUID();
  await testDb.insert(homeworkItems).values({
    id: hwId,
    lesson_id: lessonId,
    student_id: S1,
    title: "HW",
    file_url: `${PUB}homework/${S1}/${hwId}.png`,
    file_name: "photo.png",
  });

  res.shared = await resource({});
  res.mine = await resource({ student_id: S1 });
  res.others = await resource({ student_id: S2 });
  res.hidden = await resource({ visibility: "teacher_only" });
});

beforeEach(() => {
  ctx.signed.length = 0;
  ctx.failSigning = false;
});

function get(id: string, role: "teacher" | "student", path: string) {
  ctx.USER_ID = id;
  ctx.ROLE = role;
  return fileRoutes.request(path);
}
const ok = async (r: Response) => ((await r.json()) as { url: string }).url;

describe("lesson material and solution", () => {
  it("the lesson's student gets a short signed link that saves under the original name", async () => {
    const r = await get(S1, "student", `/lesson/${lessonId}/material`);
    expect(r.status).toBe(200);
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(await ok(r)).toBe(`https://signed.test/lessons/${T1}/${lessonId}.pdf?token=T&download=Chapter%201.pdf`);
    expect(ctx.signed).toEqual([{ path: `lessons/${T1}/${lessonId}.pdf`, expiresIn: 120, options: undefined }]);
  });

  it("the lesson's teacher can open both files", async () => {
    expect((await get(T1, "teacher", `/lesson/${lessonId}/material`)).status).toBe(200);
    const r = await get(T1, "teacher", `/lesson/${lessonId}/solution`);
    expect(r.status).toBe(200);
    expect(ctx.signed.at(-1)?.path).toBe(`solutions/${S1}/${lessonId}.pdf`);
  });

  it("another student or another teacher is refused and nothing is signed", async () => {
    for (const [id, role] of [[S2, "student"], [S3, "student"], [T2, "teacher"]] as const) {
      expect((await get(id, role, `/lesson/${lessonId}/material`)).status).toBe(403);
      expect((await get(id, role, `/lesson/${lessonId}/solution`)).status).toBe(403);
    }
    expect(ctx.signed).toEqual([]);
  });

  it("a lesson with no file answers 404, an unknown lesson answers 404", async () => {
    expect((await get(S1, "student", `/lesson/${emptyLessonId}/material`)).status).toBe(404);
    expect((await get(S1, "student", `/lesson/${emptyLessonId}/solution`)).status).toBe(404);
    expect((await get(S1, "student", `/lesson/${randomUUID()}/material`)).status).toBe(404);
  });

  it("answers 502 when the link cannot be prepared", async () => {
    ctx.failSigning = true;
    expect((await get(S1, "student", `/lesson/${lessonId}/material`)).status).toBe(502);
  });

  it("rejects an id that is not a uuid", async () => {
    expect((await get(S1, "student", `/lesson/not-a-uuid/material`)).status).toBe(400);
  });
});

describe("homework file", () => {
  it("its student and its teacher can open it", async () => {
    expect((await get(S1, "student", `/homework/${hwId}`)).status).toBe(200);
    expect((await get(T1, "teacher", `/homework/${hwId}`)).status).toBe(200);
    expect(ctx.signed[0]).toMatchObject({ path: `homework/${S1}/${hwId}.png` });
    expect(await ok(await get(S1, "student", `/homework/${hwId}`))).toBe(`https://signed.test/homework/${S1}/${hwId}.png?token=T&download=photo.png`);
  });

  it("anyone else is refused", async () => {
    for (const [id, role] of [[S2, "student"], [S3, "student"], [T2, "teacher"]] as const) {
      expect((await get(id, role, `/homework/${hwId}`)).status).toBe(403);
    }
    expect(ctx.signed).toEqual([]);
  });
});

describe("learning resource", () => {
  it("its teacher can open any of their resources, even teacher-only", async () => {
    for (const id of Object.values(res)) expect((await get(T1, "teacher", `/resource/${id}`)).status).toBe(200);
  });

  it("another teacher is refused", async () => {
    expect((await get(T2, "teacher", `/resource/${res.shared}`)).status).toBe(403);
  });

  it("a student opens shared resources and ones meant for them", async () => {
    expect((await get(S1, "student", `/resource/${res.shared}`)).status).toBe(200);
    expect((await get(S1, "student", `/resource/${res.mine}`)).status).toBe(200);
  });

  it("a student is refused teacher-only resources and other students' personal ones", async () => {
    expect((await get(S1, "student", `/resource/${res.hidden}`)).status).toBe(403);
    expect((await get(S1, "student", `/resource/${res.others}`)).status).toBe(403);
  });

  it("a student of a different teacher is refused", async () => {
    expect((await get(S3, "student", `/resource/${res.shared}`)).status).toBe(403);
  });
});

describe("the saved file name", () => {
  async function nameFor(fileName: string) {
    const id = randomUUID();
    await testDb.insert(lessonSessions).values({
      id, student_id: S1, teacher_id: T1, title: "N",
      material_url: `${PUB}lessons/${T1}/${id}.pdf`, material_name: fileName,
    });
    const url = await ok(await get(S1, "student", `/lesson/${id}/material`));
    return new URL(url).searchParams.get("download");
  }

  it("is encoded exactly once, so the browser reads back the original name", async () => {
    // One encoding: decoding the query gives the stored name back. A second
    // encoding (the old bug) would give "%D7%97..." instead.
    for (const name of ["__חקירה  2_.pdf", "OWASP API Top 10 - סיכום.pdf", "Erdd (1).pdf", "a&b #1 +2 100%.pdf"]) {
      expect(await nameFor(name), name).toBe(name);
    }
  });

  it("stays in the link's query, after the token", async () => {
    const id = randomUUID();
    await testDb.insert(lessonSessions).values({
      id, student_id: S1, teacher_id: T1, title: "N",
      material_url: `${PUB}lessons/${T1}/${id}.pdf`, material_name: "סיכום.pdf",
    });
    const url = new URL(await ok(await get(S1, "student", `/lesson/${id}/material`)));
    expect(url.searchParams.get("token")).toBe("T");
    expect(url.search).toBe("?token=T&download=%D7%A1%D7%99%D7%9B%D7%95%D7%9D.pdf");
  });
});

describe("storagePathFromUrl", () => {
  it("reads the path out of a stored link", () => {
    expect(storagePathFromUrl(`${PUB}lessons/a/b.pdf`)).toBe("lessons/a/b.pdf");
  });
  it("ignores a query string and decodes escapes", () => {
    expect(storagePathFromUrl(`${PUB}solutions/a/my%20file.pdf?download=x`)).toBe("solutions/a/my file.pdf");
  });
  it("returns null for any other shape", () => {
    expect(storagePathFromUrl("https://example.com/a.pdf")).toBeNull();
    expect(storagePathFromUrl(`${PUB}`)).toBeNull();
    expect(storagePathFromUrl(`${PUB}%E0%A4%A`)).toBeNull();
  });
});

describe("signedFromStoredUrl (Telegram)", () => {
  it("returns a signed link for the stored one", async () => {
    expect(await signedFromStoredUrl(`${PUB}solutions/a/b.pdf`, 600)).toBe("https://signed.test/solutions/a/b.pdf?token=T");
    expect(ctx.signed[0]).toMatchObject({ expiresIn: 600, options: undefined });
  });
  it("falls back to the stored link when it cannot sign, so a notification still goes out", async () => {
    ctx.failSigning = true;
    expect(await signedFromStoredUrl(`${PUB}solutions/a/b.pdf`, 600)).toBe(`${PUB}solutions/a/b.pdf`);
    expect(await signedFromStoredUrl("https://example.com/other.pdf", 600)).toBe("https://example.com/other.pdf");
  });
});
