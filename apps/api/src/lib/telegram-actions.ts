/**
 * The ✅ / ❌ buttons under a "New lesson request" Telegram message.
 *
 * Each button carries the id of the lesson's first 30-min row. Telegram caps
 * callback data at 64 bytes, so one uuid fits and the whole id list does not;
 * the webhook finds the lesson's other rows again from that one id.
 */

export type InlineKeyboard = Array<Array<{ text: string; callback_data: string }>>;

export type LessonAction = { action: "approved" | "rejected"; bookingId: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Approve / reject buttons for the lesson whose first row is `headBookingId`. */
export function lessonRequestButtons(headBookingId: string): InlineKeyboard {
  return [
    [
      { text: "✅ אשר", callback_data: `a:${headBookingId}` },
      { text: "❌ דחה", callback_data: `r:${headBookingId}` },
    ],
  ];
}

/** Reads a button press back. Anything else (old, forged, malformed) → null. */
export function parseLessonAction(data: unknown): LessonAction | null {
  if (typeof data !== "string") return null;
  const m = /^([ar]):(.+)$/.exec(data);
  if (!m || !UUID.test(m[2]!)) return null;
  return { action: m[1] === "a" ? "approved" : "rejected", bookingId: m[2]! };
}
