"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { useT } from "@/i18n";
import {
  groupConsecutiveBookings,
  formatDurationI18n,
  getGroupAttendance,
} from "@/lib/booking-grouping";
import { getIsraelToday, getIsraelTomorrow } from "@/lib/time";
import {
  CalendarCheck,
  Clock,
  CheckCircle2,
  ChevronLeft,
  BookOpen,
  ArrowRight,
  Users,
} from "lucide-react";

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
  created_at: string;
  student_name: string;
  student_id: string;
  /** Course associated with this lesson. Null for legacy lessons. */
  course_id?: string | null;
  /** GCal event id — needed so groupConsecutiveBookings splits distinct lessons. */
  gcal_event_id?: string | null;
}

interface HomeworkSubmission {
  id: string;
  title: string;
  file_url: string;
  file_name: string | null;
  created_at: string;
  student_id: string;
  student_name: string;
}

interface StudentRow {
  id: string;
  full_name: string;
  unreviewed_difficulties: number;
}

function hasLessonEnded(date: string, endTime: string): boolean {
  return new Date(`${date}T${endTime}:00`).getTime() <= Date.now();
}

function formatTime(t: string) {
  return t.slice(0, 5);
}

export default function TeacherDashboard() {
  const t = useT();

  const { data: bookings = [] } = useQuery<BookingRow[]>({
    queryKey: ["bookings", "requests"],
    queryFn: () => api.get("/bookings/requests"),
  });

  const { data: submissions = [] } = useQuery<HomeworkSubmission[]>({
    queryKey: ["homework", "pending-submissions"],
    queryFn: () => api.get("/homework/pending-submissions"),
  });

  const { data: students = [] } = useQuery<StudentRow[]>({
    queryKey: ["students"],
    queryFn: () => api.get("/students"),
  });

  // Israel-local dates — bookings.date is stored as YYYY-MM-DD in Israel time,
  // so comparing against UTC's "today" drifts at night (~22:00–02:00 UTC).
  const today = getIsraelToday();
  const tomorrow = getIsraelTomorrow();

  // ── Action items ────────────────────────────────────────────────────────────
  const pendingRequests = useMemo(
    () =>
      groupConsecutiveBookings(
        bookings.filter(
          (b) => b.status === "pending" || b.status === "cancel_requested"
        )
      ),
    [bookings]
  );

  const attendanceNeeded = useMemo(
    () =>
      groupConsecutiveBookings(
        bookings.filter(
          (b) => b.status === "approved" && hasLessonEnded(b.date, b.end_time)
        )
      ).filter((g) => getGroupAttendance(g) === null),
    [bookings]
  );

  const studentsNeedingAttention = useMemo(
    () => students.filter((s) => s.unreviewed_difficulties > 0),
    [students]
  );

  // ── Today / tomorrow schedule ───────────────────────────────────────────────
  const todayGroups = useMemo(
    () =>
      groupConsecutiveBookings(
        bookings.filter((b) => b.status === "approved" && b.date === today)
      ).sort((a, b) => a.start_time.localeCompare(b.start_time)),
    [bookings, today]
  );

  const tomorrowGroups = useMemo(
    () =>
      groupConsecutiveBookings(
        bookings.filter((b) => b.status === "approved" && b.date === tomorrow)
      ).sort((a, b) => a.start_time.localeCompare(b.start_time)),
    [bookings, tomorrow]
  );

  const totalActionItems =
    pendingRequests.length +
    attendanceNeeded.length +
    studentsNeedingAttention.length;
  const totalWithSubmissions = totalActionItems + submissions.length;

  // The hero shows the next lesson of today that has not ended yet.
  const nextToday = todayGroups.find((g) => !hasLessonEnded(g.date, g.end_time));

  // One row recipe for everything in "waiting for you": a status dot, the
  // sentence, and a chevron when it leads somewhere.
  const actionRow =
    "flex min-h-12 items-center gap-3 border-b border-hair py-2.5 text-base text-ink last:border-b-0";
  const actionLink = `${actionRow} -mx-2 rounded-xl px-2 transition-colors duration-150 ease-soft hover:bg-fill`;
  const chevron = (
    <ChevronLeft size={18} className="ms-auto flex-shrink-0 text-ink-3 ltr:rotate-180" />
  );
  const dot = (color: string) => (
    <span className={`h-2 w-2 flex-shrink-0 rounded-full ${color}`} aria-hidden="true" />
  );

  return (
    <div>
      <h1 className="mb-8 text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">
        {t("teacher.dashboard")}
      </h1>

      <div className="grid gap-3 md:gap-6 lg:grid-cols-[1.25fr_1fr]">
        {/* ── Next lesson today ───────────────────────────────────────────── */}
        <Tile variant="hero" className="min-h-[240px] motion-safe:animate-rise sm:p-7">
          <div className="flex items-center gap-1.5 text-[13px] font-medium text-white/95">
            <Clock size={15} />
            {t("teacher.nextToday")}
          </div>
          {nextToday ? (
            <div className="mt-auto pt-8">
              <div className="text-[34px] font-bold leading-none tabular-nums sm:text-5xl">
                <span dir="ltr">{formatTime(nextToday.start_time)}</span>
              </div>
              <div className="mt-3 text-xl font-semibold">{nextToday.student_name}</div>
              <div className="mt-1 text-base text-white/95">
                <span dir="ltr">
                  {formatTime(nextToday.start_time)}–{formatTime(nextToday.end_time)}
                </span>
                {nextToday.hours >= 1 && <> · {formatDurationI18n(nextToday.hours, t)}</>}
              </div>
            </div>
          ) : (
            <p className="mt-auto pt-8 text-xl font-semibold">{t("teacher.noMoreToday")}</p>
          )}
        </Tile>

        {/* ── Waiting for you ─────────────────────────────────────────────── */}
        <Tile>
          <div className="mb-2 flex items-center gap-2">
            <h2 className="text-[13px] font-semibold text-ink-2">
              {t("teacher.actionRequired")}
            </h2>
            {totalWithSubmissions > 0 && (
              <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-red-50 px-1.5 text-[13px] font-semibold text-status-red-ink">
                {totalWithSubmissions}
              </span>
            )}
          </div>

          {totalWithSubmissions === 0 ? (
            <div className="flex flex-1 items-center gap-2 py-4 text-base font-medium text-status-green-ink">
              <CheckCircle2 size={18} className="flex-shrink-0" />
              {t("teacher.allClear")}
            </div>
          ) : (
            <div>
              {/* Pending lesson / cancel requests */}
              {pendingRequests.length > 0 && (
                <Link href="/teacher/approvals" className={actionLink}>
                  {dot("bg-amber-500")}
                  <span>
                    {pendingRequests.length === 1
                      ? t("teacher.pendingRequestsSingle")
                      : t("teacher.pendingRequestsPlural", {
                          count: pendingRequests.length,
                        })}
                  </span>
                  {chevron}
                </Link>
              )}

              {/* Attendance not yet marked */}
              {attendanceNeeded.length > 0 && (
                <Link href="/teacher/schedule" className={actionLink}>
                  {dot("bg-brand-600")}
                  <span>
                    {attendanceNeeded.length === 1
                      ? t("teacher.attendanceNeededSingle")
                      : t("teacher.attendanceNeededPlural", {
                          count: attendanceNeeded.length,
                        })}
                  </span>
                  {chevron}
                </Link>
              )}

              {/* Unreviewed difficulties — one row per student */}
              {studentsNeedingAttention.map((s) => (
                <Link key={s.id} href={`/teacher/students/${s.id}`} className={actionLink}>
                  {dot("bg-[#d70015]")}
                  <span className="min-w-0">
                    <span className="font-medium">{s.full_name}</span>
                    <span className="text-ink-2">
                      {" · "}
                      {t("teacher.unreviewedDifficulties", {
                        count: s.unreviewed_difficulties,
                      })}
                    </span>
                  </span>
                  {chevron}
                </Link>
              ))}

              {/* Homework submissions */}
              {submissions.length > 0 && (
                <div className={actionRow}>
                  {dot("bg-violet-500")}
                  <span>
                    {submissions.length === 1
                      ? t("teacher.submissionsSingle", {
                          name: submissions[0]!.student_name,
                        })
                      : t("teacher.submissionsPlural", {
                          count: submissions.length,
                        })}
                  </span>
                </div>
              )}
            </div>
          )}
        </Tile>
      </div>

      {/* ── Today & tomorrow ─────────────────────────────────────────────── */}
      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 md:mt-6 md:gap-6">
        {(
          [
            { key: "today", groups: todayGroups, title: t("teacher.todayLessons"), empty: t("teacher.noTodayLessons"), chip: "bg-brand-50 text-brand-700" },
            { key: "tomorrow", groups: tomorrowGroups, title: t("teacher.tomorrowLessons"), empty: t("teacher.noTomorrowLessons"), chip: "bg-fill text-ink-2" },
          ] as const
        ).map((day) => (
          <Tile key={day.key}>
            <div className="mb-2 flex items-center gap-2">
              <CalendarCheck size={16} className="text-ink-3" />
              <h2 className="text-[13px] font-semibold text-ink-2">{day.title}</h2>
              {day.groups.length > 0 && (
                <span className="text-[13px] font-semibold tabular-nums text-ink-3">
                  {day.groups.length}
                </span>
              )}
            </div>
            {day.groups.length === 0 ? (
              <p className="py-2 text-base text-ink-3">{day.empty}</p>
            ) : (
              <div>
                {day.groups.map((g) => (
                  <div
                    key={g.key}
                    className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair py-2.5 last:border-b-0"
                  >
                    <span className="text-base font-medium text-ink">{g.student_name}</span>
                    <span className="ms-auto flex items-center gap-2">
                      {g.hours >= 1 && (
                        <span className="text-[13px] text-ink-3">
                          {formatDurationI18n(g.hours, t)}
                        </span>
                      )}
                      <span
                        className={`rounded-lg px-2 py-0.5 text-[13px] font-semibold tabular-nums ${day.chip}`}
                        dir="ltr"
                      >
                        {formatTime(g.start_time)}–{formatTime(g.end_time)}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Tile>
        ))}
      </div>

      {/* ── Quick nav ──────────────────────────────────────────────────────── */}
      {students.length > 0 && (
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Link href="/teacher/schedule" className={quickLink}>
            <CalendarCheck size={16} />
            {t("teacher.schedule")}
          </Link>
          <Link href="/teacher/approvals" className={quickLink}>
            <Clock size={16} />
            {t("approvals.navLabel")}
          </Link>
          <Link href="/teacher/students" className={quickLink}>
            <Users size={16} />
            {t("teacher.students")}
          </Link>
        </div>
      )}

      {/* Empty state — no students at all */}
      {students.length === 0 && (
        <Tile variant="soft" className="mt-6 items-center py-10 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-brand-600">
            <Users size={22} />
          </div>
          <h3 className="mb-1 text-xl font-semibold text-ink">
            {t("teacher.noStudentsTitle")}
          </h3>
          <p className="mx-auto mb-5 max-w-sm text-base text-ink-2">
            {t("teacher.noStudentsBody")}
          </p>
          <div className="inline-flex flex-wrap items-center justify-center gap-2">
            <Link
              href="/teacher/courses"
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-colors duration-150 ease-soft hover:bg-brand-700"
            >
              <BookOpen size={16} />
              {t("teacher.noStudentsCtaCourses")}
            </Link>
            <Link href="/teacher/approvals" className={quickLink}>
              {t("teacher.noStudentsCtaApprovals")}
              <ArrowRight size={16} className="rtl:rotate-180" />
            </Link>
          </div>
        </Tile>
      )}
    </div>
  );
}

// Quiet secondary pill for the links under the tiles.
const quickLink =
  "inline-flex min-h-11 items-center gap-2 rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-colors duration-150 ease-soft hover:bg-gray-200";
