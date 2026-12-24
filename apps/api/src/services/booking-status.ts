/**
 * Approve / reject / cancel a whole lesson (every 30-min row of it) at once.
 *
 * The single place this decision is made. PATCH /bookings/batch-status (the
 * approvals screen) calls it, and so will the Telegram buttons, so the two can
 * never drift apart. Moved here unchanged from the route.
 *
 * On approval: marks the rows for calendar sync and starts it in the background
 * (ONE Google Calendar event for the whole lesson).
 * On cancellation: deletes the shared calendar event and sends ONE Telegram ping.
 */
import { eq, and, inArray } from "drizzle-orm";
import { waitUntil } from "@vercel/functions";
import { db } from "../db/client.js";
import { lessonBookings, profiles } from "../db/schema.js";
import { notifyTelegramAsync, escapeTelegramHtml } from "../lib/notify.js";
import { resolveCourseName } from "../lib/course-resolver.js";
import { timeToMin, formatDurationMin } from "../lib/booking-time.js";
import { deleteCalendarEvent } from "./google-calendar.js";
import { syncBookingsByIds } from "./calendar-sync-worker.js";

export type GroupStatus = "approved" | "rejected" | "cancelled";

export type SetGroupStatusResult =
  | { ok: true; rows: (typeof lessonBookings.$inferSelect)[] }
  /** Some id is missing or belongs to another teacher. */
  | { ok: false; reason: "not_found" }
  /** Some row is not in a state this change can move it from (already handled). */
  | { ok: false; reason: "not_transitionable" };

export async function setGroupStatus(
  teacherId: string,
  ids: string[],
  status: GroupStatus,
  note?: string
): Promise<SetGroupStatusResult> {
  const bookings = await db
    .select()
    .from(lessonBookings)
    .where(
      and(
        inArray(lessonBookings.id, ids),
        eq(lessonBookings.teacher_id, teacherId)
      )
    );

  if (bookings.length !== ids.length) {
    return { ok: false, reason: "not_found" };
  }

  const allowedFromStatuses: ("pending" | "approved" | "cancel_requested")[] =
    status === "cancelled"
      ? ["pending", "approved", "cancel_requested"]
      : status === "approved"
        ? ["pending", "cancel_requested"]
        : ["pending"];

  const allTransitionable = bookings.every((b) =>
    (allowedFromStatuses as string[]).includes(b.status)
  );
  if (!allTransitionable) {
    return { ok: false, reason: "not_transitionable" };
  }

  const updated = await db
    .update(lessonBookings)
    .set({
      status,
      teacher_note: note ?? null,
      updated_at: new Date(),
      // Only when approving — mark the rows for background GCal sync
      // so the worker picks them up. For 'rejected' / 'cancelled' the
      // column keeps its prior value (no spread, no behavior change).
      ...(status === "approved"
        ? {
            calendar_sync_status: "pending" as const,
            calendar_sync_error: null,
            calendar_next_retry_at: null,
          }
        : {}),
    })
    .where(inArray(lessonBookings.id, ids))
    .returning();

  const sorted = [...updated].sort((a, b) =>
    a.start_time.localeCompare(b.start_time)
  );

  if (status === "approved") {
    // Calendar sync runs in background — the rows above were marked
    // `calendar_sync_status='pending'` in the same UPDATE, and the
    // worker opens a transaction, locks the group with SELECT … FOR
    // UPDATE, calls createCalendarEvent ONCE for the full span, and
    // writes the same gcal_event_id to every row. The daily Vercel
    // Cron is only a safety net.
    try {
      waitUntil(
        syncBookingsByIds(ids).catch((err) => {
          console.error(
            "[batch-status approve] background calendar sync failed:",
            err
          );
        })
      );
    } catch {
      // Outside Vercel runtime (local dev / tests): the promise above
      // is already fire-and-forget with .catch(), so it runs to
      // completion in the Node process without crashing.
    }
  }

  if (status === "cancelled") {
    const gcalId = updated.find((b) => b.gcal_event_id)?.gcal_event_id;
    if (gcalId) {
      void deleteCalendarEvent(teacherId, gcalId);
    }

    void (async () => {
      try {
        const studentId = sorted[0]!.student_id;
        const [studentRow] = await db
          .select({ name: profiles.full_name })
          .from(profiles)
          .where(eq(profiles.id, studentId))
          .limit(1);
        const studentName = studentRow?.name ?? "Student";
        const totalMin =
          timeToMin(sorted[sorted.length - 1]!.end_time) -
          timeToMin(sorted[0]!.start_time);
        const courseName = await resolveCourseName(sorted[0]?.course_id, studentId);
        const courseTag  = courseName ? ` · ${escapeTelegramHtml(courseName)}` : "";
        notifyTelegramAsync(
          `🚫 <b>Lesson cancelled by you</b>\n${escapeTelegramHtml(studentName)} · ${sorted[0]!.date} · ${sorted[0]!.start_time}–${sorted[sorted.length - 1]!.end_time} · ${formatDurationMin(totalMin)}${courseTag}`
        );
      } catch (err) {
        console.error("[batch-status cancel] Telegram notification threw:", (err as Error).message);
      }
    })();
  }

  return { ok: true, rows: updated };
}

/**
 * A waiting lesson, found from the id of any one of its rows (the Telegram
 * button carries only one). Uses the approvals screen's grouping rule
 * (groupConsecutiveBookings in the web app): same student, same day, same
 * status, same course, same calendar event, and each row starting where the
 * previous one ends.
 * Returns null when that row no longer waits for an answer.
 */
export async function findPendingLesson(
  bookingId: string
): Promise<{ teacherId: string; ids: string[] } | null> {
  const [row] = await db
    .select()
    .from(lessonBookings)
    .where(eq(lessonBookings.id, bookingId))
    .limit(1);
  if (!row || row.status !== "pending") return null;

  const sameDay = await db
    .select({
      id: lessonBookings.id,
      start_time: lessonBookings.start_time,
      end_time: lessonBookings.end_time,
      course_id: lessonBookings.course_id,
      gcal_event_id: lessonBookings.gcal_event_id,
    })
    .from(lessonBookings)
    .where(
      and(
        eq(lessonBookings.teacher_id, row.teacher_id),
        eq(lessonBookings.student_id, row.student_id),
        eq(lessonBookings.date, row.date),
        eq(lessonBookings.status, "pending")
      )
    );
  const sorted = sameDay
    .filter(
      (r) =>
        (r.course_id ?? null) === (row.course_id ?? null) &&
        (r.gcal_event_id ?? null) === (row.gcal_event_id ?? null)
    )
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  let lo = sorted.findIndex((r) => r.id === bookingId);
  if (lo < 0) return null;
  let hi = lo;
  while (lo > 0 && sorted[lo - 1]!.end_time === sorted[lo]!.start_time) lo--;
  while (hi < sorted.length - 1 && sorted[hi]!.end_time === sorted[hi + 1]!.start_time) hi++;

  return { teacherId: row.teacher_id, ids: sorted.slice(lo, hi + 1).map((r) => r.id) };
}
