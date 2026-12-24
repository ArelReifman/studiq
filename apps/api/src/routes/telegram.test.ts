/**
 * The ✅ / ❌ buttons under "New lesson request", end to end through the whole
 * app mounted under /api exactly as production serves it.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { inArray } from "drizzle-orm";

const ctx = vi.hoisted(() => ({
  callTelegram: vi.fn(async (_method: string, _payload: Record<string, unknown>) => true),
  sync: vi.fn(async () => undefined),
}));

vi.mock("../db/client.js", async () => {
  const mod = await import("../test/pglite-db.js");
  return { db: mod.testDb };
});

vi.mock("../lib/notify.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/notify.js")>()),
  notifyTelegram: async () => {},
  notifyTelegramAsync: () => {},
  callTelegram: ctx.callTelegram,
}));

vi.mock("../services/calendar-sync-worker.js", () => ({
  syncBookingsByIds: ctx.sync,
  runCalendarSyncBatch: vi.fn(),
}));

import { initTestDb, testDb } from "../test/pglite-db.js";
import { createApp } from "../app.js";
import { profiles, teachers, students, courses, lessonBookings } from "../db/schema.js";
import { lessonRequestButtons, parseLessonAction } from "../lib/telegram-actions.js";

const app = createApp("/api");
const SECRET = "test-webhook-secret";
const CHAT = "424242";
const TEACHER = "cccccccc-0000-4000-8000-000000000001";
const STUDENT = "cccccccc-0000-4000-8000-000000000002";
const COURSE_A = "cccccccc-0000-4000-8000-0000000000a1";
const COURSE_B = "cccccccc-0000-4000-8000-0000000000b1";

let day = 0;
const nextDate = () => `2099-04-${String(++day).padStart(2, "0")}`;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Contiguous 30-min pending rows from `startMin`. Returns their ids. */
async function seedRequest(date: string, startMin: number, parts: number, courseId: string | null = null) {
  const ids: string[] = [];
  for (let i = 0; i < parts; i++) {
    const id = randomUUID();
    await testDb.insert(lessonBookings).values({
      id,
      student_id: STUDENT,
      teacher_id: TEACHER,
      date,
      start_time: hhmm(startMin + i * 30),
      end_time: hhmm(startMin + i * 30 + 30),
      status: "pending",
      course_id: courseId,
    });
    ids.push(id);
  }
  return ids;
}

const statuses = async (ids: string[]) =>
  (await testDb.select().from(lessonBookings).where(inArray(lessonBookings.id, ids))).map((r) => r.status);

function press(data: string, opts: { secret?: string | null; chat?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.secret !== null) headers["X-Telegram-Bot-Api-Secret-Token"] = opts.secret ?? SECRET;
  return app.request("/api/telegram/webhook", {
    method: "POST",
    headers,
    body: JSON.stringify({
      update_id: 1,
      callback_query: {
        id: "cq-1",
        data,
        message: { message_id: 77, chat: { id: Number(opts.chat ?? CHAT) }, text: "📅 New lesson request\nDana" },
      },
    }),
  });
}

/** What the teacher sees in Telegram after the press. */
const shown = () => {
  const edit = ctx.callTelegram.mock.calls.find(([m]) => m === "editMessageText");
  return edit ? String(edit[1]["text"]) : null;
};

beforeAll(async () => {
  await initTestDb();
  await testDb.insert(profiles).values([
    { id: TEACHER, role: "teacher", full_name: "T", email: "t-tg@test.dev" },
    { id: STUDENT, role: "student", full_name: "Dana", email: "s-tg@test.dev" },
  ]);
  await testDb.insert(teachers).values({ id: TEACHER });
  await testDb.insert(courses).values([
    { id: COURSE_A, teacher_id: TEACHER, name: "A" },
    { id: COURSE_B, teacher_id: TEACHER, name: "B" },
  ]);
  await testDb.insert(students).values({ id: STUDENT, teacher_id: TEACHER });
});

beforeEach(() => {
  process.env["TELEGRAM_WEBHOOK_SECRET"] = SECRET;
  process.env["TELEGRAM_CHAT_ID"] = CHAT;
  ctx.callTelegram.mockClear();
  ctx.sync.mockClear();
});

afterEach(() => {
  delete process.env["TELEGRAM_WEBHOOK_SECRET"];
  delete process.env["TELEGRAM_CHAT_ID"];
});

describe("who may press", () => {
  it("refuses everything while the secret is not configured", async () => {
    delete process.env["TELEGRAM_WEBHOOK_SECRET"];
    const ids = await seedRequest(nextDate(), 600, 2);

    const res = await press(`a:${ids[0]}`);

    expect(res.status).toBe(503);
    expect(await statuses(ids)).toEqual(["pending", "pending"]);
  });

  it("no secret header → 401, nothing changes", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);

    const res = await press(`a:${ids[0]}`, { secret: null });

    expect(res.status).toBe(401);
    expect(await statuses(ids)).toEqual(["pending", "pending"]);
    expect(ctx.callTelegram).not.toHaveBeenCalled();
  });

  it("wrong secret → 401, nothing changes", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);

    const res = await press(`a:${ids[0]}`, { secret: "guess" });

    expect(res.status).toBe(401);
    expect(await statuses(ids)).toEqual(["pending", "pending"]);
  });

  it("a press from another chat is ignored", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);

    const res = await press(`a:${ids[0]}`, { chat: "999" });

    expect(res.status).toBe(200);
    expect(await statuses(ids)).toEqual(["pending", "pending"]);
    expect(ctx.callTelegram).not.toHaveBeenCalled();
  });

  it("an update that is not a button press is acknowledged and ignored", async () => {
    const res = await app.request("/api/telegram/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": SECRET },
      body: JSON.stringify({ update_id: 2, message: { text: "hi", chat: { id: Number(CHAT) } } }),
    });

    expect(res.status).toBe(200);
    expect(ctx.callTelegram).not.toHaveBeenCalled();
  });
});

describe("approve and reject", () => {
  it("✅ approves every part of the lesson and queues the calendar event", async () => {
    const ids = await seedRequest(nextDate(), 1020, 3);

    const res = await press(`a:${ids[0]}`);

    expect(res.status).toBe(200);
    expect(await statuses(ids)).toEqual(["approved", "approved", "approved"]);
    expect(ctx.sync).toHaveBeenCalledWith(expect.arrayContaining(ids));
    expect((ctx.sync.mock.calls[0] as unknown as [string[]])[0]).toHaveLength(3);
    expect(shown()).toContain("✅ אושר");
    expect(ctx.callTelegram).toHaveBeenCalledWith("answerCallbackQuery", { callback_query_id: "cq-1", text: "✅ אושר" });
    // The edit carries no reply_markup, so the buttons disappear.
    const edit = ctx.callTelegram.mock.calls.find(([m]) => m === "editMessageText")!;
    expect(edit[1]).not.toHaveProperty("reply_markup");
  });

  it("❌ rejects every part, with no calendar work", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);

    await press(`r:${ids[0]}`);

    expect(await statuses(ids)).toEqual(["rejected", "rejected"]);
    expect(ctx.sync).not.toHaveBeenCalled();
    expect(shown()).toContain("❌ נדחה");
  });

  it("a second press says 'already handled' and changes nothing", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);
    await press(`a:${ids[0]}`);
    ctx.callTelegram.mockClear();

    await press(`r:${ids[0]}`);

    expect(await statuses(ids)).toEqual(["approved", "approved"]);
    expect(shown()).toContain("כבר טופל");
  });

  it("a request already handled on the screen says 'already handled'", async () => {
    const ids = await seedRequest(nextDate(), 600, 2);
    await testDb.update(lessonBookings).set({ status: "rejected" }).where(inArray(lessonBookings.id, ids));

    await press(`a:${ids[0]}`);

    expect(await statuses(ids)).toEqual(["rejected", "rejected"]);
    expect(shown()).toContain("כבר טופל");
  });

  it("malformed button data changes nothing", async () => {
    const ids = await seedRequest(nextDate(), 600, 1);

    await press("a:not-a-uuid");
    await press(`x:${ids[0]}`);

    expect(await statuses(ids)).toEqual(["pending"]);
  });
});

describe("finding the whole lesson from one id (same rule as the approvals screen)", () => {
  it("a press on any part finds all of them", async () => {
    const ids = await seedRequest(nextDate(), 600, 3);

    await press(`a:${ids[1]}`);

    expect(await statuses(ids)).toEqual(["approved", "approved", "approved"]);
  });

  it("back-to-back requests in different courses stay separate", async () => {
    const date = nextDate();
    const math = await seedRequest(date, 600, 2, COURSE_A);
    const algebra = await seedRequest(date, 660, 2, COURSE_B);

    await press(`a:${math[0]}`);

    expect(await statuses(math)).toEqual(["approved", "approved"]);
    expect(await statuses(algebra)).toEqual(["pending", "pending"]);
  });

  it("a gap between two requests keeps them separate", async () => {
    const date = nextDate();
    const morning = await seedRequest(date, 600, 2);
    const evening = await seedRequest(date, 1080, 2);

    await press(`r:${evening[0]}`);

    expect(await statuses(morning)).toEqual(["pending", "pending"]);
    expect(await statuses(evening)).toEqual(["rejected", "rejected"]);
  });
});

describe("button data", () => {
  it("round-trips and fits Telegram's 64-byte limit", () => {
    const id = randomUUID();
    const [approve, reject] = lessonRequestButtons(id)[0]!;

    expect(Buffer.byteLength(approve!.callback_data)).toBeLessThanOrEqual(64);
    expect(parseLessonAction(approve!.callback_data)).toEqual({ action: "approved", bookingId: id });
    expect(parseLessonAction(reject!.callback_data)).toEqual({ action: "rejected", bookingId: id });
    expect(parseLessonAction(undefined)).toBeNull();
  });
});
