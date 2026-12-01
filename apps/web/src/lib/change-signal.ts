import type { RealtimeChannel } from "@supabase/supabase-js";

/**
 * Change signal: a content-free Realtime Broadcast on `changes:<teacherId>`.
 *
 * Many tables the teacher edits (course topics, per-student locks and exam
 * dates, course assignments, learning resources…) have no Realtime
 * postgres_changes the student can receive. Instead, after a teacher write
 * succeeds, the teacher's browser broadcasts "something changed". Every other
 * subscriber (the teacher's students and the teacher's other tabs) then
 * refetches whatever it is showing, through the API and its normal auth
 * checks. The signal carries no data, so it never exposes anything.
 *
 * The subscription lives in use-realtime-sync.ts. Only the teacher registers
 * a channel here, so notifyChange() is a no-op for students.
 */

export const CHANGE_EVENT = "changed";

export function changeChannelName(teacherId: string): string {
  return `changes:${teacherId}`;
}

let sendChannel: RealtimeChannel | null = null;

export function setChangeSendChannel(channel: RealtimeChannel | null): void {
  sendChannel = channel;
}

/**
 * Fire-and-forget. Never throws and never returns a promise: it runs inside
 * the global MutationCache onSuccess, where a thrown error or a rejected
 * promise would turn a successful save into a failed one.
 */
export function notifyChange(): void {
  try {
    const channel = sendChannel;
    if (!channel) return;
    channel
      .send({ type: "broadcast", event: CHANGE_EVENT, payload: {} })
      .catch(() => {
        // Best effort — the other side catches up on reconnect.
      });
  } catch {
    // Best effort.
  }
}
