"use client";

import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, X, Mail, Clock, MessageSquare, CalendarClock, UserPlus, AlertTriangle, BookOpen, RotateCcw, Lock } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { groupConsecutiveBookings, formatDurationI18n } from "@/lib/booking-grouping";

interface PendingProfile {
  id: string;
  email: string;
  full_name: string;
  signup_note: string | null;
  signup_course_id: string | null;
  signup_course_name: string | null;
  created_at: string;
  /** Set when an existing student was sent back to pending after a long
   *  break (apps/api/src/lib/inactivity.ts), rather than a new signup. */
  reapproval_requested_at?: string | null;
  /** When that student last used the app. */
  last_seen_at?: string | null;
  /** Set when the teacher locked the student by hand; their message. */
  lock_reason?: string | null;
  /** The course a locked student asked to join, if any. */
  requested_course_name?: string | null;
  /** True when they had that course before ("repeat a course"). */
  requested_course_repeat?: boolean | null;
  /** When the locked student sent that request. */
  course_requested_at?: string | null;
}

interface PendingBooking {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  status: string;
  student_note: string | null;
  student_name: string;
  student_id: string;
  created_at: string;
  /** Course associated with this lesson. Null for legacy lessons. */
  course_id?: string | null;
  /** Resolved course name. Null for legacy lessons. */
  course_name?: string | null;
  /** GCal event id — needed so groupConsecutiveBookings splits distinct lessons. */
  gcal_event_id?: string | null;
}

function formatBookingDate(d: string): string {
  return new Date(d + "T00:00:00").toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

export default function ApprovalsPage() {
  const t = useT();
  const qc = useQueryClient();

  // Per-row UI state
  const [actionState, setActionState] = useState<Record<string, "approve" | "reject" | undefined>>({});
  const [rowInputs, setRowInputs] = useState<Record<string, { grade_level?: string; notes?: string }>>({});
  const [rejectNotes, setRejectNotes] = useState<Record<string, string>>({});

  const { data: registrations, isLoading: regLoading } = useQuery<{ pending: PendingProfile[] }>({
    queryKey: ["approvals-registrations"],
    queryFn: () => api.get("/approvals"),
    // Realtime marks this key stale while the page is unmounted, but the
    // global `refetchOnMount: false` default would then serve the stale
    // (empty) cache on navigation back. Force a fresh fetch on mount so a
    // request that arrived while away shows up without a manual refresh.
    refetchOnMount: "always",
    staleTime: 0,
  });

  const { data: bookings = [], isLoading: bookLoading } = useQuery<PendingBooking[]>({
    queryKey: ["approvals-bookings"],
    queryFn: () => api.get("/bookings/requests"),
    // Same reason as above: a student cancellation request (status →
    // cancel_requested) invalidates this key via realtime, but without an
    // on-mount refetch the list would keep showing the cached empty state
    // while the sidebar badge updates. This keeps the list in sync.
    refetchOnMount: "always",
    staleTime: 0,
  });

  const pendingRegs = registrations?.pending ?? [];
  const pendingBookings = bookings.filter((b) => b.status === "pending");
  const cancelRequests = bookings.filter((b) => b.status === "cancel_requested");
  // Merge consecutive slots from the same student into a single visual row.
  const pendingGroups = useMemo(
    () => groupConsecutiveBookings(pendingBookings),
    [pendingBookings]
  );
  const cancelGroups = useMemo(
    () => groupConsecutiveBookings(cancelRequests),
    [cancelRequests]
  );
  // Count groups (lessons), not individual 30-min slots.
  const totalPending =
    pendingRegs.length + pendingGroups.length + cancelGroups.length;

  // ── Registration approval ─────────────────────────────────────
  const approveReg = useMutation({
    // A pending registrant has no app session listening yet; only the
    // teacher's roster changes.
    meta: { notify: "teacher" },
    mutationFn: (id: string) => {
      const inputs = rowInputs[id] ?? {};
      return api.post(`/approvals/${id}/approve`, {
        grade_level: inputs.grade_level || undefined,
        notes: inputs.notes || undefined,
      });
    },
    onMutate: (id) => setActionState((s) => ({ ...s, [id]: "approve" })),
    onSettled: (_d, _e, id) => setActionState((s) => ({ ...s, [id]: undefined })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["approvals-registrations"] });
      // Sidebar badge counts pending registrations.
      qc.invalidateQueries({ queryKey: ["approvals-count"] });
      // Approving a registration adds a new student → refresh roster lists.
      qc.invalidateQueries({ queryKey: ["students"] });
    },
  });

  const rejectReg = useMutation({
    meta: { notify: "teacher" },
    mutationFn: (id: string) => api.post(`/approvals/${id}/reject`, {}),
    onMutate: (id) => setActionState((s) => ({ ...s, [id]: "reject" })),
    onSettled: (_d, _e, id) => setActionState((s) => ({ ...s, [id]: undefined })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["approvals-registrations"] });
      qc.invalidateQueries({ queryKey: ["approvals-count"] });
      qc.invalidateQueries({ queryKey: ["students"] });
    },
  });

  // ── Booking approval (acts on every slot in a consecutive group) ─────────
  // The endpoint covers both original-approval AND cancellation-confirm flows.
  // `action` ("approve" | "reject") is independent of `status` because in the
  // cancel section "Keep lesson" sends status=approved but visually maps to a
  // reject of the cancellation request.
  //
  // Optimistic UI is engaged ONLY for the original "approve a new pending
  // request" path (action === "approve" && status === "approved"). All other
  // combinations (reject, confirm-cancellation, keep-lesson) keep the
  // previous behavior — the action-state spinner is the only optimistic
  // touch, and the real cache updates land on `onSuccess` after refetch.
  // No meta.notify → "all": approving/rejecting/cancelling changes which
  // slots every student sees as free.
  const respondBookingGroup = useMutation({
    mutationFn: async ({
      ids,
      status,
      note,
    }: {
      groupKey: string;
      ids: string[];
      status: "approved" | "rejected" | "cancelled";
      action: "approve" | "reject";
      note?: string;
    }) => {
      // One atomic request for the whole group → one gcal event on approval
      await api.patch("/bookings/batch-status", { ids, status, note });
    },
    onMutate: async (vars) => {
      setActionState((s) => ({ ...s, [vars.groupKey]: vars.action }));

      // Optimistic UI engages for two click paths only:
      //   approve-booking     = action "approve" + status "approved"
      //   confirm-cancellation= action "approve" + status "cancelled"
      // Reject-booking ("reject"/"rejected") and keep-lesson
      // ("reject"/"approved") remain non-optimistic.
      const isApproveBooking =
        vars.action === "approve" && vars.status === "approved";
      const isConfirmCancellation =
        vars.action === "approve" && vars.status === "cancelled";
      if (!isApproveBooking && !isConfirmCancellation) {
        return { optimistic: false as const };
      }

      const apprKey = ["approvals-bookings"] as const;
      const bookKey = ["my-bookings-as-teacher"] as const;
      // Cancel any concurrent refetches so they can't overwrite our
      // optimistic snapshots mid-mutation.
      await qc.cancelQueries({ queryKey: apprKey });
      await qc.cancelQueries({ queryKey: bookKey });

      const apprSnapshot = qc.getQueryData<PendingBooking[]>(apprKey);
      // We don't import the schedule page's BookingRow type — cache it as
      // an array of unknown so the schedule page can read whatever fields
      // it needs. The real shape comes back on the next refetch.
      const bookSnapshot = qc.getQueryData<unknown[]>(bookKey);

      // Both paths remove the affected request rows from the approvals
      // list: an approve-booking row leaves the "pending" section, a
      // confirm-cancellation row leaves the "cancellation requests" section.
      qc.setQueryData<PendingBooking[]>(apprKey, (prev) =>
        (prev ?? []).filter((r) => !vars.ids.includes(r.id))
      );

      if (isApproveBooking) {
        // Insert approved rows into the teacher's schedule cache with
        // calendar_sync_status = 'pending' so the schedule shows
        // "⏳ מסתנכרן ליומן…" until the background worker writes the
        // real gcal_event_id. Carrying every other field forward keeps
        // groupConsecutiveBookings collapsing multi-slot lessons.
        const approvedRows = (apprSnapshot ?? [])
          .filter((r) => vars.ids.includes(r.id))
          .map((r) => ({
            ...r,
            status: "approved" as const,
            calendar_sync_status: "pending" as const,
            attendance: null,
            teacher_note: vars.note?.trim() ? vars.note.trim() : null,
          }));
        qc.setQueryData<unknown[]>(bookKey, (prev) => [
          ...approvedRows,
          ...(prev ?? []),
        ]);
      } else {
        // Confirm-cancellation: flip the matching schedule rows' status
        // from 'cancel_requested' to 'cancelled'. Don't drop them — the
        // backend UPDATEs (not DELETEs), and a future "cancelled history"
        // view stays consistent. The schedule's upcoming filter already
        // hides cancelled rows, so the visible result is identical to a
        // remove until the real refetch lands. `gcal_event_id` is left
        // intact; `deleteCalendarEvent` runs in the background server-side
        // and does not depend on client state.
        qc.setQueryData<unknown[]>(bookKey, (prev) =>
          (prev ?? []).map((r) => {
            const row = r as { id: string };
            return vars.ids.includes(row.id)
              ? { ...row, status: "cancelled", attendance: null }
              : r;
          })
        );
      }

      return { optimistic: true as const, apprSnapshot, bookSnapshot };
    },
    onError: (err: Error, _vars, context) => {
      // Roll back both caches if we touched them optimistically.
      if (context?.optimistic) {
        if (context.apprSnapshot !== undefined) {
          qc.setQueryData(["approvals-bookings"], context.apprSnapshot);
        }
        if (context.bookSnapshot !== undefined) {
          qc.setQueryData(["my-bookings-as-teacher"], context.bookSnapshot);
        }
      }
      // Surface the backend's reason — no internal-error leakage path is
      // involved because batch-status returns its own clean messages.
      window.alert(err.message);
    },
    onSettled: (_d, _e, { groupKey }) =>
      setActionState((s) => ({ ...s, [groupKey]: undefined })),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["approvals-bookings"] });
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
      qc.invalidateQueries({ queryKey: ["my-bookings-as-teacher"] });
      // Sidebar badge and the dashboard's lesson list.
      qc.invalidateQueries({ queryKey: ["approvals-count"] });
      qc.invalidateQueries({ queryKey: ["bookings", "requests"] });
    },
  });

  function setInput(id: string, key: "grade_level" | "notes", value: string) {
    setRowInputs((p) => ({ ...p, [id]: { ...p[id], [key]: value } }));
  }

  const isLoading = regLoading || bookLoading;

  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">{t("approvals.title")}</h1>
        {totalPending > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-[13px] font-semibold tabular-nums text-status-amber-ink">
            <Clock size={14} /> {totalPending}
          </span>
        )}
      </div>

      {isLoading && (
        <div className="py-12 text-center text-base text-ink-3">{t("common.loading")}</div>
      )}

      {!isLoading && totalPending === 0 && (
        <Tile className="items-center py-12 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-green-50">
            <Check size={22} className="text-status-green-ink" />
          </div>
          <p className="text-base text-ink-2">{t("approvals.empty")}</p>
        </Tile>
      )}

      {/* ─── Lesson booking requests ─── */}
      {pendingGroups.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <CalendarClock size={20} className="text-ink-2" />
            <h2 className="text-xl font-semibold text-ink">
              {t("approvals.bookingRequests")}
            </h2>
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-amber-50 px-1.5 text-[13px] font-semibold tabular-nums text-status-amber-ink">
              {pendingGroups.length}
            </span>
          </div>

          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2 lg:gap-6">
          {pendingGroups.map((g) => {
            const busy = actionState[g.key];
            return (
              <Tile key={g.key}>
                <div className="flex items-start justify-between gap-4 mb-3">
                  <div className="min-w-0">
                    <div className="mb-2 truncate text-lg font-semibold text-ink">
                      {g.student_name}
                    </div>
                    {/* Date — pure Hebrew, RTL */}
                    <div className="flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelDate")}:
                      </span>
                      <span dir="rtl">{formatBookingDate(g.date)}</span>
                    </div>
                    {/* Time range — LTR so 17:30–19:00 renders correctly */}
                    <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelTime")}:
                      </span>
                      <span dir="ltr" className="font-medium tabular-nums">
                        {g.start_time}–{g.end_time}
                      </span>
                    </div>
                    {/* Duration */}
                    <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelDuration")}:
                      </span>
                      <span className="font-medium text-ink">
                        {formatDurationI18n(g.hours, t)}
                      </span>
                    </div>
                    {/* Course — shown only when the booking has a course name */}
                    {g.course_name && (
                      <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                        <span className="shrink-0 text-[13px] text-ink-3">
                          {t("teacher.courseLabel")}:
                        </span>
                        <span className="font-medium text-ink">
                          {g.course_name}
                        </span>
                      </div>
                    )}
                  </div>
                  <span className="whitespace-nowrap text-[13px] tabular-nums text-ink-3">
                    {new Date(g.bookings[0]!.created_at).toLocaleDateString()}
                  </span>
                </div>

                {g.student_note && (
                  <div className="mb-3 rounded-tile-sm bg-fill p-4 text-base text-ink">
                    <div className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold text-ink-3">
                      <MessageSquare size={13} /> {t("approvals.studentNote")}
                    </div>
                    {g.student_note}
                  </div>
                )}

                <input
                  type="text"
                  placeholder={t("approvals.optionalNote")}
                  value={rejectNotes[g.key] ?? ""}
                  onChange={(e) =>
                    setRejectNotes((p) => ({ ...p, [g.key]: e.target.value }))
                  }
                  className="mb-3 min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                />

                <div className="mt-auto flex gap-2">
                  <button
                    onClick={() =>
                      respondBookingGroup.mutate({
                        groupKey: g.key,
                        ids: g.ids,
                        status: "approved",
                        action: "approve",
                        note: rejectNotes[g.key] || undefined,
                      })
                    }
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-brand-700"
                  >
                    <Check size={16} />
                    {busy === "approve" ? t("approvals.approving") : t("approvals.approve")}
                  </button>
                  <button
                    onClick={() =>
                      respondBookingGroup.mutate({
                        groupKey: g.key,
                        ids: g.ids,
                        status: "rejected",
                        action: "reject",
                        note: rejectNotes[g.key] || undefined,
                      })
                    }
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-ink"
                  >
                    <X size={16} />
                    {busy === "reject" ? t("approvals.rejecting") : t("approvals.reject")}
                  </button>
                </div>
              </Tile>
            );
          })}
          </div>
        </section>
      )}

      {/* ─── Cancellation requests ─── */}
      {cancelGroups.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <AlertTriangle size={20} className="text-ink-2" />
            <h2 className="text-xl font-semibold text-ink">
              {t("approvals.cancellationRequests")}
            </h2>
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-red-50 px-1.5 text-[13px] font-semibold tabular-nums text-status-red-ink">
              {cancelGroups.length}
            </span>
          </div>

          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2 lg:gap-6">
          {cancelGroups.map((g) => {
            const busy = actionState[g.key];
            return (
              <Tile key={g.key}>
                <div className="flex items-start justify-between gap-4 mb-3">
                  <div className="min-w-0">
                    <div className="mb-2 truncate text-lg font-semibold text-ink">
                      {g.student_name}
                    </div>
                    {/* Date — pure Hebrew, RTL */}
                    <div className="flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelDate")}:
                      </span>
                      <span dir="rtl">{formatBookingDate(g.date)}</span>
                    </div>
                    {/* Time range — LTR so 17:30–19:00 renders correctly */}
                    <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelTime")}:
                      </span>
                      <span dir="ltr" className="font-medium tabular-nums">
                        {g.start_time}–{g.end_time}
                      </span>
                    </div>
                    {/* Duration */}
                    <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                      <span className="shrink-0 text-[13px] text-ink-3">
                        {t("approvals.labelDuration")}:
                      </span>
                      <span className="font-medium text-ink">
                        {formatDurationI18n(g.hours, t)}
                      </span>
                    </div>
                    {/* Course — shown only when the booking has a course name */}
                    {g.course_name && (
                      <div className="mt-1 flex items-baseline gap-1.5 text-[15px] text-ink">
                        <span className="shrink-0 text-[13px] text-ink-3">
                          {t("teacher.courseLabel")}:
                        </span>
                        <span className="font-medium text-ink">
                          {g.course_name}
                        </span>
                      </div>
                    )}
                    <p className="mt-2 inline-flex rounded-full bg-red-50 px-2.5 py-0.5 text-[13px] font-medium text-status-red-ink">
                      {t("approvals.studentRequestedCancel")}
                    </p>
                  </div>
                </div>

                <div className="mt-auto flex gap-2">
                  <button
                    onClick={() =>
                      respondBookingGroup.mutate({
                        groupKey: g.key,
                        ids: g.ids,
                        status: "cancelled",
                        action: "approve",
                      })
                    }
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-status-red-ink"
                  >
                    <Check size={16} />
                    {busy === "approve"
                      ? t("approvals.approving")
                      : t("approvals.confirmCancel")}
                  </button>
                  <button
                    onClick={() =>
                      respondBookingGroup.mutate({
                        groupKey: g.key,
                        ids: g.ids,
                        status: "approved",
                        action: "reject",
                      })
                    }
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-ink"
                  >
                    <X size={16} />
                    {busy === "reject"
                      ? t("approvals.rejecting")
                      : t("approvals.keepLesson")}
                  </button>
                </div>
              </Tile>
            );
          })}
          </div>
        </section>
      )}

      {/* ─── Registration requests ─── */}
      {pendingRegs.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <UserPlus size={20} className="text-ink-2" />
            <h2 className="text-xl font-semibold text-ink">
              {t("approvals.registrationRequests")}
            </h2>
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-amber-50 px-1.5 text-[13px] font-semibold tabular-nums text-status-amber-ink">
              {pendingRegs.length}
            </span>
          </div>

          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2 lg:gap-6">
          {pendingRegs.map((u) => {
            const busy = actionState[u.id];
            // A locked student is "back" too (reapproval_requested_at is when
            // they tried), but gets its own box with the teacher's reason.
            const locked = !!u.lock_reason;
            const returning = !!u.reapproval_requested_at && !locked;
            return (
              <Tile key={u.id}>
                <div className="flex items-start justify-between gap-4 mb-3">
                  <div className="min-w-0">
                    <div className="truncate text-lg font-semibold text-ink">{u.full_name}</div>
                    <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[13px] text-ink-3">
                      <Mail size={13} className="flex-shrink-0" /> <span dir="ltr" className="truncate">{u.email}</span>
                    </div>
                  </div>
                  <span className="whitespace-nowrap text-[13px] tabular-nums text-ink-3">
                    {new Date(u.course_requested_at ?? u.reapproval_requested_at ?? u.created_at).toLocaleDateString()}
                  </span>
                </div>

                {locked && (
                  <div className="mb-3 rounded-tile-sm bg-amber-50 p-4 text-[15px] text-ink">
                    <div className="mb-1 flex items-center gap-1.5 font-semibold text-status-amber-ink">
                      <Lock size={14} className="flex-shrink-0" />
                      <span>{t("approvals.lockedLabel")}</span>
                    </div>
                    <p className="mb-1 whitespace-pre-line break-words">{u.lock_reason}</p>
                    {u.reapproval_requested_at && (
                      <div className="text-status-amber-ink">
                        {t("approvals.lockedTriedAt")}:{" "}
                        <span className="tabular-nums">
                          {new Date(u.reapproval_requested_at).toLocaleDateString()}
                        </span>
                      </div>
                    )}
                    {u.requested_course_name && (
                      <div className="mt-2 font-semibold text-ink">
                        {t(u.requested_course_repeat ? "approvals.requestedRepeat" : "approvals.requestedCourse")}{" "}
                        <span className="text-brand-700">{u.requested_course_name}</span>
                      </div>
                    )}
                  </div>
                )}

                {returning && (
                  <div className="mb-3 rounded-tile-sm bg-amber-50 p-4 text-[15px] text-ink">
                    <div className="mb-1 flex items-center gap-1.5 font-semibold text-status-amber-ink">
                      <RotateCcw size={14} className="flex-shrink-0" />
                      <span>{t("approvals.returningLabel")}</span>
                    </div>
                    {u.last_seen_at && (
                      <div className="mb-1 text-status-amber-ink">
                        {t("approvals.lastSeen")}:{" "}
                        <span className="tabular-nums">
                          {new Date(u.last_seen_at).toLocaleDateString()}
                        </span>
                      </div>
                    )}
                    {t("approvals.returningHint")}
                  </div>
                )}

                {u.signup_course_name && (
                  <div className="mb-3 inline-flex items-center gap-1.5 self-start rounded-full bg-brand-50 px-3 py-1 text-[13px] text-brand-700">
                    <BookOpen size={13} />
                    <span className="font-medium">
                      {t("approvals.signupCourseLabel")}:
                    </span>
                    <span className="font-semibold">{u.signup_course_name}</span>
                  </div>
                )}

                {u.signup_note && (
                  <div className="mb-3 rounded-tile-sm bg-fill p-4 text-base text-ink">
                    <div className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold text-ink-3">
                      <MessageSquare size={13} /> {t("approvals.signupNoteLabel")}
                    </div>
                    {u.signup_note}
                  </div>
                )}

                {!returning && !locked && (
                <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="text"
                    placeholder={t("approvals.gradeLevel")}
                    value={rowInputs[u.id]?.grade_level ?? ""}
                    onChange={(e) => setInput(u.id, "grade_level", e.target.value)}
                    className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                  <input
                    type="text"
                    placeholder={t("approvals.notes")}
                    value={rowInputs[u.id]?.notes ?? ""}
                    onChange={(e) => setInput(u.id, "notes", e.target.value)}
                    className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                </div>
                )}

                <div className="mt-auto flex gap-2">
                  <button
                    onClick={() => approveReg.mutate(u.id)}
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-brand-700"
                  >
                    <Check size={16} />
                    {busy === "approve" ? t("approvals.approving") : t("approvals.approve")}
                  </button>
                  <button
                    onClick={() => {
                      if (confirm(t("approvals.confirmReject"))) rejectReg.mutate(u.id);
                    }}
                    disabled={!!busy}
                    className="inline-flex min-h-11 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-base sm:px-6 font-medium transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-60 motion-reduce:transform-none sm:flex-none text-ink"
                  >
                    <X size={16} />
                    {busy === "reject" ? t("approvals.rejecting") : t("approvals.reject")}
                  </button>
                </div>
              </Tile>
            );
          })}
          </div>
        </section>
      )}
    </div>
  );
}
