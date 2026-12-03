"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { Badge } from "@/components/ui/badge";
import { formatDate } from "@/lib/utils";
import { useStudentCourse } from "@/hooks/use-student-course";
import type { LessonSession, HomeworkItem, TodoItem } from "@studiq/types";
import { BookOpen, ArrowUpLeft, History, Map, CalendarDays, ChevronLeft } from "lucide-react";

export default function StudentDashboard() {
  const user = useAuthStore((s) => s.user);
  const t = useT();

  // selectedCourseId is undefined only for a 0-active-course student. Lessons
  // query waits for course context so we never see an unscoped flash before
  // selectedCourseId is resolved.
  const {
    courses,
    selectedCourseId,
    displayCourseId,
    hasMultipleCourses,
    setSelectedCourseId,
    isLoading: isCourseLoading,
  } = useStudentCourse();

  const { data: lessons = [], isLoading: isLessonsLoading } = useQuery<LessonSession[]>({
    queryKey: ["lessons", selectedCourseId ?? "all"],
    queryFn: () =>
      api.get(
        selectedCourseId ? `/lessons?course_id=${selectedCourseId}` : `/lessons`
      ),
    enabled: !isCourseLoading,
  });

  const isLoading = isCourseLoading || isLessonsLoading;

  const activeLesson = lessons.find((l) => l.status === "active") ?? lessons[0];
  // Everything that isn't the currently-rendered active lesson is "history" —
  // shown lower on the same page (no separate /student/lessons screen).
  const pastLessons = lessons.filter((l) => l.id !== activeLesson?.id);

  const { data: homework = [] } = useQuery<HomeworkItem[]>({
    queryKey: ["homework", activeLesson?.id ?? ""],
    queryFn: () => api.get(`/homework?lesson_id=${activeLesson!.id}`),
    enabled: !!activeLesson,
  });

  const { data: todos = [] } = useQuery<TodoItem[]>({
    queryKey: ["todos", activeLesson?.id ?? ""],
    queryFn: () => api.get(`/todos?lesson_id=${activeLesson!.id}`),
    enabled: !!activeLesson,
  });

  // Rendered above every branch below (loading, empty, full) whenever the
  // student has more than one active course — so switching to a course with
  // no lessons yet never strands the student without a way back to the
  // other course. Same underlying state as the sidebar CourseSelector.
  const courseTabs = hasMultipleCourses && (
    <div className="mb-5 inline-flex max-w-full flex-wrap gap-1 rounded-tile-sm bg-black/[0.045] p-1">
      {courses.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => setSelectedCourseId(c.id)}
          className={`min-h-11 rounded-xl px-4 text-[15px] font-medium transition-colors duration-150 ease-soft ${
            c.id === displayCourseId
              ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
              : "text-ink-2 hover:text-ink"
          }`}
        >
          {c.name}
        </button>
      ))}
    </div>
  );

  if (isLoading) {
    return (
      <div>
        {courseTabs}
        <div className="flex h-64 items-center justify-center text-base text-ink-3">
          {t("common.loading")}
        </div>
      </div>
    );
  }

  if (lessons.length === 0) {
    return (
      <div>
        {courseTabs}
        <Tile variant="hero" className="min-h-[50vh] items-center justify-center px-6 text-center motion-safe:animate-rise">
          <BookOpen size={40} className="mb-4 text-white/90" />
          <h2 className="mb-2 text-[26px] font-semibold text-white">
            {t("student.firstLesson")}
          </h2>
          <p className="mb-6 max-w-md text-base text-white/95">
            {t("student.firstLessonSub")}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Link
              href="/student/map"
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-white px-6 text-base font-medium text-ink transition-[transform] duration-150 ease-soft active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
            >
              <Map size={16} />
              {t("student.openMap")}
            </Link>
            <Link
              href="/student/book"
              className="inline-flex min-h-11 items-center gap-2 rounded-full bg-[rgba(17,18,40,0.2)] px-6 text-base font-medium text-white transition-[transform] duration-150 ease-soft active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
            >
              <CalendarDays size={16} />
              {t("student.bookLesson")}
            </Link>
          </div>
        </Tile>
      </div>
    );
  }

  const completedHw = homework.filter((h) => h.status === "completed").length;
  const totalHw = homework.length;
  const completedTodos = todos.filter((td) => td.status === "completed").length;
  const totalTodos = todos.length;
  const progress =
    totalHw + totalTodos > 0
      ? Math.round(
          ((completedHw + completedTodos) / (totalHw + totalTodos)) * 100
        )
      : 0;

  const firstName = (user?.full_name?.split(" ")[0] ?? "").replace(/^\w/, (c) => c.toUpperCase());

  return (
    <div>
      <h1 className="mb-1 text-[34px] font-bold leading-tight text-ink sm:text-5xl">
        {t("student.welcomeBack", { name: firstName })}
      </h1>
      <p className="mb-6 text-base text-ink-2">{t("student.currentLesson")}</p>

      {courseTabs}

      {/* Summary card only — material, solution upload, tasks, and feedback
          all live on the dedicated lesson page to avoid duplicating the same
          UI here and on /student/lessons/[id]. */}
      {activeLesson && (
        <Link
          href={`/student/lessons/${activeLesson.id}`}
          className="group mb-4 flex min-h-[240px] flex-col rounded-tile bg-hero p-6 text-white transition-[transform,box-shadow] duration-[120ms] ease-soft hover:-translate-y-0.5 hover:shadow-lift active:translate-y-px active:scale-[.985] motion-safe:animate-rise motion-reduce:transform-none sm:p-7"
        >
          <div className="flex items-start justify-between gap-3">
            <span className="inline-flex items-center rounded-full bg-[rgba(17,18,40,0.2)] px-2.5 py-1 text-[13px] font-medium">
              {t("student.activeLesson")}
            </span>
            <span className="text-[13px] tabular-nums text-white/95">
              {formatDate(activeLesson.generated_at)}
            </span>
          </div>
          <h2 className="mt-auto pt-8 text-[26px] font-semibold leading-tight sm:text-3xl">
            {activeLesson.title}
          </h2>
          {activeLesson.description && (
            <p className="mt-1 text-base text-white/95">
              {activeLesson.description}
            </p>
          )}
          <div className="mt-5 flex items-center gap-3">
            <span className="text-[13px] text-white/95">{t("student.progressLabel")}</span>
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/25">
              <div
                className="h-full rounded-full bg-white transition-[width] duration-500 ease-soft"
                style={{ width: `${progress}%` }}
              />
            </div>
            <span className="text-base font-semibold tabular-nums">{progress}%</span>
          </div>
          <span className="mt-4 inline-flex items-center gap-1.5 self-start text-[15px] font-medium">
            {t("student.openLesson")}
            <ArrowUpLeft size={16} className="ltr:-scale-x-100" />
          </span>
        </Link>
      )}

      {/* Lesson history (merged from former /student/lessons page) */}
      {pastLessons.length > 0 && (
        <Tile>
          <div className="mb-2 flex items-center gap-2">
            <History size={18} className="text-ink-2" />
            <h3 className="text-[22px] font-semibold text-ink">
              {t("student.history")}
            </h3>
            <span className="ms-auto text-[13px] text-ink-3">
              {t("lessons.count", { count: pastLessons.length })}
            </span>
          </div>
          <div>
            {pastLessons.map((lesson) => (
              <Link
                key={lesson.id}
                href={`/student/lessons/${lesson.id}`}
                className="-mx-2 flex min-h-14 items-center rounded-xl border-b border-hair px-2 py-2 transition-colors last:border-b-0 hover:bg-fill/60"
              >
                  <div className="flex w-full items-center justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex items-center gap-2">
                        <Badge
                          variant={
                            lesson.status === "completed"
                              ? "success"
                              : lesson.status === "active"
                                ? "default"
                                : "neutral"
                          }
                        >
                          {t(`status.${lesson.status}`)}
                        </Badge>
                        {lesson.ai_generated && (
                          <Badge variant="neutral">AI</Badge>
                        )}
                      </div>
                      <h4 className="truncate text-base font-medium text-ink">
                        {lesson.title}
                      </h4>
                    </div>
                    <span className="flex-shrink-0 text-[13px] tabular-nums text-ink-3">
                      {formatDate(lesson.generated_at)}
                    </span>
                    <ChevronLeft size={16} className="flex-shrink-0 text-ink-3 ltr:rotate-180" />
                  </div>
              </Link>
            ))}
          </div>
        </Tile>
      )}
    </div>
  );
}
