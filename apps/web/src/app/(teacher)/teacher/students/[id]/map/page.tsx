"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowLeft,
  CalendarDays,
  ChevronDown,
  Check,
  X,
  Pencil,
  RotateCcw,
} from "lucide-react";
import { api } from "@/lib/api";
import { LearningMapView } from "@/components/learning-map/learning-map-view";
import { PersonalTopicDialog } from "@/components/learning-map/personal-topic-dialog";
import { HideTopicDialog } from "@/components/learning-map/hide-topic-dialog";
import { LearningMapSkeleton } from "@/components/learning-map/learning-map-skeleton";
import { LearningMapHero } from "@/components/learning-map/learning-map-hero";
import { CreateLessonModal } from "@/components/teacher/create-lesson-modal";
import { useT } from "@/i18n";
import type { LearningMap, LearningMapTopic } from "@studiq/types";

interface Course {
  id: string;
  name: string;
}

interface StudentDetail {
  id: string;
  full_name: string;
  primary_course_id: string | null;
  courses?: { id: string; name: string }[];
}

export default function TeacherLearningMapPage() {
  const t = useT();
  const qc = useQueryClient();
  const router = useRouter();
  const { id } = useParams<{ id: string }>();
  const [courseId, setCourseId] = useState<string>("");
  const [lessonModal, setLessonModal] = useState<{
    open: boolean;
    topicId?: string;
  }>({ open: false });

  const { data: student } = useQuery<StudentDetail>({
    queryKey: ["students", id],
    queryFn: () => api.get(`/students/${id}`),
  });

  const { data: allCourses = [] } = useQuery<Course[]>({
    queryKey: ["courses"],
    queryFn: () => api.get(`/courses`),
  });

  // The course set is exactly the student's ACTIVE courses (student.courses is
  // server-filtered to is_active=true). We deliberately do NOT fall back to
  // courses derived from old lessons: an archived course still referenced by
  // past lessons must not re-surface here. When there are no active courses,
  // `courses` is empty and the existing empty state renders.
  const activeIds = new Set(student?.courses?.map((c) => c.id) ?? []);
  const courses = allCourses.filter((c) => activeIds.has(c.id));

  // Default to first active course if none selected
  const effectiveCourseId = courseId || courses[0]?.id || "";

  const { data: map, isLoading } = useQuery<LearningMap>({
    queryKey: ["learning-map", { student_id: id, course_id: effectiveCourseId }],
    queryFn: () =>
      api.get(
        `/learning-map?student_id=${id}&course_id=${effectiveCourseId}`
      ),
    enabled: !!effectiveCourseId,
  });

  // ── Personal topics (exist only for this student) ──────────────────────
  // Every write here changes only this student's map, so the change signal
  // goes to this student alone. Lesson titles can change with a rename and
  // a deleted topic takes its materials with it, so those refresh too.
  const [topicDialog, setTopicDialog] = useState<
    { mode: "add" } | { mode: "edit"; topic: LearningMapTopic } | null
  >(null);
  const refreshAfterTopicChange = () => {
    qc.invalidateQueries({ queryKey: ["learning-map"] });
    qc.invalidateQueries({ queryKey: ["lessons"] });
    qc.invalidateQueries({ queryKey: ["courses"] });
    qc.invalidateQueries({ queryKey: ["learning-resources"] });
  };
  const addTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (v: { name: string; parentId: string | null }) =>
      api.post(`/students/${id}/topics`, {
        course_id: effectiveCourseId,
        name: v.name,
        parent_topic_id: v.parentId,
      }),
    onSuccess: () => {
      refreshAfterTopicChange();
      setTopicDialog(null);
    },
  });
  const renameTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (v: { topic: LearningMapTopic; name: string | null }) =>
      v.topic.is_personal
        ? api.patch(`/students/${id}/topics/${v.topic.id}`, { name: v.name })
        : api.put(`/students/${id}/topic-name`, {
            topic_id: v.topic.id,
            name: v.name,
          }),
    onSuccess: () => {
      refreshAfterTopicChange();
      setTopicDialog(null);
    },
  });
  const deleteTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (topicId: string) =>
      api.delete(`/students/${id}/topics/${topicId}`),
    onSuccess: refreshAfterTopicChange,
  });
  // ── Topic order for this student only (syllabus order unchanged) ──────
  // A move sends the whole sibling list in its new order; the server checks
  // it is exactly this student's topics at that level.
  const moveTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (v: { parentId: string | null; topicIds: string[] }) =>
      api.put(`/students/${id}/topic-order`, {
        course_id: effectiveCourseId,
        parent_topic_id: v.parentId,
        topic_ids: v.topicIds,
      }),
    onSettled: refreshAfterTopicChange,
  });
  const resetOrder = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: () =>
      api.delete(
        `/students/${id}/topic-order?course_id=${effectiveCourseId}`
      ),
    onSettled: refreshAfterTopicChange,
  });
  // ── Remove a course topic from this student's map only ────────────────
  // The syllabus and other students keep it. Kept lessons come back on
  // restore; deleted ones also change the student's stats, hence ["students"].
  const [hideDialog, setHideDialog] = useState<LearningMapTopic | null>(null);
  const hideTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (v: { topicId: string; deleteLessons: boolean }) =>
      api.put(`/students/${id}/hidden-topics`, {
        course_id: effectiveCourseId,
        topic_id: v.topicId,
        delete_lessons: v.deleteLessons,
      }),
    onSuccess: () => {
      refreshAfterTopicChange();
      qc.invalidateQueries({ queryKey: ["students"] });
      setHideDialog(null);
    },
  });
  const restoreTopic = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: (topicId: string) =>
      api.delete(`/students/${id}/hidden-topics/${topicId}`),
    onSettled: refreshAfterTopicChange,
  });

  const handleMove = (topic: LearningMapTopic, dir: -1 | 1) => {
    if (!map || moveTopic.isPending) return;
    const siblings = topic.parent_topic_id
      ? (map.topics.find((p) => p.id === topic.parent_topic_id)?.children ??
        [])
      : map.topics;
    const ids = siblings.map((s) => s.id);
    const from = ids.indexOf(topic.id);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= ids.length) return;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    moveTopic.mutate({ parentId: topic.parent_topic_id, topicIds: ids });
  };

  const topicMutationPending = addTopic.isPending || renameTopic.isPending;
  const topicMutationError = addTopic.isError || renameTopic.isError;
  const openTopicDialog = (
    d: { mode: "add" } | { mode: "edit"; topic: LearningMapTopic }
  ) => {
    addTopic.reset();
    renameTopic.reset();
    setTopicDialog(d);
  };

  // Manual lock toggle on a course topic. Optimistic update so the card
  // flips state instantly; on error we re-fetch to recover.
  const toggleLock = useMutation({
    meta: { notify: { studentId: id } },
    mutationFn: ({
      topicId,
      nextLocked,
    }: {
      topicId: string;
      nextLocked: boolean;
    }) =>
      api.put(`/students/${id}/topic-lock`, {
        topic_id: topicId,
        is_locked: nextLocked,
      }),
    onSettled: () =>
      qc.invalidateQueries({ queryKey: ["learning-map"] }),
  });

  return (
    <div className="flex flex-col flex-1 min-h-0">
      <Link
        href={`/teacher/students/${id}`}
        className="mb-3 inline-flex min-h-11 items-center gap-1.5 self-start text-[15px] font-medium text-brand-700 hover:text-brand-600"
      >
        <ArrowLeft size={16} className="rtl:rotate-180" /> {t("map.backToStudent")}
      </Link>

      {/* Inline exam-date editor for THIS student in THIS course. Sits above
          the hero so when the teacher sets a date the countdown below
          updates instantly. Real-world tutors have students at different
          universities — each one needs their own deadline. */}
      {effectiveCourseId && (
        <StudentExamDateEditor
          studentId={id}
          courseId={effectiveCourseId}
          studentName={student?.full_name ?? null}
        />
      )}

      {/* Same hero the student sees, named after the student so the teacher
          gets context at a glance and the visual language is consistent.
          Pass the full map (course name, exam date, topics) so the teacher
          gets the same exam-aware countdown the student does — that's the
          whole point of consistent triage signals. */}
      <LearningMapHero
        studentName={student?.full_name ?? null}
        courseName={map?.course_name ?? null}
        overallPct={map?.overall.overall_pct ?? 0}
        examDate={map?.exam_date ?? null}
        topics={map?.topics ?? []}
      />

      {map?.has_custom_order && (
        <div className="mb-3 flex justify-end">
          <button
            onClick={() => resetOrder.mutate()}
            disabled={resetOrder.isPending}
            title={t("topicOrder.resetHint")}
            className="inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] active:duration-[90ms] disabled:opacity-50 motion-reduce:transform-none"
          >
            <RotateCcw size={15} />
            {t("topicOrder.reset")}
          </button>
        </div>
      )}

      {map?.hidden_topics && map.hidden_topics.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-tile-sm bg-white px-4 py-3 shadow-hair">
          <span className="text-[13px] font-semibold text-ink-2">
            {t("hiddenTopics.listLabel", { count: map.hidden_topics.length })}
          </span>
          {map.hidden_topics.map((h) => (
            <span
              key={h.id}
              className="inline-flex items-center gap-1 rounded-full bg-fill py-0.5 pe-0.5 ps-3 text-[15px]"
            >
              <span className="text-ink">{h.name}</span>
              <button
                onClick={() => restoreTopic.mutate(h.id)}
                disabled={restoreTopic.isPending}
                title={t("hiddenTopics.restoreHint")}
                className="inline-flex min-h-11 items-center gap-1 rounded-full px-3 text-[15px] font-medium text-brand-700 hover:bg-brand-50 disabled:opacity-50"
              >
                <RotateCcw size={14} />
                {t("hiddenTopics.restore")}
              </button>
            </span>
          ))}
        </div>
      )}

      {courses.length > 1 && (
        <div className="mb-4 flex justify-end">
          <div className="relative">
            <select
              value={effectiveCourseId}
              onChange={(e) => setCourseId(e.target.value)}
              className="min-h-11 appearance-none rounded-full border-0 bg-white pe-11 ps-5 text-[15px] font-medium text-ink shadow-hair focus:outline-none focus:ring-2 focus:ring-brand-500"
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
      )}

      {isLoading && (
        <div className="flex-1 min-h-0 flex flex-col">
          <LearningMapSkeleton />
        </div>
      )}

      {!isLoading && !effectiveCourseId && (
        <div className="py-10 text-center text-base text-ink-3">
          {t("map.teacherNoCourses")}{" "}
          <Link href="/teacher/courses" className="font-medium text-brand-700 underline">
            {t("map.createCourse")}
          </Link>
        </div>
      )}

      {map && (
        <div className="flex-1 min-h-0 flex flex-col">
          <LearningMapView
            role="teacher"
            map={map}
            onCreateLesson={(topicId) =>
              setLessonModal({ open: true, topicId })
            }
            onOpenLesson={(lessonId) =>
              router.push(`/teacher/students/${id}/lessons/${lessonId}`)
            }
            onToggleLock={(topicId, nextLocked) =>
              toggleLock.mutate({ topicId, nextLocked })
            }
            topicActions={{
              onAdd: () => openTopicDialog({ mode: "add" }),
              onEdit: (topic) => openTopicDialog({ mode: "edit", topic }),
              onMove: handleMove,
              onDelete: (topic) => {
                if (
                  confirm(t("personalTopics.deleteConfirm", { name: topic.name }))
                )
                  deleteTopic.mutate(topic.id);
              },
              onHide: (topic) => {
                hideTopic.reset();
                setHideDialog(topic);
              },
            }}
          />
        </div>
      )}

      {topicDialog && map && (
        <PersonalTopicDialog
          mode={topicDialog.mode}
          topic={topicDialog.mode === "edit" ? topicDialog.topic : undefined}
          rootTopics={map.topics}
          studentName={student?.full_name ?? null}
          pending={topicMutationPending}
          error={topicMutationError}
          onSubmit={({ name, parentId }) =>
            topicDialog.mode === "add"
              ? addTopic.mutate({ name, parentId })
              : renameTopic.mutate({ topic: topicDialog.topic, name })
          }
          onRestore={
            topicDialog.mode === "edit"
              ? () => renameTopic.mutate({ topic: topicDialog.topic, name: null })
              : undefined
          }
          onClose={() => setTopicDialog(null)}
        />
      )}

      {hideDialog && (
        <HideTopicDialog
          topic={hideDialog}
          studentName={student?.full_name ?? null}
          pending={hideTopic.isPending}
          error={hideTopic.isError}
          onConfirm={(deleteLessons) =>
            hideTopic.mutate({ topicId: hideDialog.id, deleteLessons })
          }
          onClose={() => setHideDialog(null)}
        />
      )}

      {lessonModal.open && (
        <CreateLessonModal
          studentId={id}
          /* Carry the topic + course we opened the modal from so the
             dropdowns are pre-selected and the new lesson is filed on
             the right row of the map. */
          initialTopicId={lessonModal.topicId}
          initialCourseId={effectiveCourseId}
          onClose={() => setLessonModal({ open: false })}
        />
      )}
    </div>
  );
}

/** Inline editor for the per-(student, course) exam date override.
 *  Reads the current effective date (override > course default), shows it
 *  as a pill, and expands to a date input on edit. */
function StudentExamDateEditor({
  studentId,
  courseId,
  studentName,
}: {
  studentId: string;
  courseId: string;
  studentName: string | null;
}) {
  const t = useT();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string>("");

  const { data } = useQuery<{
    override_exam_date: string | null;
    course_exam_date: string | null;
    effective_exam_date: string | null;
  }>({
    queryKey: ["exam-date", { student_id: studentId, course_id: courseId }],
    queryFn: () =>
      api.get(`/students/${studentId}/exam-date?course_id=${courseId}`),
    enabled: !!courseId,
  });

  // Seed the draft when entering edit mode so the picker shows the current
  // effective date instead of an empty input.
  useEffect(() => {
    if (editing) {
      const seed =
        data?.override_exam_date ?? data?.course_exam_date ?? null;
      setDraft(seed ? seed.slice(0, 10) : "");
    }
  }, [editing, data]);

  const save = useMutation({
    meta: { notify: { studentId } },
    mutationFn: (exam_date: string | null) =>
      api.put(`/students/${studentId}/exam-date`, {
        course_id: courseId,
        exam_date,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["exam-date"] });
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      setEditing(false);
    },
  });

  const hasOverride = !!data?.override_exam_date;
  const effective = data?.effective_exam_date;
  const formatted = effective
    ? new Date(effective).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : null;

  if (editing) {
    return (
      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-tile-sm bg-white px-4 py-3 shadow-hair">
        <CalendarDays size={17} className="flex-shrink-0 text-brand-600" />
        <span className="whitespace-nowrap text-[15px] font-medium text-ink-2">
          {studentName
            ? t("studentMap.examFor", { name: studentName })
            : t("studentMap.examLabel")}
        </span>
        <input
          autoFocus
          type="date"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          className="min-h-11 rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
        <button
          onClick={() => save.mutate(draft || null)}
          disabled={save.isPending}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-brand-600 px-5 text-[15px] font-medium text-white transition-colors hover:bg-brand-700 disabled:opacity-50"
        >
          <Check size={16} /> {t("common.save")}
        </button>
        {hasOverride && (
          <button
            onClick={() => save.mutate(null)}
            disabled={save.isPending}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-[15px] font-medium text-ink-2 hover:bg-red-50 hover:text-status-red-ink"
            title={t("studentMap.clearOverrideHint")}
          >
            <X size={16} /> {t("studentMap.clearOverride")}
          </button>
        )}
        <button
          onClick={() => setEditing(false)}
          disabled={save.isPending}
          className="min-h-11 rounded-full px-3 text-[15px] font-medium text-ink-2 hover:bg-fill hover:text-ink"
        >
          {t("common.cancel")}
        </button>
      </div>
    );
  }

  // View mode — clickable pill that opens the editor. Two flavors: an
  // override is set (blue) vs falling back to the course default (gray).
  return (
    <button
      onClick={() => setEditing(true)}
      className={`group mb-3 inline-flex min-h-11 items-center gap-2 self-start rounded-full px-4 text-[15px] transition-colors duration-150 ease-soft ${
        formatted
          ? hasOverride
            ? "bg-brand-50 text-brand-700 hover:bg-brand-100"
            : "bg-white text-ink shadow-hair hover:bg-fill"
          : "bg-white text-ink-2 shadow-hair hover:bg-fill"
      }`}
    >
      <CalendarDays size={16} />
      {formatted ? (
        <>
          <span className="font-medium">
            {hasOverride
              ? t("studentMap.studentExamDate")
              : t("studentMap.courseExamDate")}
            :
          </span>
          <span className="tabular-nums">{formatted}</span>
        </>
      ) : (
        <span>{t("studentMap.setExamDate")}</span>
      )}
      <Pencil
        size={14}
        className="opacity-60 transition-opacity group-hover:opacity-100"
      />
    </button>
  );
}
