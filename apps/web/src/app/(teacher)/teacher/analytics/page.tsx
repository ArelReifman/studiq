"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useT, useLocaleStore } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { BarChart2, Search, ChevronDown, ChevronUp } from "lucide-react";

interface StudentActivityRow {
  student_id: string;
  full_name: string;
  courses: string[];
  login_count: number;
  login_dates: { date: string; count: number }[];
  last_login_at: string | null;
  supabase_last_sign_in_at: string | null;
  lesson_opened_count: number;
  last_lesson_opened_at: string | null;
  learning_map_opened_count: number;
  last_learning_map_opened_at: string | null;
  reflection_saved_count: number;
  last_reflection_saved_at: string | null;
  solution_uploaded_count: number;
  last_solution_uploaded_at: string | null;
}

type LessonEventType =
  | "lesson.opened"
  | "lesson.reflection_saved"
  | "lesson.solution_uploaded";

interface LessonEventRow {
  event_type: LessonEventType;
  lesson_id: string | null;
  lesson_title: string | null;
  occurred_at: string;
}

function formatDateTime(iso: string | null, locale: "he" | "en"): string {
  if (!iso) return "—";
  const d = new Date(iso.replace(" ", "T"));
  return (
    d.toLocaleDateString(locale) +
    " " +
    d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
  );
}

export default function AnalyticsPage() {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const [search, setSearch] = useState("");
  const [courseFilter, setCourseFilter] = useState("");

  const { data: rows = [], isLoading } = useQuery<StudentActivityRow[]>({
    queryKey: ["admin-analytics-overview"],
    queryFn: () => api.get("/admin-analytics/overview"),
  });

  const courseOptions = useMemo(
    () => Array.from(new Set(rows.flatMap((r) => r.courses))).sort(),
    [rows]
  );

  const sorted = [...rows]
    .filter((r) =>
      search.trim()
        ? r.full_name.toLowerCase().includes(search.trim().toLowerCase())
        : true
    )
    .filter((r) => (courseFilter ? r.courses.includes(courseFilter) : true))
    .sort((a, b) => {
      const aLast = a.supabase_last_sign_in_at ?? "";
      const bLast = b.supabase_last_sign_in_at ?? "";
      return bLast.localeCompare(aLast);
    });

  return (
    <div className="space-y-4">
      <div className="mb-8 motion-safe:animate-rise">
        <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">
          {t("analytics.title")}
        </h1>
        <p className="mt-1 text-base text-ink-2">{t("analytics.subtitle")}</p>
      </div>

      {rows.length > 0 && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search
              size={17}
              className="absolute start-4 top-1/2 -translate-y-1/2 text-ink-3"
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("analytics.searchByName")}
              className="min-h-12 w-full rounded-full border-0 bg-white pe-4 ps-11 text-base text-ink shadow-hair placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
          </div>
          {courseOptions.length > 0 && (
            <div className="relative">
              <select
                value={courseFilter}
                onChange={(e) => setCourseFilter(e.target.value)}
                className="min-h-12 w-full appearance-none rounded-full border-0 bg-white pe-11 ps-5 text-[15px] font-medium text-ink shadow-hair focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="">{t("analytics.allCourses")}</option>
                {courseOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
              />
            </div>
          )}
        </div>
      )}

      {isLoading ? (
        <p className="text-base text-ink-3">{t("common.loading")}</p>
      ) : rows.length === 0 ? (
        <div className="flex flex-col items-center rounded-tile bg-brand-50 px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-brand-600">
            <BarChart2 size={22} />
          </div>
          <p className="text-base text-ink-2">{t("analytics.noStudents")}</p>
        </div>
      ) : sorted.length === 0 ? (
        <div className="rounded-tile bg-white px-6 py-14 text-center shadow-hair">
          <p className="text-base text-ink-2">{t("analytics.noResults")}</p>
        </div>
      ) : (
        <Tile className="overflow-hidden px-0 py-2 max-sm:px-0">
          {/* Phones show name, last seen, lessons opened and the expander;
              logins and map opens join from the small-tablet width up. */}
          <div className="overflow-x-auto px-2 sm:px-6">
            <table className="w-full text-[15px] sm:min-w-[34rem]">
              <thead>
                <tr className="border-b border-hair text-start">
                  <th className="px-2 py-3 text-start text-[13px] sm:px-3 font-semibold text-ink-3">
                    {t("analytics.student")}
                  </th>
                  <th className="px-2 py-3 text-start text-[13px] sm:px-3 font-semibold text-ink-3">
                    {t("analytics.lastSeen")}
                  </th>
                  <th className="hidden px-2 py-3 text-center sm:px-3 text-[13px] font-semibold text-ink-3 sm:table-cell">
                    {t("analytics.logins")}
                  </th>
                  <th className="px-2 py-3 text-center text-[13px] sm:px-3 font-semibold text-ink-3">
                    {t("analytics.lessonsOpened")}
                  </th>
                  <th className="hidden px-2 py-3 text-center sm:px-3 text-[13px] font-semibold text-ink-3 sm:table-cell">
                    {t("analytics.mapOpened")}
                  </th>
                  <th className="w-12 px-1 py-3" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((s) => (
                  <StudentActivityRow key={s.student_id} row={s} locale={locale} />
                ))}
              </tbody>
            </table>
          </div>
        </Tile>
      )}
    </div>
  );
}

function StudentActivityRow({
  row,
  locale,
}: {
  row: StudentActivityRow;
  locale: "he" | "en";
}) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const stale =
    !row.supabase_last_sign_in_at ||
    Date.now() - new Date(row.supabase_last_sign_in_at).getTime() >
      30 * 24 * 60 * 60 * 1000;

  const { data: lessonEvents = [], isLoading: lessonEventsLoading } = useQuery<
    LessonEventRow[]
  >({
    queryKey: ["admin-analytics-lesson-events", row.student_id],
    queryFn: () =>
      api.get(`/admin-analytics/students/${row.student_id}/lesson-events`),
    enabled: expanded && row.lesson_opened_count > 0,
  });

  const lessonOpens = lessonEvents.filter(
    (ev) => ev.event_type === "lesson.opened"
  );

  return (
    <>
      <tr className="border-b border-hair transition-colors last:border-0 hover:bg-fill/60">
        <td className="px-2 py-3 sm:px-3">
          <p className="font-semibold text-ink">{row.full_name}</p>
          {row.courses.length > 0 && (
            <p className="mt-0.5 text-[13px] text-ink-3">
              {row.courses.join(" · ")}
            </p>
          )}
        </td>
        <td
          className={`px-2 py-3 tabular-nums sm:px-3 ${stale ? "font-medium text-status-red-ink" : "text-ink-2"}`}
          title={
            row.login_dates.length
              ? `${t("analytics.loginHistory")}: ${row.login_dates
                  .map((d) => `${formatDateTime(d.date, locale)} (${d.count})`)
                  .join(", ")}`
              : undefined
          }
        >
          {row.supabase_last_sign_in_at
            ? formatDateTime(row.supabase_last_sign_in_at, locale)
            : t("analytics.never")}
        </td>
        <td className="hidden px-2 py-3 text-center sm:px-3 font-semibold tabular-nums text-ink sm:table-cell">
          {row.login_count}
        </td>
        <td className="px-2 py-3 text-center font-semibold sm:px-3 tabular-nums text-ink">
          {row.lesson_opened_count}
        </td>
        <td className="hidden px-2 py-3 text-center sm:px-3 font-semibold tabular-nums text-ink sm:table-cell">
          {row.learning_map_opened_count}
        </td>
        <td className="px-1 py-1 text-center">
          {row.lesson_opened_count > 0 && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-brand-700"
              aria-label={t("analytics.lessonsOpened")}
            >
              {expanded ? (
                <ChevronUp size={18} />
              ) : (
                <ChevronDown size={18} />
              )}
            </button>
          )}
        </td>
      </tr>
      {expanded && (
        <tr className="bg-fill/60">
          <td colSpan={6} className="px-4 py-3">
            {lessonEventsLoading ? (
              <p className="text-[13px] text-ink-3">{t("common.loading")}</p>
            ) : (
              <ul className="space-y-1">
                {lessonOpens.map((ev, i) => (
                  <li
                    key={i}
                    className="flex min-h-9 items-center justify-between gap-3 text-[15px] text-ink"
                  >
                    <span>{ev.lesson_title ?? ev.lesson_id ?? "—"}</span>
                    <span className="whitespace-nowrap text-[13px] tabular-nums text-ink-3">
                      {formatDateTime(ev.occurred_at, locale)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
