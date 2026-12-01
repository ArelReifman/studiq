import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";

/**
 * Change signal: a content-free Realtime Broadcast that tells other browsers
 * "something changed, refetch what you're showing".
 *
 * Many tables the teacher edits (course topics, per-student locks and exam
 * dates, course assignments, learning resources…) have no Realtime
 * postgres_changes the student can receive. After a teacher write succeeds,
 * the teacher's browser sends this signal; receivers refetch through the API
 * with its normal auth checks. The signal carries no data, so it never
 * exposes anything.
 *
 * Signals are TARGETED so a change reaches only the people it affects
 * (an unrelated student's refetch would also log a phantom
 * lesson.opened / learning_map.opened in analytics):
 *
 *   changes:teacher:<teacherId>  the teacher's own other tabs (every write)
 *   changes:student:<studentId>  one student
 *   changes:course:<courseId>    students with that course active
 *   changes:<teacherId>          all of the teacher's students (fallback for
 *                                unannotated writes; also the only channel
 *                                tabs loaded before targeting listen on)
 *
 * The subscriptions live in use-realtime-sync.ts. Only the teacher registers
 * a send channel here, so notifyChange() is a no-op for students.
 */

export const CHANGE_EVENT = "changed";

/** Who a write affects. Unannotated mutations default to "all". */
export type NotifyTarget =
  | { studentId: string }
  | { courseId: string }
  | "teacher" // affects only the teacher (e.g. creating an empty course)
  | "all"; // affects all of the teacher's students

/**
 * `meta.notify` on a useMutation. "manual" means the mutation's onSuccess
 * calls notifyChange() itself because the target depends on the variables
 * (e.g. which course was deleted), so the global hook must not also send.
 */
export type NotifyMeta = NotifyTarget | "manual";

declare module "@tanstack/react-query" {
  interface Register {
    mutationMeta: { notify?: NotifyMeta };
  }
}

export const teacherTabsChannelName = (teacherId: string) =>
  `changes:teacher:${teacherId}`;
export const allStudentsChannelName = (teacherId: string) =>
  `changes:${teacherId}`;
export const studentChannelName = (studentId: string) =>
  `changes:student:${studentId}`;
export const courseChannelName = (courseId: string) =>
  `changes:course:${courseId}`;

/** The extra channel a target needs on top of the teacher-tabs channel. */
export function targetChannelName(
  target: NotifyTarget,
  teacherId: string
): string | null {
  if (target === "teacher") return null;
  if (target === "all") return allStudentsChannelName(teacherId);
  if ("studentId" in target) return studentChannelName(target.studentId);
  return courseChannelName(target.courseId);
}

let teacherTabsChannel: RealtimeChannel | null = null;
let signalTeacherId: string | null = null;

/** Registered by use-realtime-sync.ts for teachers only. */
export function setTeacherSignal(
  teacherId: string | null,
  channel: RealtimeChannel | null
): void {
  signalTeacherId = teacherId;
  teacherTabsChannel = channel;
}

/** One-off REST broadcast to a channel this browser isn't subscribed to. */
function broadcastOnce(channelName: string): void {
  const channel = supabase.channel(channelName);
  channel
    .httpSend(CHANGE_EVENT, {})
    .catch(() => {
      // Best effort — receivers also catch up on reconnect.
    })
    .finally(() => {
      void supabase.removeChannel(channel);
    });
}

/**
 * Fire-and-forget. Never throws and never returns a promise: it runs inside
 * the global MutationCache onSuccess, where a thrown error or a rejected
 * promise would turn a successful save into a failed one.
 */
export function notifyChange(target: NotifyTarget = "all"): void {
  try {
    const channel = teacherTabsChannel;
    const teacherId = signalTeacherId;
    if (!channel || !teacherId) return;

    // The teacher's other tabs always refresh.
    channel
      .send({ type: "broadcast", event: CHANGE_EVENT, payload: {} })
      .catch(() => {});

    const extra = targetChannelName(target, teacherId);
    if (extra) broadcastOnce(extra);
  } catch {
    // Best effort.
  }
}
