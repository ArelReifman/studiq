import {
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

vi.mock("../../db/client.js", async () => {
  const mod = await import("../../test/pglite-db.js");
  return { db: mod.testDb };
});

// No network. The briefing module itself is the real one.
vi.mock("./claude.js", () => ({ callClaude: vi.fn() }));

import { initTestDb, testDb } from "../../test/pglite-db.js";
import { callClaude } from "./claude.js";
import { updateStudentProfile } from "./update-profile.js";
import {
  profiles,
  teachers,
  students,
  courses,
  studentAiProfiles,
  studentCourseAiProfiles,
  lessonSessions,
} from "../../db/schema.js";

const TEACHER_ID = randomUUID();

const NEW_PROFILE = {
  ai_summary: "Solid on vectors, struggles with matrices",
  strong_topics: ["vectors"],
  weak_topics: ["matrices"],
  learning_style: "step_by_step",
};

async function seedReviewedLesson() {
  const studentId = randomUUID();
  const courseId = randomUUID();
  await testDb.insert(profiles).values({
    id: studentId,
    role: "student",
    full_name: "Test Student",
    email: `${studentId}@test.dev`,
  });
  await testDb.insert(students).values({ id: studentId, teacher_id: TEACHER_ID });
  await testDb
    .insert(courses)
    .values({ id: courseId, teacher_id: TEACHER_ID, name: "Course" });
  await testDb.insert(studentAiProfiles).values({ student_id: studentId });
  const [lesson] = await testDb
    .insert(lessonSessions)
    .values({
      student_id: studentId,
      teacher_id: TEACHER_ID,
      course_id: courseId,
      title: "Matrices 1",
      teacher_decision: "next_topic",
    })
    .returning();
  return { studentId, courseId, lesson: lesson! };
}

async function savedRows(studentId: string, courseId: string) {
  const [globalRow] = await testDb
    .select({
      summary: studentAiProfiles.ai_summary,
      briefing: studentAiProfiles.next_session_briefing,
    })
    .from(studentAiProfiles)
    .where(eq(studentAiProfiles.student_id, studentId));
  const [courseRow] = await testDb
    .select({
      summary: studentCourseAiProfiles.ai_summary,
      briefing: studentCourseAiProfiles.next_session_briefing,
    })
    .from(studentCourseAiProfiles)
    .where(
      and(
        eq(studentCourseAiProfiles.student_id, studentId),
        eq(studentCourseAiProfiles.course_id, courseId)
      )
    );
  return { global: globalRow, course: courseRow };
}

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({
    id: TEACHER_ID,
    role: "teacher",
    full_name: "Teacher",
    email: "update-profile-teacher@test.dev",
  });
  await testDb.insert(teachers).values({ id: TEACHER_ID });
});

beforeEach(() => {
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  // First call in every test: the profile update itself.
  vi.mocked(callClaude)
    .mockReset()
    .mockImplementationOnce(async (_prompt, parse) =>
      parse(JSON.stringify(NEW_PROFILE))
    );
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe("updateStudentProfile: the briefing is part of the job", () => {
  it("ends only after the briefing is saved", async () => {
    vi.mocked(callClaude).mockImplementationOnce(async (_prompt, parse) => {
      await new Promise((resolve) => setTimeout(resolve, 50)); // slow briefing
      return parse(JSON.stringify({ briefing: "Start with matrices" }));
    });
    const { studentId, courseId, lesson } = await seedReviewedLesson();

    await updateStudentProfile(studentId, lesson.id, lesson.title);

    // Read right away: nothing may still be running at this point.
    const saved = {
      summary: NEW_PROFILE.ai_summary,
      briefing: "Start with matrices",
    };
    expect(await savedRows(studentId, courseId)).toEqual({
      global: saved,
      course: saved,
    });
    // Profile + one briefing: the identical course briefing is not sent again.
    expect(callClaude).toHaveBeenCalledTimes(2);
  });

  it("a failed briefing does not throw and keeps the saved profile", async () => {
    vi.mocked(callClaude).mockRejectedValueOnce(new Error("briefing down"));
    const { studentId, courseId, lesson } = await seedReviewedLesson();

    await expect(
      updateStudentProfile(studentId, lesson.id, lesson.title)
    ).resolves.toBeUndefined();

    const saved = { summary: NEW_PROFILE.ai_summary, briefing: null };
    expect(await savedRows(studentId, courseId)).toEqual({
      global: saved,
      course: saved,
    });
  });
});
