import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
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

vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

// The topic comes from the learning map. Any call to Claude here is a bug.
vi.mock("../services/ai/claude.js", () => ({
  callClaude: vi.fn(),
  callClaudeTool: vi.fn(),
}));

import { waitUntil } from "@vercel/functions";
import { initTestDb, testDb } from "../test/pglite-db.js";
import { callClaude, callClaudeTool } from "../services/ai/claude.js";
import { getLessonTopicTags } from "../lib/topic-visibility.js";
import { todoRoutes } from "./todos.js";
import { homeworkRoutes } from "./homework.js";
import {
  profiles,
  teachers,
  students,
  courses,
  courseTopics,
  studentTopicNames,
  studentAiProfiles,
  lessonSessions,
  homeworkItems,
  todoItems,
  difficultyReports,
} from "../db/schema.js";

const TEACHER_ID = randomUUID();
const COURSE_ID = randomUUID();
const TASK = "4 שאלות חדשות";

const markFailed = {
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ status: "failed" }),
};

// The two routes are copies of each other, so they get the same tests.
const KINDS = [
  {
    kind: "todo",
    reportText: `קושי במשימה: ${TASK}`,
    mark: (id: string) => todoRoutes.request(`/${id}/mark`, markFailed),
    insertItem: (lesson_id: string, student_id: string) =>
      testDb
        .insert(todoItems)
        .values({ lesson_id, student_id, title: TASK })
        .returning({ id: todoItems.id }),
  },
  {
    kind: "homework",
    reportText: `קושי בשיעורי הבית: ${TASK}`,
    mark: (id: string) => homeworkRoutes.request(`/${id}/mark`, markFailed),
    insertItem: (lesson_id: string, student_id: string) =>
      testDb
        .insert(homeworkItems)
        .values({ lesson_id, student_id, title: TASK })
        .returning({ id: homeworkItems.id }),
  },
];

async function seedStudent() {
  const id = randomUUID();
  await testDb.insert(profiles).values({
    id,
    role: "student",
    full_name: "Test Student",
    email: `${id}@test.dev`,
  });
  await testDb.insert(students).values({ id, teacher_id: TEACHER_ID });
  await testDb.insert(studentAiProfiles).values({ student_id: id });
  return id;
}

async function seedTopic(name: string, parentId: string | null = null) {
  const id = randomUUID();
  await testDb
    .insert(courseTopics)
    .values({ id, course_id: COURSE_ID, name, parent_topic_id: parentId });
  return id;
}

async function seedLesson(studentId: string, topicId: string | null) {
  const [lesson] = await testDb
    .insert(lessonSessions)
    .values({
      student_id: studentId,
      teacher_id: TEACHER_ID,
      course_id: COURSE_ID,
      topic_id: topicId,
      title: "שם השיעור",
    })
    .returning();
  return lesson!.id;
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

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({
    id: TEACHER_ID,
    role: "teacher",
    full_name: "Teacher",
    email: "failed-task-topic-teacher@test.dev",
  });
  await testDb.insert(teachers).values({ id: TEACHER_ID });
  await testDb
    .insert(courses)
    .values({ id: COURSE_ID, teacher_id: TEACHER_ID, name: "Course" });
});

beforeEach(() => {
  vi.mocked(waitUntil).mockReset();
  vi.mocked(callClaude).mockReset();
  vi.mocked(callClaudeTool).mockReset();
});

describe.each(KINDS)(
  "topic of a $kind the student got stuck on",
  ({ reportText, mark, insertItem }) => {
    /** Marks one new task of the lesson as failed and waits for the job. */
    async function getStuck(studentId: string, lessonId: string) {
      ctx.studentId = studentId;
      const [item] = await insertItem(lessonId, studentId);
      const res = await mark(item!.id);
      expect(res.status).toBe(200);
      await vi.mocked(waitUntil).mock.calls.at(-1)![0];
      const [report] = await testDb
        .select()
        .from(difficultyReports)
        .where(eq(difficultyReports.source_id, item!.id));
      return report!;
    }

    it("subtopic: saved with its main topic, in Hebrew, without asking Claude", async () => {
      const studentId = await seedStudent();
      const main = await seedTopic("גבולות");
      const lessonId = await seedLesson(studentId, await seedTopic("חלק שני", main));

      const report = await getStuck(studentId, lessonId);

      expect(report.topic_tags).toEqual(["גבולות: חלק שני"]);
      expect(report.description).toBe(reportText);
      expect(await readProfile(studentId)).toEqual({
        weak_topics: ["גבולות: חלק שני"],
        total_failures: 1,
      });
      expect(callClaude).not.toHaveBeenCalled();
      expect(callClaudeTool).not.toHaveBeenCalled();
    });

    it("main topic: saved by its own name", async () => {
      const studentId = await seedStudent();
      const lessonId = await seedLesson(studentId, await seedTopic("הבינום של ניוטון"));

      const report = await getStuck(studentId, lessonId);

      expect(report.topic_tags).toEqual(["הבינום של ניוטון"]);
    });

    it("lesson without a topic: saved by the lesson title", async () => {
      const studentId = await seedStudent();
      const lessonId = await seedLesson(studentId, null);

      const report = await getStuck(studentId, lessonId);

      expect(report.topic_tags).toEqual(["שם השיעור"]);
    });

    it("uses the names this student sees, never another student's", async () => {
      const studentId = await seedStudent();
      const otherStudentId = await seedStudent();
      const main = await seedTopic("גבולות");
      const sub = await seedTopic("חלק שני", main);
      await testDb.insert(studentTopicNames).values([
        { student_id: studentId, topic_id: main, name: "גבולות של סדרות" },
        { student_id: studentId, topic_id: sub, name: "כלל הסנדוויץ׳" },
        { student_id: otherStudentId, topic_id: main, name: "שם פרטי אחר" },
        { student_id: otherStudentId, topic_id: sub, name: "עוד שם פרטי" },
      ]);

      const report = await getStuck(studentId, await seedLesson(studentId, sub));

      expect(report.topic_tags).toEqual(["גבולות של סדרות: כלל הסנדוויץ׳"]);
    });

    it("two tasks of one lesson: one weak topic, two failures", async () => {
      const studentId = await seedStudent();
      const lessonId = await seedLesson(studentId, await seedTopic("SVD"));

      await getStuck(studentId, lessonId);
      await getStuck(studentId, lessonId);

      expect(await readProfile(studentId)).toEqual({
        weak_topics: ["SVD"],
        total_failures: 2,
      });
    });
  }
);

describe("getLessonTopicTags", () => {
  it("returns no tags for a lesson that no longer exists", async () => {
    expect(await getLessonTopicTags(randomUUID(), randomUUID())).toEqual([]);
  });
});
