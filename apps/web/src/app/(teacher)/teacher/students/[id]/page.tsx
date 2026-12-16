"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate, formatPercent } from "@/lib/utils";
import type { LessonSession, DifficultyReport, StudentAiProfile, StudentReport } from "@studiq/types";
import { ArrowLeft, AlertTriangle, Sparkles, Trash2, MessageSquare, Map, ClipboardCheck, RotateCw, ArrowUp, CheckCircle2, ExternalLink, Check, FileBarChart2, BookPlus, Archive, Lock, LockOpen } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { CreateLessonModal } from "@/components/teacher/create-lesson-modal";
import { LessonFormModal } from "@/components/teacher/LessonFormModal";
import { LessonReviewModal } from "@/components/teacher/lesson-review-modal";
import { StudentContextCard } from "@/components/teacher/student-context-card";
import { StudentBriefingCard } from "@/components/teacher/student-briefing-card";
import { DeleteStudentDialog } from "@/components/teacher/delete-student-dialog";
import { LockStudentDialog } from "@/components/teacher/lock-student-dialog";
import { useTeacherStudentCourse } from "@/hooks/use-teacher-student-course";

interface StudentDetail {
  id: string;
  full_name: string;
  grade_level: string | null;
  email: string;
  background_note: string | null;
  next_session_briefing: string | null;
  primary_course_id: string | null;
  // Access state. lock_reason is set when the teacher locked the student by
  // hand (they wait on the pending page until approved again).
  status: "pending" | "approved" | "rejected";
  lock_reason: string | null;
  locked_at: string | null;
  // Active courses returned by the API (already filtered server-side to
  // is_active = true). Drives the active-courses card + archive flow.
  courses: { id: string; name: string }[];
}

interface Course {
  id: string;
  name: string;
}

export default function StudentDetailPage() {
  const { id } = useParams<{ id: string }>();
  const t = useT();
  const qc = useQueryClient();
  const [showCreateLesson, setShowCreateLesson] = useState(false);
  const [showScheduleLesson, setShowScheduleLesson] = useState(false);
  const [reviewLesson, setReviewLesson] = useState<LessonSession | null>(null);
  const [showAddCourse, setShowAddCourse] = useState(false);
  const [addCourseError, setAddCourseError] = useState<string | null>(null);
  const [addCourseSuccess, setAddCourseSuccess] = useState(false);
  const [selectedCourseId, setSelectedCourseId] = useState("");

  // Archive course flow state. Two-step:
  //   1. archiveTarget set, archiveFutureCount === null → initial confirmation
  //   2. 409 with futureCount → archiveFutureCount populated → "archive anyway"
  // Cancelling resets all three.
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; name: string } | null>(null);
  const [archiveFutureCount, setArchiveFutureCount] = useState<number | null>(null);
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [archiveSuccess, setArchiveSuccess] = useState(false);

  const router = useRouter();
  const [showDeleteStudent, setShowDeleteStudent] = useState(false);
  const [showLockStudent, setShowLockStudent] = useState(false);

  const { data: student } = useQuery<StudentDetail>({
    queryKey: ["students", id],
    queryFn: () => api.get(`/students/${id}`),
  });

  // View-scoped course selector — which of the student's active courses the
  // teacher is currently looking at. Reuses student.courses (already
  // fetched above), no separate request.
  const { hasMultipleCourses, selectedCourseId: viewCourseId, setSelectedCourseId: setViewCourseId } =
    useTeacherStudentCourse(id, student?.courses ?? []);

  const { data: profile } = useQuery<StudentAiProfile>({
    queryKey: ["students", id, "profile", viewCourseId ?? "all"],
    queryFn: () =>
      api.get(
        viewCourseId ? `/students/${id}/profile?course_id=${viewCourseId}` : `/students/${id}/profile`
      ),
  });

  const { data: lessons = [] } = useQuery<LessonSession[]>({
    queryKey: ["lessons", { student_id: id, course_id: viewCourseId ?? "all" }],
    queryFn: () =>
      api.get(
        viewCourseId
          ? `/lessons?student_id=${id}&course_id=${viewCourseId}`
          : `/lessons?student_id=${id}`
      ),
  });

  const { data: difficulties = [] } = useQuery<(DifficultyReport & { student_name: string })[]>({
    queryKey: ["difficulties", { student_id: id }],
    queryFn: () => api.get(`/difficulties?student_id=${id}`),
  });

  const { data: reports = [] } = useQuery<StudentReport[]>({
    queryKey: ["reports", { student_id: id }],
    queryFn: () => api.get(`/reports?student_id=${id}`),
  });

  const { data: allCourses = [] } = useQuery<Course[]>({
    queryKey: ["courses"],
    queryFn: () => api.get("/courses"),
    enabled: showAddCourse,
  });

  const addCourse = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (course_id: string) =>
      api.post(`/students/${id}/courses`, { course_id }),
    onSuccess: () => {
      setAddCourseSuccess(true);
      setAddCourseError(null);
      qc.invalidateQueries({ queryKey: ["students", id] });
      // The roster shows each student's courses (cards + course filter).
      qc.invalidateQueries({ queryKey: ["students"], exact: true });
      // The map's course is derived from the student's assignments, so a new
      // course can change what the map shows — refresh it too.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      setTimeout(() => {
        setShowAddCourse(false);
        setAddCourseSuccess(false);
        setSelectedCourseId("");
      }, 1500);
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : "";
      if (msg.includes("409") || msg.toLowerCase().includes("already")) {
        setAddCourseError(t("teacher.courseAlreadyAssigned"));
      } else {
        setAddCourseError(msg || t("error.updateProfile"));
      }
    },
  });

  // Archive (soft-disable) a course for this student.
  // Uses raw fetch (not the shared api client) because we need to read the
  // structured 409 body — specifically `futureCount` — which the shared
  // client's error helper folds into a plain Error.message and loses.
  const archiveCourse = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: async ({ courseId, force }: { courseId: string; force: boolean }) => {
      const token = useAuthStore.getState().token;
      const apiUrl = process.env["NEXT_PUBLIC_API_URL"] ?? "/api";
      const qs = force ? "?force=true" : "";
      const res = await fetch(
        `${apiUrl}/students/${id}/courses/${courseId}/archive${qs}`,
        {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "XMLHttpRequest",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          credentials: "include",
        }
      );
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        futureCount?: number;
      };
      if (!res.ok) {
        const err = new Error(body.error ?? `HTTP ${res.status}`) as Error & {
          status?: number;
          futureCount?: number;
        };
        err.status = res.status;
        if (typeof body.futureCount === "number") err.futureCount = body.futureCount;
        throw err;
      }
      return body;
    },
    onSuccess: () => {
      // Refetch the student so the archived course drops out of the active
      // list everywhere on the page — including LessonFormModal's picker
      // (which keys off the same query).
      qc.invalidateQueries({ queryKey: ["students", id] });
      // The roster shows each student's courses (cards + course filter).
      qc.invalidateQueries({ queryKey: ["students"], exact: true });
      // Archiving a course can change the map's derived course — refresh it.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      setArchiveSuccess(true);
      setArchiveFutureCount(null);
      setArchiveError(null);
      // Close after a short success indicator (mirrors addCourse UX).
      setTimeout(() => {
        setArchiveTarget(null);
        setArchiveSuccess(false);
      }, 1500);
    },
    onError: (err) => {
      const e = err as Error & { status?: number; futureCount?: number };
      // 409 + futureCount → switch the dialog into "archive anyway" state.
      // The teacher must re-confirm before we retry with force=true.
      if (e.status === 409 && typeof e.futureCount === "number") {
        setArchiveFutureCount(e.futureCount);
        setArchiveError(null);
        return;
      }
      setArchiveError(e.message || t("error.updateProfile"));
    },
  });

  const generateReport = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: () => api.post("/reports/generate", { student_id: id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["reports", { student_id: id }] }),
    onError: (err) => alert(err instanceof Error ? err.message : t("error.generateReport")),
  });

  const deleteReport = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (reportId: string) => api.delete(`/reports/${reportId}`),
    onMutate: async (reportId) => {
      const queryKey = ["reports", { student_id: id }];
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<StudentReport[]>(queryKey);
      qc.setQueryData<StudentReport[]>(queryKey, (old = []) =>
        old.filter((r) => r.id !== reportId)
      );
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      qc.setQueryData(["reports", { student_id: id }], ctx?.prev);
      alert(err instanceof Error ? err.message : t("error.deleteReport"));
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["reports", { student_id: id }] }),
  });

  // Mark a difficulty report reviewed. Optimistic — flip the row's
  // `reviewed` flag locally so the card disappears instantly. On error we
  // revert and show the message.
  const markReviewed = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (reportId: string) =>
      api.patch(`/difficulties/${reportId}`, { reviewed: true }),
    onMutate: async (reportId) => {
      const queryKey = ["difficulties", { student_id: id }];
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData<(DifficultyReport & { student_name: string })[]>(queryKey);
      qc.setQueryData<(DifficultyReport & { student_name: string })[]>(
        queryKey,
        (old = []) => old.map((d) => (d.id === reportId ? { ...d, reviewed: true } : d))
      );
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      qc.setQueryData(["difficulties", { student_id: id }], ctx?.prev);
      alert(err instanceof Error ? err.message : t("error.markReviewed"));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["difficulties"] });
      // Refresh the dashboard counter too so the "needs attention" strip updates.
      qc.invalidateQueries({ queryKey: ["students"] });
    },
  });

  const deleteLesson = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (lessonId: string) => api.delete(`/lessons/${lessonId}`),
    onMutate: async (lessonId) => {
      // The list is cached per course view (["lessons", { student_id, course_id }]).
      // Partial key match hides the lesson in every view of this student.
      const filters = { queryKey: ["lessons", { student_id: id }] };
      await qc.cancelQueries(filters);
      const prev = qc.getQueriesData<LessonSession[]>(filters);
      qc.setQueriesData<LessonSession[]>(filters, (old) =>
        old?.filter((l) => l.id !== lessonId)
      );
      return { prev };
    },
    onError: (err, _vars, ctx) => {
      for (const [key, data] of ctx?.prev ?? []) qc.setQueryData(key, data);
      alert(err instanceof Error ? err.message : t("studentDetail.deleteFailed"));
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["lessons"] });
      // Deleting a lesson changes the topic's lessons_total / progress /
      // latest_lesson_id — refresh the map so the topic action flips back
      // from "open lesson" to "create lesson" when the last one is gone.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      // Student card stats (completion rate, weak topics) recompute.
      qc.invalidateQueries({ queryKey: ["students"] });
    },
  });

  // Deletes the student for good: rows, files, upcoming calendar lessons and
  // the login. Only the teacher's other tabs need telling; the student's own
  // session stops working on its next request.
  const deleteStudent = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () => api.delete(`/students/${id}`),
    onSuccess: () => {
      // The student shows up on many screens (list, dashboard, schedule,
      // approvals, analytics). Mark everything stale without refetching this
      // page's queries for a student that no longer exists; each screen
      // refetches what it needs when it next opens.
      qc.invalidateQueries({ refetchType: "none" });
      router.replace("/teacher/students");
    },
  });

  // Lock / unlock access. Both change who waits on the approvals page, so
  // its list and the sidebar badge are refreshed too.
  const refreshAfterLockChange = () => {
    qc.invalidateQueries({ queryKey: ["students", id] });
    qc.invalidateQueries({ queryKey: ["approvals-registrations"] });
    qc.invalidateQueries({ queryKey: ["approvals-count"] });
  };
  const lockStudent = useMutation({
    meta: { notify: "teacher" },
    mutationFn: (reason: string) => api.post(`/students/${id}/lock`, { reason }),
    onSuccess: () => {
      setShowLockStudent(false);
      refreshAfterLockChange();
    },
  });
  const unlockStudent = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () => api.post(`/students/${id}/unlock`, {}),
    onSuccess: refreshAfterLockChange,
  });

  return (
    <div>
      <Link
        href="/teacher/dashboard"
        className="mb-3 inline-flex min-h-11 items-center gap-1 text-[15px] font-medium text-brand-700 hover:text-brand-600"
      >
        <ArrowLeft size={16} className="rtl:rotate-180" /> {t("studentDetail.backToStudents")}
      </Link>

      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">{student?.full_name}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/teacher/students/${id}/map`}
            className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none"
          >
            <Map size={17} />
            {t("studentDetail.learningMap")}
          </Link>
          <button
            type="button"
            onClick={() => { setShowAddCourse(true); setAddCourseError(null); setAddCourseSuccess(false); }}
            className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none"
          >
            <BookPlus size={17} />
            {t("teacher.addCourse")}
          </button>
          <button
            type="button"
            onClick={() => setShowScheduleLesson(true)}
            className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none"
          >
            <CheckCircle2 size={17} />
            {t("teacher.scheduleLesson")}
          </button>
          <Button onClick={() => setShowCreateLesson(true)} size="sm">
            <Sparkles size={17} className="animate-ai-pulse" />
            {t("createLesson.title")}
          </Button>
        </div>
      </div>

      {/* Course tabs — scopes the AI profile card, prep card, and lesson list
          below to one of the student's active courses. Same tab styling as
          the student-side self-practice dashboard. */}
      {hasMultipleCourses && (
        <div className="mb-6 inline-flex max-w-full flex-wrap gap-1 rounded-tile-sm bg-black/[0.045] p-1">
          {(student?.courses ?? []).map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setViewCourseId(c.id)}
              className={`min-h-11 rounded-xl px-4 text-[15px] font-medium transition-colors duration-150 ease-soft ${
                c.id === viewCourseId
                  ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                  : "text-ink-2 hover:text-ink"
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {/* Pre-session briefing — generated by Claude after each lesson review.
          Sourced from the (possibly course-scoped) profile query above, so it
          switches along with the AI profile card and lesson list. Sits above
          the grid so it's the first thing the teacher sees when opening a
          student page. */}
      <StudentBriefingCard
        briefing={profile?.next_session_briefing ?? null}
        studentName={student?.full_name}
      />

      <div className="grid grid-cols-1 items-start gap-3 md:gap-6 lg:grid-cols-3">
        {/* AI Profile */}
        <div className="lg:col-span-1">
          <Tile>
            <h2 className="mb-4 flex items-center gap-1.5 text-lg font-semibold text-ink">
              <Sparkles size={17} className="text-brand-600" />
              {t("studentDetail.aiProfile")}
            </h2>

            {profile ? (
              <div className="space-y-4">
                <div>
                  <p className="mb-1.5 text-[13px] font-semibold text-ink-3">{t("studentDetail.completionRate")}</p>
                  <p className="text-[34px] font-bold leading-none tabular-nums text-ink sm:text-5xl">
                    {formatPercent(profile.avg_completion_rate)}
                  </p>
                </div>

                {profile.strong_topics.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[13px] font-semibold text-ink-3">{t("studentDetail.strongTopics")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {profile.strong_topics.map((topic) => (
                        <Badge key={topic} variant="success">{topic}</Badge>
                      ))}
                    </div>
                  </div>
                )}

                {profile.weak_topics.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-[13px] font-semibold text-ink-3">{t("studentDetail.needsWork")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {profile.weak_topics.map((topic) => (
                        <Badge key={topic} variant="danger" className="whitespace-normal rounded-2xl">{topic}</Badge>
                      ))}
                    </div>
                  </div>
                )}

                {profile.ai_summary && (
                  <div>
                    <p className="mb-1.5 text-[13px] font-semibold text-ink-3">{t("studentDetail.aiSummary")}</p>
                    <p className="text-base leading-relaxed text-ink-2">{profile.ai_summary}</p>
                  </div>
                )}

                <div className="flex gap-4 border-t border-hair pt-3 text-[13px] tabular-nums text-ink-3">
                  <span>{profile.total_lessons} {t("studentDetail.lessons")}</span>
                  <span>{profile.total_failures} {t("studentDetail.failures")}</span>
                </div>
              </div>
            ) : (
              <p className="text-base text-ink-3">{t("studentDetail.noAiProfile")}</p>
            )}
          </Tile>

          {/* Student Background + Insights — replaces the old free-form
              "feedback to digital teacher" form. Two structured fields the
              AI uses for personalization. */}
          <div className="mt-3 md:mt-6">
            <StudentContextCard
              studentId={id}
              initialBackground={student?.background_note ?? null}
            />
          </div>

          {/* Active courses — soft-archivable per-student enrollment list.
              Archived courses (is_active = false) are excluded server-side and
              not shown here. Re-adding the same course via the "Add course"
              dialog reactivates it. */}
          <div className="mt-3 md:mt-6">
            <Tile>
              <h2 className="mb-2 text-lg font-semibold text-ink">
                {t("teacher.activeCourses")}
              </h2>
              {(student?.courses?.length ?? 0) === 0 ? (
                <p className="text-base text-ink-3">{t("teacher.noCourses")}</p>
              ) : (
                <ul>
                  {student?.courses?.map((c) => (
                    <li
                      key={c.id}
                      className="flex min-h-12 items-center justify-between gap-2 border-b border-hair py-1 last:border-b-0"
                    >
                      <span className="min-w-0 flex-1 truncate text-base text-ink">
                        {c.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setArchiveTarget({ id: c.id, name: c.name });
                          setArchiveFutureCount(null);
                          setArchiveError(null);
                          setArchiveSuccess(false);
                        }}
                        aria-label={t("teacher.archiveCourse")}
                        title={t("teacher.archiveCourse")}
                        className="flex h-11 w-11 items-center justify-center rounded-full transition-colors duration-150 ease-soft flex-shrink-0 text-ink-3 hover:bg-amber-50 hover:text-status-amber-ink"
                      >
                        <Archive size={17} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Tile>
          </div>
        </div>

        {/* Lessons + Difficulties */}
        <div className="space-y-3 md:space-y-6 lg:col-span-2">
          {/* Recent Difficulties — only the unreviewed ones. Once a
              difficulty is marked reviewed (either explicitly or via a
              "next_level"/"next_topic" lesson decision) it falls out of
              this section to keep the teacher focused on what's pending. */}
          {(() => {
            const openDifficulties = difficulties.filter((d) => !d.reviewed);
            if (openDifficulties.length === 0) return null;
            return (
              <Tile>
                <div className="mb-2 flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-[#d70015]" aria-hidden="true" />
                  <h2 className="text-lg font-semibold text-ink">
                    {t("studentDetail.recentDifficulties", { count: openDifficulties.length })}
                  </h2>
                </div>
                <div>
                  {openDifficulties.slice(0, 5).map((d) => (
                    <div key={d.id} className="border-b border-hair py-3 last:border-b-0">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <p className="text-base text-ink">{d.description}</p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {d.topic_tags.map((tag) => (
                              <Badge key={tag} variant="warning" className="whitespace-normal rounded-2xl">{tag}</Badge>
                            ))}
                          </div>
                          <p className="mt-1 text-[13px] tabular-nums text-ink-3">{formatDate(d.created_at)}</p>
                        </div>
                        <div className="flex flex-shrink-0 flex-col items-end gap-2">
                          <Badge variant="danger">{t("studentDetail.new")}</Badge>
                          <button
                            type="button"
                            onClick={() => markReviewed.mutate(d.id)}
                            disabled={markReviewed.isPending}
                            title={t("studentDetail.markReviewedHint")}
                            className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none disabled:opacity-50"
                          >
                            <Check size={16} />
                            {t("studentDetail.markReviewed")}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Tile>
            );
          })()}

          {/* Lessons */}
          <Tile>
            <h2 className="mb-2 text-lg font-semibold text-ink">
              {t("lessons.count", { count: lessons.length })}
            </h2>
            <div>
              {lessons.map((l) => (
                <div key={l.id} className="border-b border-hair py-3 last:border-b-0">
                  <div className="flex items-center justify-between gap-2">
                    <Link
                      href={`/teacher/students/${id}/lessons/${l.id}`}
                      className="group flex min-h-11 min-w-0 flex-1 flex-col justify-center"
                    >
                      <p className="truncate text-base font-semibold text-ink transition-colors group-hover:text-brand-700">
                        {l.title}
                      </p>
                      <p className="text-[13px] tabular-nums text-ink-3">{formatDate(l.generated_at)}</p>
                    </Link>
                    <div className="flex flex-shrink-0 items-center">
                      <Badge
                        variant={
                          l.status === "completed"
                            ? "success"
                            : l.status === "active"
                            ? "default"
                            : "neutral"
                        }
                      >
                        {t(`status.${l.status}`)}
                      </Badge>
                      <Link
                        href={`/teacher/students/${id}/lessons/${l.id}`}
                        className="flex h-11 w-11 items-center justify-center rounded-full transition-colors duration-150 ease-soft text-ink-3 hover:bg-fill hover:text-brand-700"
                        aria-label={t("studentDetail.openLesson")}
                        title={t("studentDetail.openLesson")}
                      >
                        <ExternalLink size={17} />
                      </Link>
                      <button
                        type="button"
                        onClick={() => setReviewLesson(l)}
                        className="flex h-11 w-11 items-center justify-center rounded-full transition-colors duration-150 ease-soft text-ink-3 hover:bg-fill hover:text-brand-700"
                        aria-label={t("lessonReview.openButton")}
                        title={t("lessonReview.openButton")}
                      >
                        <ClipboardCheck size={17} />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (confirm(t("studentDetail.confirmDeleteLesson"))) {
                            deleteLesson.mutate(l.id);
                          }
                        }}
                        disabled={deleteLesson.isPending}
                        className="flex h-11 w-11 items-center justify-center rounded-full transition-colors duration-150 ease-soft text-ink-3 hover:bg-red-50 hover:text-status-red-ink disabled:opacity-40"
                        aria-label={t("studentDetail.deleteLesson")}
                        title={t("studentDetail.deleteLesson")}
                      >
                        <Trash2 size={17} />
                      </button>
                    </div>
                  </div>
                  {l.student_reflection && (
                    <div className="mt-2 flex items-start gap-2 rounded-tile-sm bg-fill px-4 py-3">
                      <MessageSquare size={15} className="mt-0.5 flex-shrink-0 text-ink-3" />
                      <p className="whitespace-pre-wrap break-words text-[15px] text-ink-2">
                        {l.student_reflection}
                      </p>
                    </div>
                  )}
                  {l.teacher_decision && (
                    <div className="mt-2 flex items-start gap-2">
                      {l.teacher_decision === "repeat" && (
                        <RotateCw size={15} className="mt-0.5 flex-shrink-0 text-status-amber-ink" />
                      )}
                      {l.teacher_decision === "next_level" && (
                        <ArrowUp size={15} className="mt-0.5 flex-shrink-0 text-brand-600" />
                      )}
                      {l.teacher_decision === "next_topic" && (
                        <CheckCircle2 size={15} className="mt-0.5 flex-shrink-0 text-status-green-ink" />
                      )}
                      <div className="flex-1 min-w-0">
                        <p className="text-[15px] font-medium text-ink">
                          {t(`lessonReview.${
                            l.teacher_decision === "repeat" ? "repeat" :
                            l.teacher_decision === "next_level" ? "nextLevel" : "nextTopic"
                          }`)}
                        </p>
                        {l.teacher_review_note && (
                          <p className="mt-0.5 whitespace-pre-wrap break-words text-[15px] text-ink-2">
                            {l.teacher_review_note}
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              ))}
              {lessons.length === 0 && (
                <p className="text-base text-ink-3">{t("studentDetail.noLessons")}</p>
              )}
            </div>
          </Tile>

          {/* Progress Reports */}
          <Tile>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileBarChart2 size={18} className="text-ink-3" />
                <h2 className="text-lg font-semibold text-ink">
                  {t("reports.sectionTitle")}
                  {reports.length > 0 && (
                    <span className="ms-1 font-normal tabular-nums text-ink-3">({reports.length})</span>
                  )}
                </h2>
              </div>
              <button
                onClick={() => generateReport.mutate()}
                disabled={generateReport.isPending}
                className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none disabled:opacity-50"
              >
                <Sparkles size={16} className={generateReport.isPending ? "animate-ai-pulse" : ""} />
                {generateReport.isPending ? t("reports.generating") : t("reports.generate")}
              </button>
            </div>

            {reports.length === 0 ? (
              <p className="text-base text-ink-3">{t("reports.noReports")}</p>
            ) : (
              <div>
                {reports.map((report) => {
                  const recs = report.ai_recommendations;
                  return (
                    <div key={report.id} className="border-b border-hair py-3 last:border-b-0">
                      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="neutral">
                            {formatDate(report.period_start)} — {formatDate(report.period_end)}
                          </Badge>
                          {report.completion_rate !== null && (
                            <Badge variant={Number(report.completion_rate) >= 0.7 ? "success" : "warning"}>
                              {formatPercent(report.completion_rate)} {t("reports.completion")}
                            </Badge>
                          )}
                          {report.difficulty_count !== null && report.difficulty_count > 0 && (
                            <span className="text-[13px] text-ink-3">
                              {report.difficulty_count} {t("reports.difficulties")}
                            </span>
                          )}
                        </div>
                        <button
                          onClick={() => {
                            if (confirm(t("reports.confirmDelete"))) {
                              deleteReport.mutate(report.id);
                            }
                          }}
                          className="flex h-11 w-11 items-center justify-center rounded-full transition-colors duration-150 ease-soft shrink-0 text-ink-3 hover:bg-red-50 hover:text-status-red-ink"
                          aria-label={t("reports.delete")}
                        >
                          <Trash2 size={17} />
                        </button>
                      </div>
                      {report.summary && (
                        <p dir="rtl" lang="he" className="mb-3 text-base leading-relaxed text-ink">{report.summary}</p>
                      )}
                      {recs && (
                        <div dir="rtl" lang="he" className="space-y-3 rounded-tile-sm bg-brand-50 p-4 text-[15px] text-ink">
                          {(recs.improve ?? []).length > 0 && (
                            <div>
                              <p className="mb-1 text-[13px] font-semibold text-brand-700">{t("reports.improve")}</p>
                              <ul className="list-disc ps-4 space-y-0.5">
                                {(recs.improve ?? []).map((point, i) => (
                                  <li key={i}>{point}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {(recs.maintain ?? []).length > 0 && (
                            <div>
                              <p className="mb-1 text-[13px] font-semibold text-brand-700">{t("reports.maintain")}</p>
                              <ul className="list-disc ps-4 space-y-0.5">
                                {(recs.maintain ?? []).map((point, i) => (
                                  <li key={i}>{point}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {recs.suggested_difficulty && (
                            <p className="text-[13px] font-semibold text-brand-700">
                              {t("reports.suggestedDifficulty")}: {t(`reports.difficulty.${recs.suggested_difficulty}`)}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </Tile>
        </div>
      </div>

      {/* Lock access: same mechanism as the 60-day re-approval, with the
          teacher's own message. Unlocking is available any time. */}
      {student?.lock_reason ? (
        <Tile className="mt-3 md:mt-6 bg-amber-50">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="flex items-center gap-2 text-lg font-semibold text-status-amber-ink">
                <Lock size={18} className="flex-shrink-0" />
                {t("lock.lockedSince", { date: student.locked_at ? formatDate(student.locked_at) : "" })}
              </h2>
              <p className="mt-1 whitespace-pre-line break-words text-[15px] text-ink">{student.lock_reason}</p>
              {unlockStudent.isError && (
                <p className="mt-1 text-[15px] font-medium text-status-red-ink">{t("lock.failed")}</p>
              )}
            </div>
            <button
              type="button"
              onClick={() => unlockStudent.mutate()}
              disabled={unlockStudent.isPending}
              className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-white px-5 text-[15px] font-medium text-ink transition-colors hover:bg-fill disabled:opacity-50"
            >
              <LockOpen size={17} />
              {unlockStudent.isPending ? t("lock.unlocking") : t("lock.unlock")}
            </button>
          </div>
        </Tile>
      ) : (
        student?.status === "approved" && (
          <Tile className="mt-3 md:mt-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-ink">{t("lock.sectionTitle")}</h2>
                <p className="mt-0.5 text-[15px] text-ink-2">{t("lock.sectionHint")}</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  lockStudent.reset();
                  setShowLockStudent(true);
                }}
                className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-white px-5 text-[15px] font-medium text-ink transition-colors hover:bg-fill"
              >
                <Lock size={17} />
                {t("lock.button")}
              </button>
            </div>
          </Tile>
        )
      )}

      {showLockStudent && student && (
        <LockStudentDialog
          studentName={student.full_name}
          pending={lockStudent.isPending}
          error={lockStudent.isError}
          onConfirm={(reason) => lockStudent.mutate(reason)}
          onClose={() => setShowLockStudent(false)}
        />
      )}

      {/* Delete student: kept apart at the very bottom, away from the
          everyday actions, so it's never hit by accident. */}
      {student && (
        <Tile className="mt-3 md:mt-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold text-ink">{t("deleteStudent.sectionTitle")}</h2>
              <p className="mt-0.5 text-[15px] text-ink-2">{t("teacher.deleteWarning")}</p>
            </div>
            <button
              type="button"
              onClick={() => {
                deleteStudent.reset();
                setShowDeleteStudent(true);
              }}
              className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-red-200 bg-white px-5 text-[15px] font-medium text-status-red-ink transition-colors hover:bg-red-50"
            >
              <Trash2 size={17} />
              {t("deleteStudent.sectionTitle")}
            </button>
          </div>
        </Tile>
      )}

      {showDeleteStudent && student && (
        <DeleteStudentDialog
          studentName={student.full_name}
          // Stays locked after success too, until the redirect lands.
          pending={deleteStudent.isPending || deleteStudent.isSuccess}
          error={deleteStudent.isError}
          onConfirm={() => deleteStudent.mutate()}
          onClose={() => setShowDeleteStudent(false)}
        />
      )}

      {showCreateLesson && (
        <CreateLessonModal
          studentId={id}
          onClose={() => setShowCreateLesson(false)}
        />
      )}

      {reviewLesson && (
        <LessonReviewModal
          lesson={reviewLesson}
          onClose={() => setReviewLesson(null)}
        />
      )}

      {/* Schedule a booking directly for this student */}
      {showScheduleLesson && student && (
        <LessonFormModal
          mode="create"
          initialStudentId={student.id}
          initialStudentName={student.full_name}
          onClose={() => setShowScheduleLesson(false)}
          onSuccess={() => {
            // Nothing extra needed — bookings list isn't on this page
          }}
        />
      )}

      {/* Add / change course modal */}
      {showAddCourse && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-tile bg-white p-6 shadow-lift">
            <h2 className="mb-4 text-lg font-semibold text-ink">
              {t("teacher.addCourseTitle")}
            </h2>
            {addCourseSuccess ? (
              <div className="flex items-center justify-center gap-2 py-4 text-base font-medium text-status-green-ink">
                <CheckCircle2 size={16} />
                {t("teacher.addCourseSuccess")}
              </div>
            ) : (() => {
              // Hide courses the student is already actively enrolled in. The
              // student.courses list is server-filtered to is_active = true,
              // so previously-archived courses stay in availableCourses and
              // can be re-added (the backend re-activates them in place).
              const activeIds = new Set((student?.courses ?? []).map((c) => c.id));
              const availableCourses = allCourses.filter((c) => !activeIds.has(c.id));
              const noneAvailable = availableCourses.length === 0;
              return (
              <div className="space-y-4">
                <div>
                  <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
                    {t("teacher.selectCourse")}
                  </label>
                  {noneAvailable ? (
                    <p className="rounded-field bg-fill px-4 py-3 text-[15px] text-ink-2">
                      {t("teacher.allCoursesAssigned")}
                    </p>
                  ) : (
                    <select
                      value={selectedCourseId}
                      onChange={(e) => { setSelectedCourseId(e.target.value); setAddCourseError(null); }}
                      className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                    >
                      <option value="">{t("teacher.selectCourse")}</option>
                      {availableCourses.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  )}
                </div>
                {addCourseError && (
                  <p className="text-[15px] font-medium text-status-red-ink">{addCourseError}</p>
                )}
                <div className="flex gap-2 justify-end">
                  <button
                    type="button"
                    onClick={() => { setShowAddCourse(false); setSelectedCourseId(""); setAddCourseError(null); }}
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none"
                  >
                    {t("common.cancel")}
                  </button>
                  <Button
                    onClick={() => selectedCourseId && addCourse.mutate(selectedCourseId)}
                    disabled={!selectedCourseId || addCourse.isPending || noneAvailable}
                  >
                    {addCourse.isPending ? "..." : t("teacher.addCourse")}
                  </Button>
                </div>
              </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Archive course confirmation dialog.
          Two visual states:
            • Initial — shows the course name + an optional "last active
              course" warning when student.courses.length === 1.
            • Future-lessons warning — entered after the backend returns
              409 + futureCount. The teacher must explicitly confirm; the
              retry sends ?force=true. */}
      {archiveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="w-full max-w-sm rounded-tile bg-white p-6 shadow-lift">
            {archiveSuccess ? (
              <div className="flex items-center justify-center gap-2 py-4 text-base font-medium text-status-green-ink">
                <CheckCircle2 size={16} />
                {t("teacher.archiveCourseSuccess")}
              </div>
            ) : (
              <>
                <h2 className="mb-1 text-lg font-semibold text-ink">
                  {t("teacher.archiveCourseConfirmTitle")}
                </h2>
                <p className="mb-3 break-words text-base text-ink-2">
                  {archiveTarget.name}
                </p>

                {/* Last-active-course warning — shown only on the initial
                    confirmation, not after the future-lessons step (the
                    future-lessons message takes priority). */}
                {archiveFutureCount === null &&
                  (student?.courses?.length ?? 0) === 1 && (
                    <div className="mb-3 flex items-start gap-2 rounded-tile-sm bg-amber-50 p-4">
                      <AlertTriangle
                        size={14}
                        className="mt-0.5 flex-shrink-0 text-status-amber-ink"
                      />
                      <p className="text-[15px] text-ink">
                        {t("teacher.archiveCourseLastWarning")}
                      </p>
                    </div>
                  )}

                {/* Future-lessons warning — populated from the 409 response. */}
                {archiveFutureCount !== null && (
                  <div className="mb-3 flex items-start gap-2 rounded-tile-sm bg-amber-50 p-4">
                    <AlertTriangle
                      size={14}
                      className="mt-0.5 flex-shrink-0 text-status-amber-ink"
                    />
                    <p className="text-[15px] text-ink">
                      {t("teacher.archiveCourseWarningBody", {
                        count: archiveFutureCount,
                      })}
                    </p>
                  </div>
                )}

                {archiveError && (
                  <p className="mb-3 text-[15px] font-medium text-status-red-ink">{archiveError}</p>
                )}

                <div className="flex flex-wrap gap-2 justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setArchiveTarget(null);
                      setArchiveFutureCount(null);
                      setArchiveError(null);
                    }}
                    disabled={archiveCourse.isPending}
                    className="inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-5 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] motion-reduce:transform-none disabled:opacity-50"
                  >
                    {t("common.cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      archiveCourse.mutate({
                        courseId: archiveTarget.id,
                        force: archiveFutureCount !== null,
                      })
                    }
                    disabled={archiveCourse.isPending}
                    className="inline-flex min-h-11 items-center rounded-full bg-amber-600 px-5 text-[15px] font-medium text-white transition-colors hover:bg-amber-700 disabled:opacity-50"
                  >
                    {archiveCourse.isPending
                      ? "..."
                      : archiveFutureCount !== null
                      ? t("teacher.archiveCourseProceed")
                      : t("teacher.archiveCourse")}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
