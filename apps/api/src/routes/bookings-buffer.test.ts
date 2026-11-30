import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

// 30-minute rest buffer around every active lesson (student booking routes).

const ctx = vi.hoisted(() => ({ USER_ID: "" as string }));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: any, next: any) => {
    c.set("userId", ctx.USER_ID);
    c.set("userRole", "student");
    await next();
  },
  requireRole: () => async (_c: any, next: any) => next(),
}));

vi.mock("../lib/notify.js", () => ({
  notifyTelegramAsync: vi.fn(),
  escapeTelegramHtml: (s: string) => s,
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { bookingRoutes } from "./bookings.js";
import {
  profiles,
  teachers,
  students,
  teacherAvailability,
  lessonBookings,
} from "../db/schema.js";

const TEACHER_ID = "bbbbbbbb-0000-4000-8000-000000000030";
const STUDENT_ID = "bbbbbbbb-0000-4000-8000-000000000031";

let dateCounter = 0;
function nextDate(): string {
  dateCounter += 1;
  return `2099-02-${String(dateCounter).padStart(2, "0")}`;
}

/** Seeds 30-min slots from 08:00 to 14:00 on `date`; returns start→id. */
async function seedDay(date: string): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (let m = 8 * 60; m < 14 * 60; m += 30) {
    const start = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const endM = m + 30;
    const end = `${String(Math.floor(endM / 60)).padStart(2, "0")}:${String(endM % 60).padStart(2, "0")}`;
    const id = randomUUID();
    await testDb.insert(teacherAvailability).values({
      id,
      teacher_id: TEACHER_ID,
      date,
      start_time: start,
      end_time: end,
      is_active: true,
    });
    ids.set(start, id);
  }
  return ids;
}

/** Existing lesson 10:00–11:00 booked by another student. */
async function seedLesson(date: string, status: "approved" | "rejected" = "approved") {
  await testDb.insert(lessonBookings).values({
    id: randomUUID(),
    student_id: STUDENT_ID,
    teacher_id: TEACHER_ID,
    date,
    start_time: "10:00",
    end_time: "11:00",
    status,
  });
}

async function availableStarts(date: string): Promise<string[]> {
  const res = await bookingRoutes.request(`/available-slots?from=${date}&to=${date}`);
  expect(res.status).toBe(200);
  const rows = (await res.json()) as { start_time: string }[];
  return rows.map((r) => r.start_time.slice(0, 5));
}

function batch(ids: (string | undefined)[]) {
  return bookingRoutes.request("/batch", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ availability_ids: ids }),
  });
}

describe("30-minute rest buffer around lessons", () => {
  beforeAll(async () => {
    await initTestDb();
    await testDb.insert(profiles).values([
      { id: TEACHER_ID, role: "teacher", full_name: "T", email: "t-buffer@test.dev" },
      { id: STUDENT_ID, role: "student", full_name: "S", email: "s-buffer@test.dev" },
    ]);
    await testDb.insert(teachers).values({ id: TEACHER_ID });
    await testDb.insert(students).values({ id: STUDENT_ID, teacher_id: TEACHER_ID, primary_course_id: null });
    ctx.USER_ID = STUDENT_ID;
  });

  it("available-slots hides the 30 min before and after an active lesson", async () => {
    const date = nextDate();
    await seedDay(date);
    await seedLesson(date);

    const starts = await availableStarts(date);
    expect(starts).not.toContain("09:30");
    expect(starts).not.toContain("10:00");
    expect(starts).not.toContain("10:30");
    expect(starts).not.toContain("11:00");
    expect(starts).toContain("09:00");
    expect(starts).toContain("11:30");
  });

  it("a rejected lesson does not block a buffer", async () => {
    const date = nextDate();
    await seedDay(date);
    await seedLesson(date, "rejected");

    const starts = await availableStarts(date);
    expect(starts).toContain("09:30");
    expect(starts).toContain("11:00");
  });

  it("batch: starting right after a lesson → 409", async () => {
    const date = nextDate();
    const ids = await seedDay(date);
    await seedLesson(date);

    const res = await batch([ids.get("11:00"), ids.get("11:30")]);
    expect(res.status).toBe(409);
  });

  it("batch: ending right before a lesson → 409", async () => {
    const date = nextDate();
    const ids = await seedDay(date);
    await seedLesson(date);

    const res = await batch([ids.get("09:00"), ids.get("09:30")]);
    expect(res.status).toBe(409);
  });

  it("batch: starting 30 min after a lesson → 201", async () => {
    const date = nextDate();
    const ids = await seedDay(date);
    await seedLesson(date);

    const res = await batch([ids.get("11:30"), ids.get("12:00")]);
    expect(res.status).toBe(201);
  });

  it("single POST: slot right after a lesson → 409", async () => {
    const date = nextDate();
    const ids = await seedDay(date);
    await seedLesson(date);

    const res = await bookingRoutes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ availability_id: ids.get("11:00") }),
    });
    expect(res.status).toBe(409);
  });
});

describe("Students can't book lessons ending after 20:30", () => {
  /** Seeds 30-min slots from 19:00 to 21:30 on `date`; returns start→id. */
  async function seedEvening(date: string): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    const times = ["19:00", "19:30", "20:00", "20:30", "21:00", "21:30"];
    for (let i = 0; i < times.length - 1; i++) {
      const id = randomUUID();
      await testDb.insert(teacherAvailability).values({
        id,
        teacher_id: TEACHER_ID,
        date,
        start_time: times[i]!,
        end_time: times[i + 1]!,
        is_active: true,
      });
      ids.set(times[i]!, id);
    }
    return ids;
  }

  it("available-slots hides slots ending after 20:30", async () => {
    const date = nextDate();
    await seedEvening(date);

    const starts = await availableStarts(date);
    expect(starts).toEqual(["19:00", "19:30", "20:00"]);
  });

  it("batch: 19:30–20:30 → 201", async () => {
    const date = nextDate();
    const ids = await seedEvening(date);

    const res = await batch([ids.get("19:30"), ids.get("20:00")]);
    expect(res.status).toBe(201);
  });

  it("batch: 20:00–21:00 → 400", async () => {
    const date = nextDate();
    const ids = await seedEvening(date);

    const res = await batch([ids.get("20:00"), ids.get("20:30")]);
    expect(res.status).toBe(400);
  });

  it("single POST: slot ending after 20:30 → 400", async () => {
    const date = nextDate();
    const ids = await seedEvening(date);

    const res = await bookingRoutes.request("/", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ availability_id: ids.get("20:30") }),
    });
    expect(res.status).toBe(400);
  });
});
