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

// One fixed teacher; the auth mock impersonates them.
const ctx = vi.hoisted(() => ({
  TEACHER_ID: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
}));

// Route db → in-memory pglite.
vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

// Impersonate the fixed teacher; requireRole is a pass-through.
vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.TEACHER_ID);
    c.set("userRole", "teacher");
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

// Each test decides when, and whether, the two AI jobs finish.
vi.mock("../services/ai/update-profile.js", () => ({
  updateStudentProfile: vi.fn(),
}));
vi.mock("../services/ai/update-teacher-style.js", () => ({
  updateTeacherStyleIfDue: vi.fn(),
}));
vi.mock("@vercel/functions", () => ({ waitUntil: vi.fn() }));

import { waitUntil } from "@vercel/functions";
import { initTestDb, testDb } from "../test/pglite-db.js";
import { lessonRoutes } from "./lessons.js";
import { updateStudentProfile } from "../services/ai/update-profile.js";
import { updateTeacherStyleIfDue } from "../services/ai/update-teacher-style.js";
import {
  profiles,
  teachers,
  students,
  lessonSessions,
} from "../db/schema.js";

const NOTE = "Solved it without help";

async function seedLesson() {
  const studentId = randomUUID();
  await testDb.insert(profiles).values({
    id: studentId,
    role: "student",
    full_name: "Test Student",
    email: `${studentId}@test.dev`,
  });
  await testDb
    .insert(students)
    .values({ id: studentId, teacher_id: ctx.TEACHER_ID });
  const [lesson] = await testDb
    .insert(lessonSessions)
    .values({
      student_id: studentId,
      teacher_id: ctx.TEACHER_ID,
      title: "Matrices 1",
    })
    .returning();
  return lesson!;
}

function sendReview(lessonId: string, decision = "next_topic") {
  return lessonRoutes.request(`/${lessonId}/review`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      teacher_decision: decision,
      teacher_review_note: NOTE,
    }),
  });
}

async function expectReviewSaved(lessonId: string) {
  const [row] = await testDb
    .select()
    .from(lessonSessions)
    .where(eq(lessonSessions.id, lessonId));
  expect(row).toMatchObject({
    teacher_decision: "next_topic",
    teacher_review_note: NOTE,
    teacher_reviewed_at: expect.any(Date),
    status: "completed",
  });
}

/** A job the test finishes by hand. */
function manualJob() {
  let finish!: () => void;
  const promise = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { promise, finish };
}

/** Tracks whether the promise given to Vercel has settled. */
function trackHandedPromise() {
  const state = { settled: false };
  const handed = vi.mocked(waitUntil).mock.calls[0]![0].then(() => {
    state.settled = true;
  });
  return { state, handed };
}

const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values({
    id: ctx.TEACHER_ID,
    role: "teacher",
    full_name: "Teacher",
    email: "review-background-teacher@test.dev",
  });
  await testDb.insert(teachers).values({ id: ctx.TEACHER_ID });
});

beforeEach(() => {
  vi.mocked(waitUntil).mockReset();
  vi.mocked(updateStudentProfile).mockReset().mockResolvedValue(undefined);
  vi.mocked(updateTeacherStyleIfDue).mockReset().mockResolvedValue(undefined);
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe("PATCH /lessons/:id/review: what the browser gets", () => {
  it.each(["repeat", "next_level", "next_topic"])(
    "%s: answers with the reviewed lesson while both AI jobs are still running",
    async (decision) => {
      // Jobs that never finish: if the response waited for them, this test
      // would time out.
      vi.mocked(updateStudentProfile).mockReturnValue(new Promise(() => {}));
      vi.mocked(updateTeacherStyleIfDue).mockReturnValue(new Promise(() => {}));
      const lesson = await seedLesson();

      const res = await sendReview(lesson.id, decision);

      expect(res.status).toBe(200);
      // The lesson as it was plus the three review fields, and nothing else.
      expect(await res.json()).toEqual({
        ...JSON.parse(JSON.stringify(lesson)),
        teacher_decision: decision,
        teacher_review_note: NOTE,
        teacher_reviewed_at: expect.any(String),
      });
      expect(updateStudentProfile).toHaveBeenCalledTimes(1);
      expect(updateStudentProfile).toHaveBeenCalledWith(
        lesson.student_id,
        lesson.id,
        lesson.title
      );
      expect(updateTeacherStyleIfDue).toHaveBeenCalledTimes(1);
      expect(updateTeacherStyleIfDue).toHaveBeenCalledWith(ctx.TEACHER_ID);
    }
  );

  it("saves the review and answers 200 when both AI jobs fail", async () => {
    vi.mocked(updateStudentProfile).mockRejectedValue(new Error("profile down"));
    vi.mocked(updateTeacherStyleIfDue).mockRejectedValue(new Error("style down"));
    const lesson = await seedLesson();

    const res = await sendReview(lesson.id);

    expect(res.status).toBe(200);
    await expectReviewSaved(lesson.id);
    expect(errorSpy).toHaveBeenCalledWith(
      "[student-profile] review update failed:",
      expect.objectContaining({ message: "profile down" })
    );
    expect(errorSpy).toHaveBeenCalledWith(
      "[teacher-style] review update failed:",
      expect.objectContaining({ message: "style down" })
    );
  });

  it("saves the review, starts both jobs and answers 200 when waitUntil throws", async () => {
    vi.mocked(waitUntil).mockImplementation(() => {
      throw new Error("no request context");
    });
    const lesson = await seedLesson();

    const res = await sendReview(lesson.id);

    expect(res.status).toBe(200);
    await expectReviewSaved(lesson.id);
    expect(updateStudentProfile).toHaveBeenCalledTimes(1);
    expect(updateTeacherStyleIfDue).toHaveBeenCalledTimes(1);
  });
});

describe("PATCH /lessons/:id/review: keeping the AI jobs alive", () => {
  it("gives Vercel one promise that stays open until both jobs finish", async () => {
    const profileJob = manualJob();
    const styleJob = manualJob();
    vi.mocked(updateStudentProfile).mockReturnValue(profileJob.promise);
    vi.mocked(updateTeacherStyleIfDue).mockReturnValue(styleJob.promise);
    const lesson = await seedLesson();

    await sendReview(lesson.id);

    expect(waitUntil).toHaveBeenCalledTimes(1);
    const { state, handed } = trackHandedPromise();
    styleJob.finish();
    await nextTick();
    expect(state.settled).toBe(false);
    profileJob.finish();
    await handed;
    expect(state.settled).toBe(true);
  });

  it("a job that fails does not cut off the other one", async () => {
    const profileJob = manualJob();
    vi.mocked(updateStudentProfile).mockReturnValue(profileJob.promise);
    vi.mocked(updateTeacherStyleIfDue).mockRejectedValue(new Error("style down"));
    const lesson = await seedLesson();

    await sendReview(lesson.id);

    expect(waitUntil).toHaveBeenCalledTimes(1);
    const { state, handed } = trackHandedPromise();
    await nextTick();
    expect(state.settled).toBe(false);
    profileJob.finish();
    // Resolves, never rejects: Vercel must not see an unhandled error.
    await expect(handed).resolves.toBeUndefined();
  });
});
