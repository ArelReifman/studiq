import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";

vi.mock("../../db/client.js", async () => {
  const mod = await import("../../test/pglite-db.js");
  return { db: mod.testDb };
});

// No network. Each call returns a different text, so a test can tell which
// call a saved briefing came from.
vi.mock("./claude.js", () => ({ callClaude: vi.fn() }));

import { initTestDb, testDb } from "../../test/pglite-db.js";
import { callClaude } from "./claude.js";
import { generateNextSessionBriefing } from "./generate-briefing.js";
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

const PROFILE = {
  ai_summary: "Solid on vectors, struggles with matrices",
  strong_topics: ["vectors"],
  weak_topics: ["matrices"],
};

/** A student with one reviewed lesson, a global profile and a course profile. */
async function seedStudent(courseProfile: Partial<typeof PROFILE> = {}) {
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
  await testDb
    .insert(studentAiProfiles)
    .values({ student_id: studentId, ...PROFILE });
  await testDb.insert(studentCourseAiProfiles).values({
    student_id: studentId,
    course_id: courseId,
    ...PROFILE,
    ...courseProfile,
  });
  await testDb.insert(lessonSessions).values({
    student_id: studentId,
    teacher_id: TEACHER_ID,
    course_id: courseId,
    title: "Matrices 1",
    teacher_decision: "repeat",
    generated_at: new Date("2026-12-01T10:00:00Z"),
  });
  return { studentId, courseId };
}

async function savedBriefings(studentId: string, courseId: string) {
  const [globalRow] = await testDb
    .select({ briefing: studentAiProfiles.next_session_briefing })
    .from(studentAiProfiles)
    .where(eq(studentAiProfiles.student_id, studentId));
  const [courseRow] = await testDb
    .select({ briefing: studentCourseAiProfiles.next_session_briefing })
    .from(studentCourseAiProfiles)
    .where(
      and(
        eq(studentCourseAiProfiles.student_id, studentId),
        eq(studentCourseAiProfiles.course_id, courseId)
      )
    );
  return { global: globalRow?.briefing, course: courseRow?.briefing };
}

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({
    id: TEACHER_ID,
    role: "teacher",
    full_name: "Teacher",
    email: "briefing-teacher@test.dev",
  });
  await testDb.insert(teachers).values({ id: TEACHER_ID });
});

beforeEach(() => {
  let n = 0;
  vi.mocked(callClaude)
    .mockReset()
    .mockImplementation(async (_prompt, parse) =>
      parse(JSON.stringify({ briefing: `briefing ${++n}` }))
    );
});

describe("generateNextSessionBriefing: duplicate course briefing", () => {
  it("equal prompts: one call, the same text fills both rows", async () => {
    const { studentId, courseId } = await seedStudent();

    await generateNextSessionBriefing(studentId, courseId);

    expect(callClaude).toHaveBeenCalledTimes(1);
    expect(await savedBriefings(studentId, courseId)).toEqual({
      global: "briefing 1",
      course: "briefing 1",
    });
  });

  it("different course profile: two calls, each row gets its own text", async () => {
    const { studentId, courseId } = await seedStudent({
      weak_topics: ["determinants"],
    });

    await generateNextSessionBriefing(studentId, courseId);

    expect(callClaude).toHaveBeenCalledTimes(2);
    const [first, second] = vi.mocked(callClaude).mock.calls;
    expect(second![0]).not.toBe(first![0]);
    expect(second![0]).toContain("determinants");
    // Same model and options on both calls.
    expect(second![2]).toEqual(first![2]);
    expect(await savedBriefings(studentId, courseId)).toEqual({
      global: "briefing 1",
      course: "briefing 2",
    });
  });

  it("newer lesson in another course: prompts differ, two calls", async () => {
    const { studentId, courseId } = await seedStudent();
    const otherCourseId = randomUUID();
    await testDb
      .insert(courses)
      .values({ id: otherCourseId, teacher_id: TEACHER_ID, name: "Other" });
    await testDb.insert(lessonSessions).values({
      student_id: studentId,
      teacher_id: TEACHER_ID,
      course_id: otherCourseId,
      title: "Probability 1",
      generated_at: new Date("2026-12-02T10:00:00Z"),
    });

    await generateNextSessionBriefing(studentId, courseId);

    expect(callClaude).toHaveBeenCalledTimes(2);
    expect(await savedBriefings(studentId, courseId)).toEqual({
      global: "briefing 1",
      course: "briefing 2",
    });
  });
});
