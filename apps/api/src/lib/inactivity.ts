/**
 * Inactivity re-approval.
 *
 * A student who has not used the app for INACTIVITY_LIMIT_DAYS goes back to
 * 'pending' on their next request, and the teacher has to approve them again.
 * Nothing of theirs is touched: their `students` row, lessons and history stay
 * exactly as they were, and approving an existing student never recreates
 * them (see routes/approvals.ts).
 *
 * Called from two places, so both ways back into the app are covered:
 *   - POST /auth/login, so the cookie already says 'pending' and the login
 *     page sends the student straight to /auth/pending;
 *   - authMiddleware, for a student whose browser kept a saved session and
 *     never goes through the login form at all.
 *
 * Only students are checked. Teachers, and students who are already pending
 * or rejected, are returned unchanged.
 *
 * The same "coming back" moment covers a manual lock (POST /students/:id/lock):
 * a locked student is already 'pending', and their first request afterwards
 * stamps reapproval_requested_at and tells the teacher once. That is what
 * makes them appear on the approvals page.
 */
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import { escapeTelegramHtml, notifyTelegramAsync } from "./notify.js";

export const INACTIVITY_LIMIT_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;
const INACTIVITY_LIMIT_MS = INACTIVITY_LIMIT_DAYS * DAY_MS;

/** last_seen_at is rewritten at most this often per student, so an active
 *  student costs one small UPDATE every few hours, not one per request. */
export const LAST_SEEN_WRITE_INTERVAL_MS = 12 * 60 * 60 * 1000;

export type ProfileStatus = "pending" | "approved" | "rejected";

export interface InactivityProfile {
  id: string;
  role: "teacher" | "student";
  status: ProfileStatus;
  last_seen_at: Date | null;
  full_name: string;
  email: string;
  /** Set when the teacher locked the student by hand (with this reason). */
  lock_reason: string | null;
  /** When the student came back after a long break or a lock; null before. */
  reapproval_requested_at: Date | null;
}

/**
 * Returns the status the request should be treated with. Flips a long-idle
 * student to 'pending' (and tells the teacher once), otherwise keeps
 * last_seen_at fresh.
 */
export async function applyInactivityGate(
  profile: InactivityProfile,
  now: Date = new Date()
): Promise<ProfileStatus> {
  if (profile.role !== "student") return profile.status;

  if (profile.status === "pending") {
    // A student locked by hand, trying to come back for the first time since
    // the lock: record it so they show up on the approvals page, and tell the
    // teacher once. Atomic like the 60-day flip below, so two requests at the
    // same moment still send a single message.
    if (profile.lock_reason && !profile.reapproval_requested_at) {
      const stamped = await db
        .update(profiles)
        .set({ reapproval_requested_at: now })
        .where(
          and(
            eq(profiles.id, profile.id),
            eq(profiles.status, "pending"),
            isNotNull(profiles.lock_reason),
            isNull(profiles.reapproval_requested_at)
          )
        )
        .returning({ id: profiles.id });
      if (stamped.length > 0) {
        console.info(`[LOCK] locked student ${profile.id} tried to come back`);
        notifyTelegramAsync(lockedReturnMessage(profile, profile.lock_reason));
      }
    }
    return "pending";
  }

  if (profile.status !== "approved") return profile.status;

  const lastSeen = profile.last_seen_at;

  // Never recorded (approved after the migration, or via an invite link):
  // start the clock now.
  if (!lastSeen) {
    await touchLastSeen(profile.id, now);
    return "approved";
  }

  const idleMs = now.getTime() - lastSeen.getTime();

  if (idleMs > INACTIVITY_LIMIT_MS) {
    // Only flips a row that is still 'approved'. When two requests arrive
    // together, one of them wins and the other updates nothing, so the
    // teacher gets exactly one notification.
    const flipped = await db
      .update(profiles)
      .set({ status: "pending", reapproval_requested_at: now, updated_at: now })
      .where(and(eq(profiles.id, profile.id), eq(profiles.status, "approved")))
      .returning({ id: profiles.id });

    if (flipped.length > 0) {
      const idleDays = Math.floor(idleMs / DAY_MS);
      console.info(
        `[INACTIVITY] student ${profile.id} back after ${idleDays} days, re-approval required`
      );
      notifyTelegramAsync(reapprovalMessage(profile, lastSeen, idleDays));
    }
    return "pending";
  }

  if (idleMs > LAST_SEEN_WRITE_INTERVAL_MS) {
    await touchLastSeen(profile.id, now);
  }
  return "approved";
}

/** Bookkeeping only: a failed write must never block the student's request. */
async function touchLastSeen(userId: string, now: Date): Promise<void> {
  try {
    await db
      .update(profiles)
      .set({ last_seen_at: now })
      .where(eq(profiles.id, userId));
  } catch (err) {
    console.warn(
      `[INACTIVITY] last_seen_at update failed for ${userId}: ${(err as Error).message}`
    );
  }
}

function lockedReturnMessage(profile: InactivityProfile, reason: string): string {
  return (
    `🔒 <b>תלמיד נעול ניסה להיכנס</b>\n\n` +
    `👤 <b>שם:</b> ${escapeTelegramHtml(profile.full_name)}\n` +
    `📧 <b>אימייל:</b> ${escapeTelegramHtml(profile.email)}\n` +
    `📝 <b>סיבת הנעילה:</b> ${escapeTelegramHtml(reason)}\n\n` +
    `👉 כנס ל-Studiq לאשר או להשאיר נעול`
  );
}

function reapprovalMessage(
  profile: InactivityProfile,
  lastSeen: Date,
  idleDays: number
): string {
  const lastSeenDate = lastSeen.toLocaleDateString("he-IL", {
    timeZone: "Asia/Jerusalem",
  });
  return (
    `🔁 <b>סטודנט חזר אחרי הפסקה וממתין לאישור מחדש</b>\n\n` +
    `👤 <b>שם:</b> ${escapeTelegramHtml(profile.full_name)}\n` +
    `📧 <b>אימייל:</b> ${escapeTelegramHtml(profile.email)}\n` +
    `🕒 <b>כניסה אחרונה:</b> ${lastSeenDate} (לפני ${idleDays} ימים)\n\n` +
    `כל המידע שלו נשמר.\n` +
    `👉 כנס ל-Studiq לאשר`
  );
}
