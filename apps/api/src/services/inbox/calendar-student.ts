/**
 * "שיעור מהאייפד": who was the lesson with, by the teacher's own calendar.
 *
 * Sharing from the iPad no longer shows a student list on a screen the student
 * may be watching. Instead the server looks at today's approved bookings:
 * a lesson running now, or one that ended a little while ago. When the
 * calendar can't tell (no lesson, or one just ended while another is already
 * running), the file waits on the pending page with "בחר תלמיד".
 *
 * A lesson is stored as several contiguous booking rows, so rows of the same
 * student that touch are merged into one block first.
 */
import { and, eq } from "drizzle-orm";
import { db } from "../../db/client.js";
import { lessonBookings } from "../../db/schema.js";

/** A lesson counts as "now" from this many minutes before it starts. */
const EARLY_MIN = 10;
/** A lesson that ended this recently still counts (the teacher shares after it). */
const AFTER_END_MIN = 180;
/** If another lesson ended this recently while one is running, don't guess. */
const HANDOVER_MIN = 20;

export interface Block {
  studentId: string;
  courseId: string | null;
  start: number; // minutes since midnight, Israel time
  end: number;
}

export type CalendarPick =
  | { kind: "found"; studentId: string; courseId: string | null }
  /** The students the calendar couldn't choose between (e.g. back-to-back lessons). */
  | { kind: "ambiguous"; studentIds: string[] }
  | { kind: "none" };

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Merges touching rows of the same student into lesson blocks. Pure. */
export function mergeBlocks(
  rows: Array<{ studentId: string; courseId: string | null; start: string; end: string }>
): Block[] {
  const sorted = rows
    .map((r) => ({ studentId: r.studentId, courseId: r.courseId, start: toMin(r.start), end: toMin(r.end) }))
    .sort((a, b) => a.start - b.start);
  const out: Block[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && last.studentId === r.studentId && r.start <= last.end) {
      last.end = Math.max(last.end, r.end);
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** Decides from today's lesson blocks. Pure, so it is tested without a clock. */
export function pickFromBlocks(blocks: Block[], nowMin: number): CalendarPick {
  const running = blocks.filter((b) => nowMin >= b.start - EARLY_MIN && nowMin <= b.end);
  const ended = blocks
    .filter((b) => nowMin > b.end && nowMin - b.end <= AFTER_END_MIN)
    .sort((a, b) => b.end - a.end);
  const students = (bs: Block[]) => new Set(bs.map((b) => b.studentId));

  if (students(running).size > 1) return { kind: "ambiguous", studentIds: [...students(running)] };
  if (running.length) {
    const cur = running[0]!;
    const justEnded = ended.find((b) => b.studentId !== cur.studentId && nowMin - b.end <= HANDOVER_MIN);
    if (justEnded) return { kind: "ambiguous", studentIds: [cur.studentId, justEnded.studentId] };
    return { kind: "found", studentId: cur.studentId, courseId: cur.courseId };
  }
  const last = ended[0];
  if (!last) return { kind: "none" };
  const tie = ended.find((b) => b.studentId !== last.studentId && b.end === last.end);
  if (tie) return { kind: "ambiguous", studentIds: [last.studentId, tie.studentId] };
  return { kind: "found", studentId: last.studentId, courseId: last.courseId };
}

/** Today's date and minutes since midnight in Israel. */
export function israelNow(now: Date): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Jerusalem",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const v = (t: string) => parts.find((p) => p.type === t)?.value ?? "0";
  return { date: `${v("year")}-${v("month")}-${v("day")}`, minutes: Number(v("hour")) * 60 + Number(v("minute")) };
}

/** Who the teacher's lesson is (or just was) with, from today's approved bookings. */
export async function studentFromCalendar(teacherId: string, now: Date = new Date()): Promise<CalendarPick> {
  const { date, minutes } = israelNow(now);
  const rows = await db
    .select({
      studentId: lessonBookings.student_id,
      courseId: lessonBookings.course_id,
      start: lessonBookings.start_time,
      end: lessonBookings.end_time,
    })
    .from(lessonBookings)
    .where(
      and(
        eq(lessonBookings.teacher_id, teacherId),
        eq(lessonBookings.date, date),
        eq(lessonBookings.status, "approved")
      )
    );
  return pickFromBlocks(mergeBlocks(rows), minutes);
}
