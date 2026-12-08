import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

// The auth mock impersonates whichever student the current test seeded.
const ctx = vi.hoisted(() => ({ studentId: "" }));

// Route db → in-memory pglite.
vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.studentId);
    c.set("userRole", "student");
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

// Each test decides when, and whether, the tagging finishes.
vi.mock("../lib/topic-visibility.js", () => ({ getLessonTopicTags: vi.fn() }));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

import { waitUntil } from "@vercel/functions";
import { initTestDb, testDb } from "../test/pglite-db.js";
import { getLessonTopicTags } from "../lib/topic-visibility.js";
import { todoRoutes } from "./todos.js";
import { homeworkRoutes } from "./homework.js";
import {
  profiles,
  teachers,
  students,
  studentAiProfiles,
  lessonSessions,
  homeworkItems,
  todoItems,
  difficultyReports,
} from "../db/schema.js";

const TEACHER_ID = randomUUID();
const TITLE = "Multiply two matrices";
const DESCRIPTION = "Exercise 3";

const markRequest = (status: string) => ({
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ status }),
});

// The two routes are copies of each other, so they get the same tests.
const KINDS = [
  {
    kind: "todo" as const,
    mark: (id: string, status: string) =>
      todoRoutes.request(`/${id}/mark`, markRequest(status)),
    insertItem: (lesson_id: string, student_id: string) =>
      testDb
        .insert(todoItems)
        .values({ lesson_id, student_id, title: TITLE, description: DESCRIPTION })
        .returning({ id: todoItems.id }),
    readStatus: (id: string) =>
      testDb
        .select({ status: todoItems.status })
        .from(todoItems)
        .where(eq(todoItems.id, id)),
  },
  {
    kind: "homework" as const,
    mark: (id: string, status: string) =>
      homeworkRoutes.request(`/${id}/mark`, markRequest(status)),
    insertItem: (lesson_id: string, student_id: string) =>
      testDb
        .insert(homeworkItems)
        .values({ lesson_id, student_id, title: TITLE, description: DESCRIPTION })
        .returning({ id: homeworkItems.id }),
    readStatus: (id: string) =>
      testDb
        .select({ status: homeworkItems.status })
        .from(homeworkItems)
        .where(eq(homeworkItems.id, id)),
  },
];

/** A student who already has one weak topic and two failures. */
async function seedStudentWithLesson() {
  const studentId = randomUUID();
  ctx.studentId = studentId;
  await testDb.insert(profiles).values({
    id: studentId,
    role: "student",
    full_name: "Test Student",
    email: `${studentId}@test.dev`,
  });
  await testDb.insert(students).values({ id: studentId, teacher_id: TEACHER_ID });
  await testDb.insert(studentAiProfiles).values({
    student_id: studentId,
    weak_topics: ["vectors"],
    total_failures: 2,
  });
  const [lesson] = await testDb
    .insert(lessonSessions)
    .values({ student_id: studentId, teacher_id: TEACHER_ID, title: "Matrices 1" })
    .returning();
  return { studentId, lessonId: lesson!.id };
}

async function readReport(itemId: string) {
  const rows = await testDb
    .select()
    .from(difficultyReports)
    .where(eq(difficultyReports.source_id, itemId));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

async function readProfile(studentId: string) {
  const [row] = await testDb
    .select({
      weak_topics: studentAiProfiles.weak_topics,
      total_failures: studentAiProfiles.total_failures,
    })
    .from(studentAiProfiles)
    .where(eq(studentAiProfiles.student_id, studentId));
  return row;
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({
    id: TEACHER_ID,
    role: "teacher",
    full_name: "Teacher",
    email: "failed-task-teacher@test.dev",
  });
  await testDb.insert(teachers).values({ id: TEACHER_ID });
});

beforeEach(() => {
  vi.mocked(waitUntil).mockReset();
  vi.mocked(getLessonTopicTags).mockReset().mockResolvedValue(["matrices"]);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe.each(KINDS)(
  "$kind marked as failed",
  ({ kind, mark, insertItem, readStatus }) => {
    async function seedItem() {
      const { studentId, lessonId } = await seedStudentWithLesson();
      const [item] = await insertItem(lessonId, studentId);
      return { studentId, lessonId, itemId: item!.id };
    }

    it("response: same content, sent while the tagging is still running", async () => {
      // A job that never finishes: if the response waited for it, this test
      // would time out.
      vi.mocked(getLessonTopicTags).mockReturnValue(new Promise(() => {}));
      const { studentId, lessonId, itemId } = await seedItem();

      const res = await mark(itemId, "failed");

      const report = await readReport(itemId);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        item: { id: itemId, status: "failed", marked_at: expect.any(String) },
        difficulty_report: { id: report.id },
      });
      expect(report).toMatchObject({ source_type: kind, topic_tags: [] });
      expect(getLessonTopicTags).toHaveBeenCalledTimes(1);
      expect(getLessonTopicTags).toHaveBeenCalledWith(lessonId, studentId);
    });

    it("response: 200 and the task stays marked when the tagging fails", async () => {
      vi.mocked(getLessonTopicTags).mockRejectedValue(new Error("tagging down"));
      const { itemId } = await seedItem();

      const res = await mark(itemId, "failed");

      expect(res.status).toBe(200);
      expect(await readStatus(itemId)).toEqual([{ status: "failed" }]);
      expect((await readReport(itemId)).topic_tags).toEqual([]);
    });

    it("response: 200 and the topic is still saved when waitUntil throws", async () => {
      vi.mocked(waitUntil).mockImplementation(() => {
        throw new Error("no request context");
      });
      const { itemId } = await seedItem();

      const res = await mark(itemId, "failed");

      expect(res.status).toBe(200);
      expect(await readStatus(itemId)).toEqual([{ status: "failed" }]);
      await vi.waitFor(async () =>
        expect((await readReport(itemId)).topic_tags).toEqual(["matrices"])
      );
    });

    it("completed and undo start no background job", async () => {
      const { itemId } = await seedItem();

      expect((await mark(itemId, "completed")).status).toBe(200);
      expect((await mark(itemId, "pending")).status).toBe(200);

      expect(getLessonTopicTags).not.toHaveBeenCalled();
      expect(waitUntil).not.toHaveBeenCalled();
    });

    it("keep alive: Vercel gets one promise, open until topic and profile are saved", async () => {
      let finishTagging!: (tags: string[]) => void;
      vi.mocked(getLessonTopicTags).mockReturnValue(
        new Promise((resolve) => {
          finishTagging = resolve;
        })
      );
      const { studentId, itemId } = await seedItem();

      await mark(itemId, "failed");

      expect(waitUntil).toHaveBeenCalledTimes(1);
      let settled = false;
      const handed = vi.mocked(waitUntil).mock.calls[0]![0].then(() => {
        settled = true;
      });
      await nextTick();
      expect(settled).toBe(false);

      finishTagging(["matrices"]);
      await handed;

      // Read right away: nothing may still be running at this point.
      expect((await readReport(itemId)).topic_tags).toEqual(["matrices"]);
      expect(await readProfile(studentId)).toEqual({
        weak_topics: ["vectors", "matrices"],
        total_failures: 3,
      });
    });

    it("keep alive: a failed job never rejects the promise given to Vercel", async () => {
      vi.mocked(getLessonTopicTags).mockRejectedValue(new Error("tagging down"));
      const { itemId } = await seedItem();

      await mark(itemId, "failed");

      expect(waitUntil).toHaveBeenCalledTimes(1);
      await expect(
        vi.mocked(waitUntil).mock.calls[0]![0]
      ).resolves.toBeUndefined();
    });
  }
);
