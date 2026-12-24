/**
 * Telegram webhook: the ✅ / ❌ buttons under "New lesson request".
 *
 * Telegram POSTs every button press here, with the secret given to setWebhook
 * in the X-Telegram-Bot-Api-Secret-Token header. A press is acted on only when
 * that secret matches TELEGRAM_WEBHOOK_SECRET and it came from the teacher's
 * own chat (TELEGRAM_CHAT_ID). It then runs setGroupStatus, the same function
 * the approvals screen uses, so the rules are identical; the screen stays the
 * main way in and keeps working whether or not this webhook is connected.
 *
 * Answers 200 to anything Telegram sends once the secret checks out, so
 * Telegram never retries a press in a loop.
 */
import { Hono } from "hono";
import { safeEqual } from "../lib/safe-equal.js";
import { callTelegram } from "../lib/notify.js";
import { parseLessonAction } from "../lib/telegram-actions.js";
import { findPendingLesson, setGroupStatus } from "../services/booking-status.js";

interface CallbackQuery {
  id: string;
  data?: string;
  message?: { message_id: number; chat: { id: number | string }; text?: string };
}

const DONE_TEXT = { approved: "✅ אושר", rejected: "❌ נדחה" } as const;
const ALREADY_HANDLED = "כבר טופל";
const FAILED = "⚠️ לא הצליח, אשר מהמסך";

export const telegramRoutes = new Hono().post("/webhook", async (c) => {
  const expected = process.env["TELEGRAM_WEBHOOK_SECRET"];
  if (!expected) {
    // Same fail-closed stance as the cron routes.
    console.error("[telegram] TELEGRAM_WEBHOOK_SECRET is not set — refusing all requests");
    return c.json({ error: "Telegram webhook not configured" }, 503);
  }
  if (!safeEqual(c.req.header("x-telegram-bot-api-secret-token") ?? "", expected)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const update = (await c.req.json().catch(() => null)) as { callback_query?: CallbackQuery } | null;
  const cq = update?.callback_query;
  if (!cq?.message) return c.json({ ok: true }); // not a button press: nothing to do

  const chatId = process.env["TELEGRAM_CHAT_ID"];
  if (!chatId || String(cq.message.chat.id) !== chatId) {
    console.warn("[telegram] button press from an unknown chat ignored");
    return c.json({ ok: true });
  }

  const press = parseLessonAction(cq.data);
  let outcome: string = ALREADY_HANDLED;
  if (press) {
    try {
      const lesson = await findPendingLesson(press.bookingId);
      if (lesson) {
        const result = await setGroupStatus(lesson.teacherId, lesson.ids, press.action);
        if (result.ok) outcome = DONE_TEXT[press.action];
      }
    } catch (err) {
      // Nothing changed for sure only if the update itself failed; either
      // way the screen shows the truth, so send the teacher there.
      console.error("[telegram] button press failed:", (err as Error).message);
      outcome = FAILED;
    }
  }

  // Close the press in Telegram and swap the buttons for the outcome.
  await callTelegram("answerCallbackQuery", { callback_query_id: cq.id, text: outcome });
  await callTelegram("editMessageText", {
    chat_id: cq.message.chat.id,
    message_id: cq.message.message_id,
    text: `${cq.message.text ?? ""}\n\n${outcome}`.trim(),
  });

  return c.json({ ok: true });
});
