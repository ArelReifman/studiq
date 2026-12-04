"use client";

import { useStudentCourse } from "@/hooks/use-student-course";
import { useT } from "@/i18n";
import { ChevronDown } from "lucide-react";

/**
 * Renders a course picker when the student is enrolled in more than one
 * active course. Returns null for 0/1 courses and while loading.
 *
 * Presentational: all state lives in useStudentCourse (URL + React Query).
 * No props needed — the hook owns URL reading and writing.
 */
export function CourseSelector({ compact = false }: { compact?: boolean } = {}) {
  const { courses, isLoading, isError, hasMultipleCourses, displayCourseId, setSelectedCourseId } =
    useStudentCourse();
  const t = useT();

  // Show nothing while loading, on error, or when there is only one course.
  if (isLoading || isError || !hasMultipleCourses) return null;

  // Compact: a pill in the top bar. Same select, same handler; the label is
  // kept for screen readers only.
  if (compact) {
    return (
      <div className="relative">
        <label htmlFor="student-course-selector-top" className="sr-only">
          {t("student.courseLabel")}
        </label>
        {/* Our own chevron: the native arrow sits on the pill's edge in RTL. */}
        <select
          id="student-course-selector-top"
          value={displayCourseId ?? ""}
          onChange={(e) => setSelectedCourseId(e.target.value)}
          className="h-9 max-w-32 cursor-pointer appearance-none truncate rounded-full border border-hair bg-white pe-9 ps-3 text-sm font-medium text-ink focus:outline-none focus:ring-2 focus:ring-brand-500 lg:max-w-44"
        >
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <ChevronDown
          size={15}
          className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2 text-ink-3"
        />
      </div>
    );
  }

  return (
    <div className="px-3 pb-2 pt-4">
      <label
        htmlFor="student-course-selector"
        className="mb-1.5 block select-none text-[13px] font-semibold text-ink-3"
      >
        {t("student.courseLabel")}
      </label>
      <div className="relative">
        <select
          id="student-course-selector"
          value={displayCourseId ?? ""}
          onChange={(e) => setSelectedCourseId(e.target.value)}
          className="min-h-11 w-full cursor-pointer appearance-none rounded-field border-0 bg-fill pe-11 ps-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
        >
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <ChevronDown
          size={16}
          className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
        />
      </div>
    </div>
  );
}
