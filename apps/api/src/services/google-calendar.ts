import { db } from "../db/client.js";
import { teacherGoogleTokens, profiles } from "../db/schema.js";
import { and, eq } from "drizzle-orm";
import {
  decryptToken,
  encryptToken,
  hasTokenKey,
  isEncryptedToken,
  TokenDecryptError,
  TokenKeyMissingError,
} from "../lib/token-crypto.js";

async function refreshAccessToken(teacherId: string, refreshToken: string): Promise<string> {
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env["GOOGLE_CLIENT_ID"]!,
      client_secret: process.env["GOOGLE_CLIENT_SECRET"]!,
      refresh_token: refreshToken,
      grant_type: "refresh_token",
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    // invalid_grant = refresh_token revoked / expired / app in Testing mode > 7d.
    // Clear the stored row so /auth/google/status reports connected:false and
    // the UI re-prompts the teacher to reconnect instead of silently failing
    // on every future event creation.
    if (body.includes("invalid_grant")) {
      await db
        .delete(teacherGoogleTokens)
        .where(eq(teacherGoogleTokens.teacher_id, teacherId));
      console.error(`[GoogleCalendar] Google refresh token invalidated for teacher_id=${teacherId}`);
    }
    throw new Error(`Google token refresh failed: ${body}`);
  }

  const data = (await res.json()) as { access_token: string; expires_in: number };
  const expiresAt = new Date(Date.now() + data.expires_in * 1000);

  await db
    .update(teacherGoogleTokens)
    .set({ access_token: encryptToken(data.access_token), expires_at: expiresAt, updated_at: new Date() })
    .where(eq(teacherGoogleTokens.teacher_id, teacherId));

  return data.access_token;
}

/** Refresh this long before Google's stated expiry so a token never dies mid-request. */
const EXPIRY_SKEW_MS = 60_000;

/**
 * Returns the access token for a teacher, refreshing it if it is expired or
 * about to expire (or unconditionally when `forceRefresh`). Null if no token.
 */
async function getAccessToken(
  teacherId: string,
  forceRefresh = false
): Promise<string | null> {
  const [tokens] = await db
    .select()
    .from(teacherGoogleTokens)
    .where(eq(teacherGoogleTokens.teacher_id, teacherId))
    .limit(1);

  if (!tokens) return null;

  let accessToken: string;
  let refreshToken: string;
  try {
    accessToken = decryptToken(tokens.access_token);
    refreshToken = decryptToken(tokens.refresh_token);
  } catch (err) {
    if (err instanceof TokenKeyMissingError) {
      // A setup problem, and a recoverable one: keep the connection so it
      // works again as soon as the key is back. Until then, skip Google.
      console.error(`[GoogleCalendar] ${err.message} (teacher_id=${teacherId})`);
      return null;
    }
    if (err instanceof TokenDecryptError) {
      // These tokens can never be read with this key. Same as Google revoking
      // access: clear the row so the teacher is asked to reconnect.
      await db.delete(teacherGoogleTokens).where(eq(teacherGoogleTokens.teacher_id, teacherId));
      console.error(`[GoogleCalendar] ${err.message}; cleared the connection (teacher_id=${teacherId})`);
      return null;
    }
    throw err;
  }

  await encryptLegacyRow(teacherId, tokens, accessToken, refreshToken);

  if (forceRefresh || new Date(tokens.expires_at).getTime() - EXPIRY_SKEW_MS <= Date.now()) {
    return refreshAccessToken(teacherId, refreshToken);
  }
  return accessToken;
}

/**
 * A connection saved before encryption existed is re-saved encrypted on first
 * use, so nobody has to reconnect. Only if the row still holds the exact
 * values just read: a refresh that wrote a newer token meanwhile wins, and
 * the next read upgrades what is left. Best effort: a failure here must never
 * stop the calendar call, it just tries again next time.
 */
async function encryptLegacyRow(
  teacherId: string,
  stored: { access_token: string; refresh_token: string },
  accessToken: string,
  refreshToken: string
): Promise<void> {
  if (!hasTokenKey()) return;
  if (isEncryptedToken(stored.access_token) && isEncryptedToken(stored.refresh_token)) return;
  try {
    await db
      .update(teacherGoogleTokens)
      .set({ access_token: encryptToken(accessToken), refresh_token: encryptToken(refreshToken) })
      .where(
        and(
          eq(teacherGoogleTokens.teacher_id, teacherId),
          eq(teacherGoogleTokens.access_token, stored.access_token),
          eq(teacherGoogleTokens.refresh_token, stored.refresh_token)
        )
      );
  } catch (err) {
    console.error(`[GoogleCalendar] Could not encrypt a stored token yet (teacher_id=${teacherId}):`, err);
  }
}

/**
 * fetch() against the Google Calendar API with the teacher's token. If Google
 * answers 401 (token revoked early, clock skew, …) it forces one refresh and
 * retries once. Returns null when the teacher has no Google connection.
 */
async function googleFetch(
  teacherId: string,
  url: string,
  init: RequestInit = {}
): Promise<Response | null> {
  const send = (token: string) =>
    fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` },
    });

  const accessToken = await getAccessToken(teacherId);
  if (!accessToken) return null;

  const res = await send(accessToken);
  if (res.status !== 401) return res;

  const fresh = await getAccessToken(teacherId, true);
  if (!fresh) return res;
  return send(fresh);
}

/**
 * Builds the Google Calendar event title and description.
 *
 * Google Calendar uses ONE shared event — both teacher and student see the same title.
 * There is no API to set a different title per side (organizer vs attendee).
 *
 * Title format (with fallbacks):
 *   course + student  → "שיעור פרטי - {courseName} - {studentName}"
 *   course only       → "שיעור פרטי - {courseName}"
 *   student only      → "שיעור פרטי - {studentName}"
 *   neither           → "שיעור פרטי"
 *
 * Description:
 *   סטודנט: {studentName}
 *   מורה: {teacherFirstName}
 *   קורס: {courseName}
 *   זמן שיעור: {startTime}–{endTime}
 */
function buildEventContent(opts: {
  studentName: string;
  teacherName: string;
  courseName: string;
  startTime: string;
  endTime: string;
}): { summary: string; description: string } {
  const { studentName, teacherName, courseName, startTime, endTime } = opts;
  const teacherFirst = teacherName.split(" ")[0] ?? teacherName;

  // Title: "שיעור פרטי - {course} - {student}" with graceful fallbacks
  const hasCourse = !!courseName;
  const hasStudent = !!studentName;
  let summary = "שיעור פרטי";
  if (hasCourse && hasStudent) summary = `שיעור פרטי - ${courseName} - ${studentName}`;
  else if (hasCourse) summary = `שיעור פרטי - ${courseName}`;
  else if (hasStudent) summary = `שיעור פרטי - ${studentName}`;

  // Description: structured block visible in the event details
  const descLines: string[] = [];
  if (hasStudent) descLines.push(`סטודנט: ${studentName}`);
  descLines.push(`מורה: ${teacherFirst}`);
  if (hasCourse) descLines.push(`קורס: ${courseName}`);
  descLines.push(`זמן שיעור: ${startTime}–${endTime}`);

  return { summary, description: descLines.join("\n") };
}

export async function createCalendarEvent(booking: {
  date: string;
  start_time: string;
  end_time: string;
  student_id: string;
  teacher_id: string;
  /** Course name from students.primary_course_id → courses.name. Fallback: "שיעור פרטי". */
  course_name?: string;
  /** Teacher's full_name for the student-facing description line. */
  teacher_name?: string;
}): Promise<string | null> {
  const [studentProfile] = await db
    .select({ email: profiles.email, full_name: profiles.full_name })
    .from(profiles)
    .where(eq(profiles.id, booking.student_id))
    .limit(1);

  if (!studentProfile) return null;

  const courseName = booking.course_name ?? "";
  const teacherName = booking.teacher_name ?? "";
  const { summary, description } = buildEventContent({
    studentName: studentProfile.full_name,
    teacherName,
    courseName,
    startTime: booking.start_time,
    endTime: booking.end_time,
  });

  const event = {
    summary,
    description,
    start: { dateTime: `${booking.date}T${booking.start_time}:00`, timeZone: "Asia/Jerusalem" },
    end: { dateTime: `${booking.date}T${booking.end_time}:00`, timeZone: "Asia/Jerusalem" },
    attendees: [{ email: studentProfile.email }],
    reminders: { useDefault: true },
    guestsCanSeeOtherGuests: false,
    colorId: "2", // Sage
  };

  const res = await googleFetch(
    booking.teacher_id,
    "https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    }
  );
  if (!res) return null;

  if (!res.ok) {
    console.error("[GoogleCalendar] Failed to create event:", await res.text());
    return null;
  }

  const data = (await res.json()) as { id: string };
  return data.id ?? null;
}

/**
 * Updates an existing Google Calendar event's title, description, and time span.
 * Used for backfilling existing approved bookings with the new title format,
 * and for merging split events into a single span.
 */
export async function updateCalendarEvent(
  teacherId: string,
  gcalEventId: string,
  patch: {
    summary: string;
    description: string;
    date: string;
    start_time: string;
    end_time: string;
  }
): Promise<boolean> {
  const res = await googleFetch(
    teacherId,
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${gcalEventId}?sendUpdates=all`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        summary: patch.summary,
        description: patch.description,
        start: { dateTime: `${patch.date}T${patch.start_time}:00`, timeZone: "Asia/Jerusalem" },
        end: { dateTime: `${patch.date}T${patch.end_time}:00`, timeZone: "Asia/Jerusalem" },
      }),
    }
  );
  if (!res) return false;

  if (!res.ok && res.status !== 404 && res.status !== 410) {
    console.error(`[GoogleCalendar] Failed to update event ${gcalEventId}:`, await res.text());
    return false;
  }
  return true;
}

export async function deleteCalendarEvent(
  teacherId: string,
  gcalEventId: string
): Promise<void> {
  // sendUpdates=all → Google emails the student a cancellation notice and
  // removes the event from their calendar if they had accepted the invite.
  const res = await googleFetch(
    teacherId,
    `https://www.googleapis.com/calendar/v3/calendars/primary/events/${gcalEventId}?sendUpdates=all`,
    { method: "DELETE" }
  );
  if (!res) return;

  if (!res.ok && res.status !== 404 && res.status !== 410) {
    console.error("[GoogleCalendar] Failed to delete event:", await res.text());
  }
}
