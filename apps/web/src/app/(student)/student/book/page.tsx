"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useStudentCourse } from "@/hooks/use-student-course";
import { useT, useLocaleStore } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { Calendar, type TimeSlot } from "@/components/calendar/calendar";
import { Send, X, Clock } from "lucide-react";
import { groupConsecutiveBookings, formatDurationI18n, type BookingLike } from "@/lib/booking-grouping";

interface Slot extends TimeSlot {
  date: string;
}

interface Booking {
  id: string;
  date: string;
  start_time: string;
  end_time: string;
  status: string;
  student_note: string | null;
  teacher_note: string | null;
  created_at: string;
}

// All supported lesson durations in minutes (each unit = one 30-min slot).
const DURATIONS = [60, 90, 120, 150, 180] as const;
type Duration = (typeof DURATIONS)[number];

function timeToMin(t: string): number {
  const [h = 0, m = 0] = t.split(":").map(Number);
  return h * 60 + m;
}

function addMinutes(t: string, mins: number): string {
  const total = timeToMin(t) + mins;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

// Locale-aware date formatter. Mirrors the teacher schedule's helper:
// passing the active app locale forces the correct script ("יום א׳ 31 במאי"
// in Hebrew) instead of the browser's default, which on iOS Safari often
// stays English even when the app is set to Hebrew.
function formatDate(s: string, locale: "he" | "en"): string {
  return new Date(s + "T00:00:00").toLocaleDateString(locale, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** Convert a filtered Booking[] into BookingLike[] for groupConsecutiveBookings. */
function toBookingLike(subset: Booking[]): BookingLike[] {
  return subset.map((b) => ({
    ...b,
    student_id: "self",
    student_name: "",
    teacher_note: b.teacher_note,
  }));
}

/**
 * Try to build a chain of consecutive 30-min slots starting at `startTime`
 * that covers `durationMin` minutes in total.
 * Returns the ordered chain, or null if any gap is found.
 */
function buildLessonChain(
  startTime: string,
  durationMin: number,
  slots: Slot[]
): Slot[] | null {
  let cursor = startTime;
  let covered = 0;
  const chain: Slot[] = [];
  while (covered < durationMin) {
    const slot = slots.find((s) => s.start_time === cursor);
    if (!slot) return null;
    chain.push(slot);
    covered += timeToMin(slot.end_time) - timeToMin(slot.start_time);
    cursor = slot.end_time;
  }
  // Reject overshoot: a chain must land on exactly the requested duration,
  // not just meet or exceed it (rows aren't guaranteed to be 30 min each).
  if (covered !== durationMin) return null;
  return chain;
}

export default function StudentBookPage() {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const qc = useQueryClient();

  // selectedCourseId is undefined for 0/1-course students (legacy path).
  const { selectedCourseId, isLoading: isCourseLoading } = useStudentCourse();

  const [selectedDate, setSelectedDate] = useState<string | undefined>();
  const [selectedStartTime, setSelectedStartTime] = useState<string | undefined>();
  const [duration, setDuration] = useState<Duration>(60);
  const [note, setNote] = useState("");
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAllActive, setShowAllActive] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);

  // Reset booking form state when the selected course changes so selections
  // from a previous course are never submitted against the new one.
  // showAllActive / showCancelled are UI preferences, not booking form state.
  useEffect(() => {
    setSelectedDate(undefined);
    setSelectedStartTime(undefined);
    setDuration(60);
    setNote("");
    setSuccess(false);
    setError(null);
  }, [selectedCourseId]);

  const { data: slots = [], isLoading: slotsLoading } = useQuery<Slot[]>({
    queryKey: ["booking-slots"],
    queryFn: () => api.get("/bookings/available-slots"),
  });

  const { data: bookings = [], isLoading: bookingsLoading } = useQuery<Booking[]>({
    queryKey: ["my-bookings", selectedCourseId ?? "all"],
    queryFn: () =>
      api.get(
        selectedCourseId
          ? `/bookings/my?course_id=${selectedCourseId}`
          : `/bookings/my`
      ),
    // Wait for course context before fetching so multi-course students never
    // see an unfiltered flash of all-course bookings.
    enabled: !isCourseLoading,
  });

  const activeDates = useMemo(
    () => new Set(slots.map((s) => s.date)),
    [slots]
  );

  // All 30-min slots on the selected date, sorted by start time.
  const slotsForDate = useMemo(
    () =>
      selectedDate
        ? slots
            .filter((s) => s.date === selectedDate)
            .sort((a, b) => a.start_time.localeCompare(b.start_time))
        : [],
    [slots, selectedDate]
  );

  // For each slot on the selected date, determine whether it can start a lesson
  // of the currently chosen duration (i.e. enough consecutive slots follow it).
  const startTimeOptions = useMemo(
    () =>
      slotsForDate.map((slot) => ({
        slot,
        chain: buildLessonChain(slot.start_time, duration, slotsForDate),
      })),
    [slotsForDate, duration]
  );

  // The consecutive chain backing the current (startTime, duration) selection.
  const selectedChain = useMemo(
    () =>
      selectedStartTime
        ? buildLessonChain(selectedStartTime, duration, slotsForDate)
        : null,
    [selectedStartTime, duration, slotsForDate]
  );

  const lessonEndTime = selectedStartTime
    ? addMinutes(selectedStartTime, duration)
    : undefined;

  // Active groups: filter to active statuses FIRST, then group consecutive slots.
  // This prevents cancelled slots in the middle from fragmenting active groups.
  const activeGroups = useMemo(() => {
    const active = bookings.filter(
      (b) =>
        b.status === "pending" ||
        b.status === "approved" ||
        b.status === "cancel_requested"
    );
    return groupConsecutiveBookings(toBookingLike(active)).sort((a, b) =>
      a.date === b.date
        ? a.start_time.localeCompare(b.start_time)
        : a.date.localeCompare(b.date)
    );
  }, [bookings]);

  // Cancelled groups: filter to cancelled/rejected FIRST, then group consecutive.
  const cancelledGroups = useMemo(() => {
    const cancelled = bookings.filter(
      (b) => b.status === "cancelled" || b.status === "rejected"
    );
    return groupConsecutiveBookings(toBookingLike(cancelled)).sort((a, b) =>
      b.date === a.date
        ? b.start_time.localeCompare(a.start_time)
        : b.date.localeCompare(a.date)
    );
  }, [bookings]);

  const PAGE_SIZE = 5;
  const visibleActive = showAllActive
    ? activeGroups
    : activeGroups.slice(0, PAGE_SIZE);

  // ── Mutations ─────────────────────────────────────────────────────────────

  const submitMutation = useMutation({
    mutationFn: async () => {
      if (!selectedChain || selectedChain.length === 0) {
        throw new Error(t("booking.noSlotsForDate"));
      }
      await api.post("/bookings/batch", {
        availability_ids: selectedChain.map((s) => s.id),
        note: note || undefined,
        // Only included for multi-course students; undefined for 0/1-course
        // students preserves the legacy resolveCourseName fallback in the backend.
        ...(selectedCourseId ? { course_id: selectedCourseId } : {}),
      });
    },
    onSuccess: () => {
      setSuccess(true);
      setSelectedStartTime(undefined);
      setNote("");
      setError(null);
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
      qc.invalidateQueries({ queryKey: ["my-bookings"] });
      // New booking creates a pending approval row on the teacher side.
      qc.invalidateQueries({ queryKey: ["approvals-bookings"] });
    },
    onError: (e: Error) => setError(e.message),
  });

  // Cancels the whole lesson group in one request:
  // ONE Telegram notification, ONE DB update, no partial-failure risk.
  const cancelMutation = useMutation({
    mutationFn: (ids: string[]) =>
      api.post("/bookings/batch-cancel", { ids }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["my-bookings"] });
      qc.invalidateQueries({ queryKey: ["booking-slots"] });
      // Cancelling frees the teacher's availability + removes from the
      // teacher's lesson list (if a teacher tab is open).
      qc.invalidateQueries({ queryKey: ["my-availability"] });
      qc.invalidateQueries({ queryKey: ["my-bookings-as-teacher"] });
    },
  });

  // ── Helpers ───────────────────────────────────────────────────────────────

  function handleSelectDate(d: string) {
    setSelectedDate(d);
    setSelectedStartTime(undefined);
    setError(null);
    setSuccess(false);
  }

  function handleChangeDuration(d: Duration) {
    setDuration(d);
    // Keep the chosen start time if it still forms a valid consecutive
    // chain for the new duration; only clear it when it no longer fits.
    if (selectedStartTime && !buildLessonChain(selectedStartTime, d, slotsForDate)) {
      setSelectedStartTime(undefined);
    }
    setError(null);
  }

  function handleSelectStartTime(st: string) {
    setSelectedStartTime(st);
    setError(null);
    setSuccess(false);
  }

  // ── Duration labels ───────────────────────────────────────────────────────
  // Returns "שעה / שעה וחצי / שעתיים …" for Hebrew, "1h / 1.5h …" for English.
  function durationLabel(mins: number): string {
    return formatDurationI18n(mins / 60, t);
  }

  // ── Loading ───────────────────────────────────────────────────────────────

  if (slotsLoading || bookingsLoading || isCourseLoading) {
    return <p className="text-base text-ink-3">{t("common.loading")}</p>;
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="space-y-4">
      <h1 className="mb-4 text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">
        {t("student.bookLesson")}
      </h1>

      {success && (
        <div className="rounded-tile-sm bg-green-50 px-4 py-3 text-[15px] font-medium text-status-green-ink">
          {t("booking.requestSent")}
        </div>
      )}

      {error && (
        <div className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
          {error}
        </div>
      )}

      {/* Calendar + Lesson picker */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Left: Calendar */}
        <Tile>
          <Calendar
            activeDates={activeDates}
            selectedDate={selectedDate}
            onSelectDate={handleSelectDate}
          />
          <p className="mt-3 text-center text-[13px] text-ink-3">
            {t("booking.pickDateFirst")}
          </p>
        </Tile>

        {/* Right: Duration + Start time */}
        <Tile>
          {!selectedDate ? (
            <div className="flex flex-1 flex-col items-center justify-center py-14 text-center">
              <Clock size={28} className="mb-3 text-ink-3" />
              <p className="text-base text-ink-3">{t("booking.pickDateFirst")}</p>
            </div>
          ) : (
            <div className="space-y-5">
              {/* Duration selector */}
              <div>
                <p className="mb-2 text-[13px] font-semibold text-ink-2">
                  {t("booking.duration")}
                </p>
                <div className="flex flex-wrap gap-1 rounded-tile-sm bg-black/[0.045] p-1">
                  {DURATIONS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => handleChangeDuration(d)}
                      className={
                        duration === d
                          ? "min-h-11 flex-1 whitespace-nowrap rounded-xl bg-white px-3 text-[15px] font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                          : "min-h-11 flex-1 whitespace-nowrap rounded-xl px-3 text-[15px] font-medium text-ink-2 transition-colors hover:text-ink"
                      }
                    >
                      {durationLabel(d)}
                    </button>
                  ))}
                </div>
              </div>

              {/* Start time picker */}
              <div>
                <p className="mb-2 text-[13px] font-semibold text-ink-2">
                  {t("booking.startTime")}
                </p>

                {startTimeOptions.length === 0 ? (
                  <p className="py-4 text-center text-base text-ink-3">
                    {t("booking.noSlotsForDate")}
                  </p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {startTimeOptions.map(({ slot, chain }) => {
                      const disabled = chain === null;
                      const selected = selectedStartTime === slot.start_time;
                      return (
                        <button
                          key={slot.id}
                          type="button"
                          disabled={disabled}
                          onClick={() => handleSelectStartTime(slot.start_time)}
                          className={
                            disabled
                              ? "min-h-11 cursor-not-allowed select-none rounded-xl text-[15px] tabular-nums text-ink-3/60 shadow-[inset_0_0_0_1px_rgba(29,29,31,0.08)]"
                              : selected
                                ? "min-h-11 rounded-xl bg-brand-600 text-[15px] font-semibold tabular-nums text-white"
                                : "min-h-11 rounded-xl bg-fill text-[15px] font-medium tabular-nums text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:scale-[.97] motion-reduce:transform-none"
                          }
                        >
                          {slot.start_time}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Warning when all start times are greyed out for this duration */}
                {startTimeOptions.length > 0 &&
                  startTimeOptions.every(({ chain }) => chain === null) && (
                    <p className="mt-2 text-[13px] font-medium text-status-amber-ink">
                      {t("booking.noSlotsForDuration", { min: duration })}
                    </p>
                  )}
              </div>
            </div>
          )}
        </Tile>
      </div>

      {/* Summary + submit (only when a full lesson is selected) */}
      {selectedStartTime && selectedChain && lessonEndTime && (
        <Tile>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-[22px] font-semibold text-ink">
              {t("booking.lessonSummary")}
            </h3>
            <button
              type="button"
              onClick={() => {
                setSelectedStartTime(undefined);
                setNote("");
                setError(null);
              }}
              className="min-h-11 rounded-full px-3 text-[15px] text-ink-2 transition-colors hover:bg-fill hover:text-ink"
            >
              {t("booking.clearAll")}
            </button>
          </div>

          {/* Lesson pill */}
          <div className="mb-4">
            <span dir="ltr" className="inline-flex flex-wrap items-center gap-2 rounded-full bg-brand-50 px-4 py-2 text-[15px] font-medium text-brand-700">
              <Clock size={15} className="flex-shrink-0" />
              <span className="font-medium">{formatDate(selectedDate!, locale)}</span>
              <span className="text-brand-300">·</span>
              <span className="font-semibold tabular-nums">
                {selectedStartTime}–{lessonEndTime}
              </span>
              <span className="text-brand-300">·</span>
              <span className="font-semibold">{durationLabel(duration)}</span>
            </span>
          </div>

          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("student.addNote")}
            className="mb-3 min-h-12 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />

          <button
            type="button"
            onClick={() => submitMutation.mutate()}
            disabled={submitMutation.isPending || isCourseLoading}
            className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:cursor-not-allowed disabled:opacity-50 motion-reduce:transform-none sm:w-auto sm:self-start"
          >
            <Send size={16} />
            {submitMutation.isPending
              ? t("student.sending")
              : t("booking.sendRequest")}
          </button>
        </Tile>
      )}

      {/* My bookings */}
      <Tile>
        <div className="mb-2 flex items-center gap-2">
          <h2 className="text-[22px] font-semibold text-ink">
            {t("student.myBookings")}
          </h2>
          {activeGroups.length > 0 && (
            <span className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-semibold text-ink-2">
              {activeGroups.length}
            </span>
          )}
        </div>

        {bookings.length === 0 ? (
          <p className="text-base text-ink-3">{t("student.noBookings")}</p>
        ) : (
          <div>
            {/* Active lessons */}
            {visibleActive.map((g) => (
              <div
                key={g.ids.join("-")}
                className="flex items-center justify-between gap-3 border-b border-hair py-3 last:border-b-0"
              >
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 flex-shrink-0 rounded-full ${
                    g.status === "approved" ? "bg-green-500" : "bg-amber-500"
                  }`}
                />
                <div className="min-w-0 flex-1">
                  {/* dir="ltr" on the summary line keeps the date · time ·
                      duration order visually intact in Hebrew UI — Hebrew
                      strong characters still render as RTL runs internally,
                      but the line as a whole reads left-to-right so the LTR
                      time range (18:00–20:00) is no longer scanned tail-first. */}
                  <p dir="ltr" className="text-base font-medium text-ink">
                    {formatDate(g.date, locale)}
                    {" · "}
                    <span dir="ltr" className="tabular-nums">{g.start_time}–{g.end_time}</span>
                    {g.hours >= 1 && (
                      <span className="ms-1.5 text-[13px] text-ink-2">
                        ({formatDurationI18n(g.hours, t)})
                      </span>
                    )}
                  </p>
                  <span
                    className={
                      g.status === "approved"
                        ? "text-[13px] font-semibold text-status-green-ink"
                        : "text-[13px] font-semibold text-status-amber-ink"
                    }
                  >
                    {t(`booking.${g.status}`)}
                  </span>
                  {g.teacher_note && (
                    <p className="mt-1 text-[15px] text-ink-2">
                      &ldquo;{g.teacher_note}&rdquo;
                    </p>
                  )}
                </div>
                {(g.status === "pending" || g.status === "approved") && (
                  <button
                    type="button"
                    onClick={() =>
                      cancelMutation.mutate(g.ids)
                    }
                    disabled={cancelMutation.isPending}
                    className="flex min-h-11 flex-shrink-0 items-center gap-1.5 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
                  >
                    <X size={15} className="text-status-red-ink" />
                    {t("student.cancelBooking")}
                  </button>
                )}
              </div>
            ))}

            {/* Show more / less */}
            {activeGroups.length > PAGE_SIZE && (
              <button
                type="button"
                onClick={() => setShowAllActive((v) => !v)}
                className="mt-2 min-h-11 w-full rounded-xl text-[15px] font-medium text-brand-700 transition-colors hover:bg-brand-50"
              >
                {showAllActive
                  ? t("common.showLess")
                  : `${t("common.showMore")} (${activeGroups.length - PAGE_SIZE})`}
              </button>
            )}

            {/* Empty active state */}
            {activeGroups.length === 0 && cancelledGroups.length > 0 && (
              <p className="py-1 text-base text-ink-3">{t("student.noBookings")}</p>
            )}

            {/* Cancelled / rejected — collapsible */}
            {cancelledGroups.length > 0 && (
              <div className={activeGroups.length > 0 ? "border-t border-hair pt-1" : ""}>
                <button
                  type="button"
                  onClick={() => setShowCancelled((v) => !v)}
                  className="flex min-h-11 w-full items-center gap-2 text-start text-[15px] text-ink-2 hover:text-ink"
                >
                  <span className={`transition-transform duration-150 ${showCancelled ? "rotate-90" : ""}`}>
                    ▶
                  </span>
                  {t("booking.cancelledLessons")}
                  <span className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-semibold">
                    {cancelledGroups.length}
                  </span>
                </button>
                {showCancelled && (
                  <div className="mt-1 space-y-1.5">
                    {cancelledGroups.map((g) => (
                      <div
                        key={g.ids.join("-")}
                        className="rounded-tile-sm bg-fill/60 px-4 py-3"
                      >
                        <p dir="ltr" className="text-[15px] font-medium text-ink-2">
                          {formatDate(g.date, locale)}
                          {" · "}
                          <span dir="ltr">{g.start_time}–{g.end_time}</span>
                          {g.hours >= 1 && (
                            <span className="ms-1.5 text-[13px] text-ink-3">
                              ({formatDurationI18n(g.hours, t)})
                            </span>
                          )}
                        </p>
                        <span className="text-[13px] text-ink-3">
                          {t(`booking.${g.status}`)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Tile>
    </div>
  );
}
