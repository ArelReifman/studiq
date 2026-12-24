import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";

// PATCH /bookings/batch-status, the approvals screen's approve / reject / cancel.
// Written before the logic moved to services/booking-status.ts, so the same
// tests prove the screen behaves exactly as it did.

const ctx = vi.hoisted(() => ({
  USER_ID: "" as string,
  sync: vi.fn(async () => undefined),
  deleteEvent: vi.fn(async () => undefined),
  notify: vi.fn(),
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.USER_ID);
    c.set("userRole", "teacher");
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

vi.mock("../lib/notify.js", () => ({
  notifyTelegramAsync: ctx.notify,
  escapeTelegramHtml: (s: string) => s,
}));

vi.mock("../services/calendar-sync-worker.js", () => ({
  syncBookingsByIds: ctx.sync,
}));

vi.mock("../services/google-calendar.js", () => ({
  createCalendarEvent: vi.fn(async () => null),
  updateCalendarEvent: vi.fn(async () => undefined),
  deleteCalendarEvent: ctx.deleteEvent,
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { bookingRoutes } from "./bookings.js";
import { profiles, teachers, students, lessonBookings } from "../db/schema.js";

const TEACHER_ID = "bbbbbbbb-0000-4000-8000-000000000050";
const OTHER_TEACHER_ID = "bbbbbbbb-0000-4000-8000-000000000051";
const STUDENT_ID = "bbbbbbbb-0000-4000-8000-000000000052";

type Status = "pending" | "approved" | "rejected" | "cancelled" | "cancel_requested";

let day = 0;
const nextDate = () => `2099-03-${String(++day).padStart(2, "0")}`;

/** A lesson stored the usual way: contiguous 30-min rows. Returns their ids. */
async function seedLesson(opts: {
  status: Status;
  parts?: number;
  teacherId?: string;
  gcal?: string | null;
}): Promise<string[]> {
  const date = nextDate();
  const ids: string[] = [];
  for (let i = 0; i < (opts.parts ?? 3); i++) {
    const s = 10 * 60 + i * 30;
    const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const id = randomUUID();
    await testDb.insert(lessonBookings).values({
      id,
      student_id: STUDENT_ID,
      teacher_id: opts.teacherId ?? TEACHER_ID,
      date,
      start_time: hhmm(s),
      end_time: hhmm(s + 30),
      status: opts.status,
      gcal_event_id: opts.gcal ?? null,
    });
    ids.push(id);
  }
  return ids;
}

function patch(body: unknown) {
  return bookingRoutes.request("/batch-status", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const rows = (ids: string[]) =>
  testDb.select().from(lessonBookings).where(inArray(lessonBookings.id, ids));

// Fire-and-forget work (calendar delete, Telegram) runs after the response.
const flush = () => new Promise((r) => setTimeout(r, 20));

describe("PATCH /bookings/batch-status", () => {
  beforeAll(async () => {
    await initTestDb();
    await testDb.insert(profiles).values([
      { id: TEACHER_ID, role: "teacher", full_name: "T", email: "t-bs@test.dev" },
      { id: OTHER_TEACHER_ID, role: "teacher", full_name: "T2", email: "t2-bs@test.dev" },
      { id: STUDENT_ID, role: "student", full_name: "Dana", email: "s-bs@test.dev" },
    ]);
    await testDb.insert(teachers).values([{ id: TEACHER_ID }, { id: OTHER_TEACHER_ID }]);
    await testDb.insert(students).values({ id: STUDENT_ID, teacher_id: TEACHER_ID, primary_course_id: null });
    ctx.USER_ID = TEACHER_ID;
  });

  beforeEach(() => {
    ctx.sync.mockClear();
    ctx.deleteEvent.mockClear();
    ctx.notify.mockClear();
  });

  it("approve: every part becomes approved and is queued for the calendar", async () => {
    const ids = await seedLesson({ status: "pending" });

    const res = await patch({ ids, status: "approved" });

    expect(res.status).toBe(200);
    const body = (await res.json()) as Array<{ id: string; status: string }>;
    expect(body).toHaveLength(3);
    expect(body.every((b) => b.status === "approved")).toBe(true);
    const saved = await rows(ids);
    expect(saved.every((r) => r.status === "approved" && r.calendar_sync_status === "pending")).toBe(true);
    expect(saved.every((r) => r.teacher_note === null)).toBe(true);
    expect(ctx.sync).toHaveBeenCalledTimes(1);
    expect(ctx.sync).toHaveBeenCalledWith(ids);
    expect(ctx.notify).not.toHaveBeenCalled();
  });

  it("approve also works on a cancel request (the teacher keeps the lesson)", async () => {
    const ids = await seedLesson({ status: "cancel_requested", parts: 2 });

    const res = await patch({ ids, status: "approved" });

    expect(res.status).toBe(200);
    expect((await rows(ids)).every((r) => r.status === "approved")).toBe(true);
  });

  it("reject: parts become rejected with the note, no calendar work", async () => {
    const ids = await seedLesson({ status: "pending", parts: 2 });

    const res = await patch({ ids, status: "rejected", note: "לא מתאים" });

    expect(res.status).toBe(200);
    const saved = await rows(ids);
    expect(saved.every((r) => r.status === "rejected" && r.teacher_note === "לא מתאים")).toBe(true);
    expect(saved.every((r) => r.calendar_sync_status !== "pending")).toBe(true);
    expect(ctx.sync).not.toHaveBeenCalled();
    expect(ctx.deleteEvent).not.toHaveBeenCalled();
  });

  it("cancel: deletes the calendar event once and pings Telegram once", async () => {
    const ids = await seedLesson({ status: "approved", gcal: "evt-1" });

    const res = await patch({ ids, status: "cancelled" });
    await flush();

    expect(res.status).toBe(200);
    expect((await rows(ids)).every((r) => r.status === "cancelled")).toBe(true);
    expect(ctx.deleteEvent).toHaveBeenCalledTimes(1);
    expect(ctx.deleteEvent).toHaveBeenCalledWith(TEACHER_ID, "evt-1");
    expect(ctx.notify).toHaveBeenCalledTimes(1);
    expect(ctx.notify.mock.calls[0]![0]).toContain("Lesson cancelled by you");
    expect(ctx.notify.mock.calls[0]![0]).toContain("10:00–11:30");
    expect(ctx.sync).not.toHaveBeenCalled();
  });

  it("an already-handled lesson → 409 and nothing changes", async () => {
    const ids = await seedLesson({ status: "approved" });

    const res = await patch({ ids, status: "rejected" });

    expect(res.status).toBe(409);
    expect((await rows(ids)).every((r) => r.status === "approved")).toBe(true);
    expect(ctx.sync).not.toHaveBeenCalled();
  });

  it("one part already handled → 409, the whole lesson stays as it was", async () => {
    const ids = await seedLesson({ status: "pending" });
    await testDb.update(lessonBookings).set({ status: "rejected" }).where(eq(lessonBookings.id, ids[1]!));

    const res = await patch({ ids, status: "approved" });

    expect(res.status).toBe(409);
    expect((await rows(ids)).map((r) => r.status).sort()).toEqual(["pending", "pending", "rejected"]);
  });

  it("another teacher's lesson → 404 and nothing changes", async () => {
    const ids = await seedLesson({ status: "pending", teacherId: OTHER_TEACHER_ID });

    const res = await patch({ ids, status: "approved" });

    expect(res.status).toBe(404);
    expect((await rows(ids)).every((r) => r.status === "pending")).toBe(true);
  });

  it("an unknown id → 404", async () => {
    const res = await patch({ ids: [randomUUID()], status: "approved" });

    expect(res.status).toBe(404);
  });

  it("a cancelled lesson cannot be approved back → 409", async () => {
    const ids = await seedLesson({ status: "cancelled", parts: 1 });

    const res = await patch({ ids, status: "approved" });

    expect(res.status).toBe(409);
  });
});
