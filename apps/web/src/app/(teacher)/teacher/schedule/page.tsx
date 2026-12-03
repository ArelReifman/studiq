"use client";

import { useMemo, useState, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api";
import { notifyChange } from "@/lib/change-signal";
import { useT, useLocaleStore } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { Calendar, TimeSlotGrid, type TimeSlot } from "@/components/calendar/calendar";
import { Plus, CalendarCheck, MessageSquare, X, CalendarDays, CheckCircle2, AlertCircle, Pencil, ChevronDown } from "lucide-react";
import { groupConsecutiveBookings, formatDurationI18n, getGroupAttendance, type BookingGroup } from "@/lib/booking-grouping";
import { LessonFormModal, type EditableGroup } from "@/components/teacher/LessonFormModal";
import { getIsraelToday } from "@/lib/time";

interface Slot extends TimeSlot {
  date: string;
}

interface BookingRow {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  status:
    | "pending"
    | "approved"
    | "rejected"
    | "cancel_requested"
    | "cancelled";
  student_note: string | null;
  teacher_note: string | null;
  attendance: "attended" | "no_show" | null;
  student_name: string;
  student_id: string;
  created_at: string;
  /** Course associated with this lesson. Null for legacy lessons. */
  course_id?: string | null;
  /** GCal event id — needed so groupConsecutiveBookings splits distinct lessons. */
  gcal_event_id?: string | null;
  /** Calendar background-sync status (Phase 3B-2). */
  calendar_sync_status?: "not_required" | "pending" | "synced" | "failed";
}

type Attendance = "attended" | "no_show" | null;

// Locale-aware date formatter. Passing `undefined` falls back to the browser
// (iOS Safari) locale, which on mobile commonly differs from the in-app UI
// language — producing "Sun 17 May" in a Hebrew UI. Passing the active app
// locale forces the correct script ("יום א׳ 17 במאי" in Hebrew).
function formatDate(s: string, locale: "he" | "en"): string {
  return new Date(s + "T00:00:00").toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

// True iff this lesson's end_time has already passed (Israel local time, but
// since the page runs in the teacher's browser using their tz, comparing
// against `new Date()` is correct enough — both teacher and slot are in IL).
function hasLessonEnded(date: string, endTime: string): boolean {
  return new Date(`${date}T${endTime}:00`).getTime() <= Date.now();
}

export default function TeacherSchedulePage() {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const qc = useQueryClient();
  const searchParams = useSearchParams();

  const [selectedDate, setSelectedDate] = useState<string | undefined>(() => {
    return new Date().toISOString().split("T")[0]!;
  });
  const [startTime, setStartTime] = useState("14:00");
  const [endTime, setEndTime] = useState("15:00");
  const [error, setError] = useState<string | null>(null);
  const [gcalBanner, setGcalBanner] = useState<"connected" | "error" | null>(null);
  const [showAllUpcoming, setShowAllUpcoming] = useState(false);
  const [showCancelledTeacher, setShowCancelledTeacher] = useState(false);
  const [showAllPast, setShowAllPast] = useState(false);

  // Lesson form modal state
  const [lessonModal, setLessonModal] = useState<
    | { mode: "create" }
    | { mode: "edit"; group: EditableGroup }
    | null
  >(null);

  // Show a banner if Google Calendar OAuth redirected back here
  useEffect(() => {
    const gcal = searchParams.get("gcal");
    if (gcal === "connected") setGcalBanner("connected");
    else if (gcal === "error") setGcalBanner("error");
  }, [searchParams]);

  const { data: gcalStatus, isPending: gcalStatusPending } = useQuery<{ connected: boolean }>({
    queryKey: ["gcal-status"],
    queryFn: () => api.get("/auth/google/status"),
    // Re-check whenever the teacher comes back to the app (phone/iPad reopened
    // after hours) so a stale answer never sticks on screen.
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  const disconnectGcalMutation = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () => api.delete("/auth/google"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["gcal-status"] }),
  });

  const connectGcalMutation = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () => api.get<{ url: string }>("/auth/google/start"),
    onSuccess: (data) => {
      window.location.href = data.url;
    },
    onError: (e: Error) => setError(e.message),
  });

  const { data: slots = [], isLoading: slotsLoading } = useQuery<Slot[]>({
    queryKey: ["my-availability"],
    queryFn: () => api.get("/availability"),
  });

  const { data: bookings = [], isLoading: bookingsLoading } = useQuery<BookingRow[]>({
    queryKey: ["my-bookings-as-teacher"],
    queryFn: () => api.get("/bookings/requests"),
  });

  // Israel-local date — bookings.date is stored in IL tz, so comparing against
  // UTC's "today" misclassifies upcoming vs past at night (~22:00–02:00 UTC).
  const today = getIsraelToday();

  // Approved + cancel-requested both still occupy the slot; show both in the
  // upcoming list so the teacher sees a lesson that's pending cancellation.
  const upcomingActive = useMemo(
    () =>
      bookings.filter(
        (b) =>
          (b.status === "approved" || b.status === "cancel_requested") &&
          b.date >= today &&
          // Today's lessons that already ended belong in the "Past" section
          // (where the teacher marks attendance), not in "Upcoming".
          !hasLessonEnded(b.date, b.end_time)
      ),
    [bookings, today]
  );

  const upcomingGroups = useMemo(
    () => groupConsecutiveBookings(upcomingActive),
    [upcomingActive]
  );

  // Recent ended lessons (last 30 days, including today's already-finished
  // ones) — these are the ones the teacher can mark as attended / no-show.
  // Lessons still missing attendance stay visible regardless of age, so a
  // forgotten lesson from months ago doesn't vanish from the list while
  // still counting against the dashboard's "action required" badge.
  // Filtering happens on whole lessons (after grouping), never on single slots.
  const recentPastGroups = useMemo(() => {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 30);
    const cutoffStr = cutoff.toISOString().split("T")[0]!;
    const ended = bookings.filter(
      (b) =>
        (b.status === "approved" || b.status === "cancel_requested") &&
        hasLessonEnded(b.date, b.end_time)
    );
    return groupConsecutiveBookings(ended)
      .filter((g) => g.date >= cutoffStr || getGroupAttendance(g) === null)
      .sort((a, b) => {
        // Groups still missing attendance always sort first, so a forgotten
        // lesson never gets buried past page 1 by newer already-marked ones.
        const aNeeds = getGroupAttendance(a) === null;
        const bNeeds = getGroupAttendance(b) === null;
        if (aNeeds !== bNeeds) return aNeeds ? -1 : 1;
        // Most recent first (latest start time wins).
        return b.date === a.date
          ? b.start_time.localeCompare(a.start_time)
          : b.date.localeCompare(a.date);
      });
  }, [bookings]);

  const UPCOMING_PAGE = 5;
  const visibleUpcoming = showAllUpcoming
    ? upcomingGroups
    : upcomingGroups.slice(0, UPCOMING_PAGE);

  // Teacher-cancelled lessons — for the collapsible section.
  const cancelledTeacherGroups = useMemo(
    () =>
      groupConsecutiveBookings(
        bookings.filter((b) => b.status === "cancelled")
      ).sort((a, b) =>
        b.date === a.date
          ? b.start_time.localeCompare(a.start_time)
          : b.date.localeCompare(a.date)
      ),
    [bookings]
  );

  const PAST_PAGE = 5;
  const visiblePast = showAllPast
    ? recentPastGroups
    : recentPastGroups.slice(0, PAST_PAGE);

  const bookedDates = useMemo(
    () => new Set(upcomingActive.map((b) => b.date)),
    [upcomingActive]
  );

  const activeDates = useMemo(() => new Set(slots.map((s) => s.date)), [slots]);

  // Hide slots that are already taken (have an approved or pending booking on
  // them) so the teacher doesn't accidentally try to manage a booked slot.
  const takenSlotIds = useMemo(() => {
    const ids = new Set<string>();
    for (const b of bookings) {
      if (b.status === "approved" || b.status === "pending") {
        // The booking has availability_id internally; here we don't have it,
        // so we match by date+time. (See API: bookings inherit slot times.)
      }
    }
    return ids;
  }, [bookings]);

  const slotsForDate = useMemo(() => {
    if (!selectedDate) return [];
    const taken = new Set(
      bookings
        .filter(
          (b) =>
            (b.status === "approved" || b.status === "pending") &&
            b.date === selectedDate
        )
        .map((b) => `${b.start_time}-${b.end_time}`)
    );
    return slots
      .filter((s) => s.date === selectedDate)
      .filter((s) => !taken.has(`${s.start_time}-${s.end_time}`));
  }, [slots, bookings, selectedDate]);

  const groupsOnSelectedDate = useMemo(() => {
    if (!selectedDate) return [];
    const dayBookings = bookings.filter(
      (b) =>
        b.date === selectedDate &&
        (b.status === "approved" ||
          b.status === "pending" ||
          b.status === "cancel_requested")
    );
    return groupConsecutiveBookings(dayBookings);
  }, [bookings, selectedDate]);

  const addMutation = useMutation({
    mutationFn: () =>
      api.post<Slot>("/availability", {
        date: selectedDate,
        start_time: startTime,
        end_time: endTime,
      }),
    onMutate: () => setError(null),
    onError: (e: Error) => setError(e.message),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      // Slots students can book are derived from availability.
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
    },
  });

  const removeMutation = useMutation({
    mutationFn: (slotId: string) => api.delete(`/availability/${slotId}`),
    onError: (e: Error) => setError(e.message),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
    },
  });

  // Cancel an approved (or pending) lesson — one atomic request for the whole
  // group so a 2-hour booking gets one gcal deletion and one Telegram ping.
  // No meta.notify → "all": cancelling frees a slot every student can book.
  const cancelLessonMutation = useMutation({
    mutationFn: async ({ ids }: { ids: string[] }) => {
      await api.patch("/bookings/batch-status", { ids, status: "cancelled" });
    },
    onError: (e: Error) => setError(e.message),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my-bookings-as-teacher"] });
      qc.invalidateQueries({ queryKey: ["bookings", "requests"] });
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
      // Cancelling a pending or cancel-requested lesson removes it from the
      // approvals list and the sidebar badge.
      qc.invalidateQueries({ queryKey: ["approvals-bookings"] });
      qc.invalidateQueries({ queryKey: ["approvals-count"] });
    },
  });
  // Marks the whole grouped lesson (1+ slots) as attended / no_show / unset.
  // The backend updates all rows in one transaction.
  const markAttendanceMutation = useMutation({
    // Attendance concerns only that student — notified in onSuccess below.
    meta: { notify: "manual" },
    mutationFn: async ({
      ids,
      attendance,
    }: {
      ids: string[];
      attendance: Attendance;
      studentId: string;
    }) => {
      await api.patch("/bookings/batch-attendance", { ids, attendance });
    },
    onError: (e: Error) => setError(e.message),
    onSuccess: (_data, { studentId }) => {
      qc.invalidateQueries({ queryKey: ["my-bookings-as-teacher"] });
      qc.invalidateQueries({ queryKey: ["bookings", "requests"] });
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
      notifyChange({ studentId });
    },
  });

  if (slotsLoading || bookingsLoading) {
    return <p className="text-base text-ink-3">{t("common.loading")}</p>;
  }

  return (
    <div className="space-y-3 md:space-y-6">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-4 motion-safe:animate-rise">
        <div>
          <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">
            {t("teacher.schedule")}
          </h1>
          <p className="mt-1 text-base text-ink-2">
            {t("teacher.scheduleHint")}
          </p>
        </div>

        {/* Schedule lesson + Google Calendar connect / disconnect */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setLessonModal({ mode: "create" })}
            className="inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none"
          >
            <Plus size={18} />
            {t("teacher.scheduleLesson")}
          </button>
          {gcalStatusPending ? null : gcalStatus?.connected ? (
            <>
              <span className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-green-50 px-4 text-[15px] font-medium text-status-green-ink">
                <CheckCircle2 size={16} />
                {t("teacher.gcalConnected")}
              </span>
              <button
                type="button"
                onClick={() => disconnectGcalMutation.mutate()}
                disabled={disconnectGcalMutation.isPending}
                className="min-h-11 rounded-full px-3 text-[15px] font-medium text-ink-2 transition-colors hover:bg-red-50 hover:text-status-red-ink"
              >
                {t("teacher.gcalDisconnect")}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => connectGcalMutation.mutate()}
              disabled={connectGcalMutation.isPending}
              className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none"
            >
              <CalendarDays size={17} />
              {t("teacher.gcalConnect")}
            </button>
          )}
        </div>
      </div>

      {/* Google Calendar OAuth result banner */}
      {gcalBanner === "connected" && (
        <div className="flex items-center gap-2 rounded-tile-sm bg-green-50 py-1 pe-1 ps-4 text-[15px] font-medium text-status-green-ink">
          <CheckCircle2 size={17} />
          {t("teacher.gcalConnectedBanner")}
          <button
            type="button"
            onClick={() => setGcalBanner(null)}
            className="ms-auto flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/60"
          >
            <X size={17} />
          </button>
        </div>
      )}
      {gcalBanner === "error" && (
        <div className="flex items-center gap-2 rounded-tile-sm bg-red-50 py-1 pe-1 ps-4 text-[15px] font-medium text-status-red-ink">
          <AlertCircle size={17} />
          {t("teacher.gcalErrorBanner")}
          <button
            type="button"
            onClick={() => setGcalBanner(null)}
            className="ms-auto flex h-11 w-11 items-center justify-center rounded-full hover:bg-white/60"
          >
            <X size={17} />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-3 md:gap-6 lg:grid-cols-2">
        {/* Calendar */}
        <Tile>
          <Calendar
            activeDates={activeDates}
            bookedDates={bookedDates}
            selectedDate={selectedDate}
            onSelectDate={setSelectedDate}
          />
          <div className="mt-3 flex flex-wrap justify-center gap-4 text-[13px] text-ink-3">
            <div className="flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-brand-50 ring-1 ring-brand-200" />
              {t("teacher.legendOpen")}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
              {t("teacher.legendBooked")}
            </div>
          </div>
        </Tile>

        {/* Manage slots for selected date */}
        <Tile>
          {selectedDate ? (
            <>
              {groupsOnSelectedDate.length > 0 && (
                <div className="mb-4 space-y-2 border-b border-hair pb-4">
                  <p className="text-[13px] font-semibold text-ink-2">
                    {t("teacher.bookedOnThisDate")}
                  </p>
                  {groupsOnSelectedDate.map((g) => (
                    <div
                      key={g.key}
                      className={
                        g.status === "approved"
                          ? "flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-green-50 px-3 py-2 text-[15px]"
                          : "flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-amber-50 px-3 py-2 text-[15px]"
                      }
                    >
                      <span dir="ltr" className="font-semibold tabular-nums text-ink">
                        {g.start_time}–{g.end_time}
                      </span>
                      {g.hours > 1 && (
                        <span className="text-[13px] text-ink-2">
                          ({formatDurationI18n(g.hours, t)})
                        </span>
                      )}
                      <span className="text-ink-3">·</span>
                      <span className="font-medium text-ink">
                        {g.student_name}
                      </span>
                      <span
                        className={
                          g.status === "approved"
                            ? "ms-auto text-[13px] font-semibold text-status-green-ink"
                            : "ms-auto text-[13px] font-semibold text-status-amber-ink"
                        }
                      >
                        {t(`booking.${g.status}`)}
                      </span>
                      {/* Calendar background-sync badge (Phase 3B-2).
                          Only shown when the worker is still in progress
                          or has parked the row; 'synced' and 'not_required'
                          render nothing. All rows in the group share the
                          status, so reading the first one is enough. */}
                      {g.bookings[0]?.calendar_sync_status === "pending" && (
                        <span className="whitespace-nowrap text-[13px] text-ink-2">
                          ⏳ מסתנכרן ליומן…
                        </span>
                      )}
                      {g.bookings[0]?.calendar_sync_status === "failed" && (
                        <span
                          className="whitespace-nowrap text-[13px] font-medium text-status-red-ink"
                          title={t("teacher.calendarSyncFailedHint") || ""}
                        >
                          ⚠️ סנכרון ליומן נכשל
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <TimeSlotGrid
                date={selectedDate}
                slots={slotsForDate}
                onSelectSlot={() => {}}
                onRemoveSlot={(s) => removeMutation.mutate(s.id)}
                emptyLabel={t("teacher.noSlotsForDate")}
              />

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (startTime >= endTime) {
                    setError(t("teacher.endAfterStart"));
                    return;
                  }
                  addMutation.mutate();
                }}
                className="mt-4 border-t border-hair pt-4"
              >
                <p className="mb-2 text-[13px] font-semibold text-ink-2">
                  {t("teacher.addSlotForDate")}
                </p>
                {/* On mobile (< sm), the two time inputs sit side by side and
                    the Add button wraps to its own full-width row below — so
                    the button never overlaps the end-time input on narrow
                    screens. On sm+ it stays a single row as before. */}
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-[13px] text-ink-3">
                      {t("teacher.startTime")}
                    </label>
                    <input
                      type="time"
                      value={startTime}
                      onChange={(e) => setStartTime(e.target.value)}
                      className="min-h-11 w-full rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <label className="mb-1 block text-[13px] text-ink-3">
                      {t("teacher.endTime")}
                    </label>
                    <input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="min-h-11 w-full rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={addMutation.isPending}
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none w-full justify-center sm:w-auto"
                  >
                    <Plus size={17} />
                    {t("teacher.add")}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <p className="py-12 text-center text-base text-ink-3">
              {t("teacher.pickDateFirst")}
            </p>
          )}
        </Tile>
      </div>

      {/* Upcoming approved lessons */}
      <Tile>
        <div className="mb-2 flex items-center gap-2">
          <CalendarCheck size={20} className="text-ink-2" />
          <h2 className="text-xl font-semibold text-ink">
            {t("teacher.upcomingLessons")}
          </h2>
          {upcomingGroups.length > 0 && (
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-green-50 px-1.5 text-[13px] font-semibold tabular-nums text-status-green-ink">
              {upcomingGroups.length}
            </span>
          )}
        </div>

        {upcomingGroups.length === 0 ? (
          <p className="py-4 text-center text-base text-ink-3">
            {t("teacher.noUpcomingLessons")}
          </p>
        ) : (
          <div className="divide-y divide-[rgba(29,29,31,0.12)]">
            {visibleUpcoming.map((g) => {
              const isCancelRequest = g.status === "cancel_requested";
              return (
                <div
                  key={g.key}
                  className={
                    isCancelRequest
                      ? "-mx-3 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-red-50 px-3 py-3"
                      : "flex flex-wrap items-center justify-between gap-3 py-3"
                  }
                >
                  <div className="min-w-[min(100%,15rem)] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-ink">
                        {formatDate(g.date, locale)}
                      </span>
                      <span className="text-base text-ink">
                        {g.student_name}
                      </span>
                      <span className="rounded-lg bg-brand-50 px-2 py-0.5 text-[13px] font-semibold tabular-nums text-brand-700" dir="ltr">
                        {g.start_time}–{g.end_time}
                      </span>
                      {g.hours >= 1 && (
                        <span className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-medium text-ink-2">
                          {formatDurationI18n(g.hours, t)}
                        </span>
                      )}
                      {isCancelRequest && (
                        <span className="rounded-full bg-white px-2 py-0.5 text-[13px] font-semibold text-status-red-ink">
                          {t("teacher.cancelPending")}
                        </span>
                      )}
                    </div>
                    {g.student_note && (
                      <div className="mt-1 flex items-start gap-1.5 text-[15px] text-ink-2">
                        <MessageSquare size={14} className="mt-1 flex-shrink-0" />
                        <span>{g.student_note}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-shrink-0 items-center gap-2">
                    {/* Edit — only for upcoming (not cancel_requested) lessons */}
                    {!isCancelRequest && (
                      <button
                        type="button"
                        onClick={() =>
                          setLessonModal({
                            mode: "edit",
                            group: {
                              ids: g.ids,
                              student_id: g.student_id,
                              student_name: g.student_name,
                              date: g.date,
                              start_time: g.start_time,
                              end_time: g.end_time,
                              course_id: g.course_id ?? null,
                            },
                          })
                        }
                        className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none"
                      >
                        <Pencil size={15} />
                        {t("teacher.editLesson")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm(t("teacher.confirmCancelLesson"))) {
                          cancelLessonMutation.mutate({ ids: g.ids });
                        }
                      }}
                      disabled={cancelLessonMutation.isPending}
                      className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none"
                    >
                      <X size={16} />
                      {t("teacher.cancelLesson")}
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Show more / less */}
            {upcomingGroups.length > UPCOMING_PAGE && (
              <button
                type="button"
                onClick={() => setShowAllUpcoming((v) => !v)}
                className="mt-2 min-h-11 w-full rounded-full text-[15px] font-medium text-brand-700 transition-colors hover:bg-brand-50"
              >
                {showAllUpcoming
                  ? t("common.showLess")
                  : `${t("common.showMore")} (${upcomingGroups.length - UPCOMING_PAGE})`}
              </button>
            )}
          </div>
        )}

        {/* Cancelled lessons — collapsible */}
        {cancelledTeacherGroups.length > 0 && (
          <div className={`${upcomingGroups.length > 0 ? "mt-3 pt-2" : "mt-1"} border-t border-hair`}>
            <button
              type="button"
              onClick={() => setShowCancelledTeacher((v) => !v)}
              className="flex min-h-11 w-full items-center gap-2 text-start text-[15px] text-ink-2 hover:text-ink"
            >
              <ChevronDown size={16} className={`transition-transform duration-150 ease-soft ${showCancelledTeacher ? "" : "rtl:rotate-90 ltr:-rotate-90"}`} />
              {t("booking.cancelledLessons")}
              <span className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-semibold tabular-nums text-ink-2">
                {cancelledTeacherGroups.length}
              </span>
            </button>
            {showCancelledTeacher && (
              <div className="mt-1 divide-y divide-[rgba(29,29,31,0.12)]">
                {cancelledTeacherGroups.map((g) => (
                  <div
                    key={g.key}
                    className="py-2.5 text-ink-3"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-[15px]">
                      <span>
                        {formatDate(g.date, locale)}
                      </span>
                      <span>
                        {g.student_name}
                      </span>
                      <span className="tabular-nums line-through" dir="ltr">
                        {g.start_time}–{g.end_time}
                      </span>
                      {g.hours >= 1 && (
                        <span className="text-[13px]">
                          {formatDurationI18n(g.hours, t)}
                        </span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </Tile>

      {/* Past lessons — mark whether each one actually took place */}
      {recentPastGroups.length > 0 && (
        <Tile>
          <div className="mb-2 flex items-center gap-2">
            <CalendarCheck size={20} className="text-ink-3" />
            <h2 className="text-xl font-semibold text-ink">
              {t("teacher.pastLessons")}
            </h2>
            <span className="inline-flex h-6 min-w-6 items-center justify-center rounded-full bg-fill px-1.5 text-[13px] font-semibold tabular-nums text-ink-2">
              {recentPastGroups.length}
            </span>
          </div>

          <div className="divide-y divide-[rgba(29,29,31,0.12)]">
            {visiblePast.map((g) => {
              const attendance = getGroupAttendance(g);
              return (
                <div
                  key={g.key}
                  className="flex flex-wrap items-center justify-between gap-3 py-3"
                >
                  <div className="min-w-[min(100%,15rem)] flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-ink">
                        {formatDate(g.date, locale)}
                      </span>
                      <span className="text-base text-ink">
                        {g.student_name}
                      </span>
                      <span className="rounded-lg bg-fill px-2 py-0.5 text-[13px] font-semibold tabular-nums text-ink-2" dir="ltr">
                        {g.start_time}–{g.end_time}
                      </span>
                      {g.hours >= 1 && (
                        <span className="text-[13px] text-ink-3">
                          {formatDurationI18n(g.hours, t)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Three-segment toggle: Took place / Didn't / Not marked */}
                  <div className="flex flex-shrink-0 items-center gap-0.5 rounded-full bg-black/[0.045] p-0.5 text-[15px]">
                    <button
                      type="button"
                      disabled={markAttendanceMutation.isPending}
                      onClick={() =>
                        markAttendanceMutation.mutate({
                          ids: g.ids,
                          studentId: g.student_id,
                          attendance:
                            attendance === "attended" ? null : "attended",
                        })
                      }
                      className={
                        attendance === "attended"
                          ? "min-h-11 rounded-full bg-white px-4 font-semibold text-status-green-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                          : "min-h-11 rounded-full px-4 font-medium text-ink-2 hover:text-ink"
                      }
                    >
                      {t("teacher.attended")}
                    </button>
                    <button
                      type="button"
                      disabled={markAttendanceMutation.isPending}
                      onClick={() =>
                        markAttendanceMutation.mutate({
                          ids: g.ids,
                          studentId: g.student_id,
                          attendance:
                            attendance === "no_show" ? null : "no_show",
                        })
                      }
                      className={
                        attendance === "no_show"
                          ? "min-h-11 rounded-full bg-white px-4 font-semibold text-status-red-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                          : "min-h-11 rounded-full px-4 font-medium text-ink-2 hover:text-ink"
                      }
                    >
                      {t("teacher.noShow")}
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Show more / less for past lessons */}
            {recentPastGroups.length > PAST_PAGE && (
              <button
                type="button"
                onClick={() => setShowAllPast((v) => !v)}
                className="mt-2 min-h-11 w-full rounded-full text-[15px] font-medium text-ink-2 transition-colors hover:bg-fill hover:text-ink"
              >
                {showAllPast
                  ? t("common.showLess")
                  : `${t("common.showMore")} (${recentPastGroups.length - PAST_PAGE})`}
              </button>
            )}
          </div>
        </Tile>
      )}

      {/* Lesson form modal — create or edit */}
      {lessonModal && (
        <LessonFormModal
          mode={lessonModal.mode}
          existingGroup={lessonModal.mode === "edit" ? lessonModal.group : undefined}
          onClose={() => setLessonModal(null)}
          onSuccess={() => {
            qc.invalidateQueries({ queryKey: ["my-bookings-as-teacher"] });
          }}
        />
      )}
    </div>
  );
}
