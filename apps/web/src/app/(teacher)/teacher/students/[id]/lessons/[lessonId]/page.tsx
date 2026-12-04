"use client";

/**
 * Teacher's read-only view of a single student lesson. Mirrors the
 * student lesson page so the teacher can see exactly what the student
 * sees — material PDF, tasks, reflection, and the teacher's own review
 * decision — without needing to log in as the student.
 *
 * Tasks here are display-only (not interactive): the teacher should
 * never mark items "completed/failed" on the student's behalf.
 */
import { useQuery } from "@tanstack/react-query";
import { useParams } from "next/navigation";
import { withDownloadName } from "@/lib/download-url";
import Link from "next/link";
import {
  ArrowLeft,
  FileText,
  MessageSquare,
  CheckCircle2,
  XCircle,
  Circle,
  ClipboardCheck,
  RotateCw,
  ArrowUp,
} from "lucide-react";
import { useState } from "react";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { FileTypeIcon, fileKind } from "@/components/ui/file-type-icon";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LessonReviewModal } from "@/components/teacher/lesson-review-modal";
import { formatDate } from "@/lib/utils";
import { useT } from "@/i18n";
import type { LessonWithItems } from "@studiq/types";

export default function TeacherLessonDetailPage() {
  const t = useT();
  const { id, lessonId } = useParams<{ id: string; lessonId: string }>();
  const [reviewOpen, setReviewOpen] = useState(false);

  const { data: lesson, isLoading } = useQuery<LessonWithItems>({
    queryKey: ["lessons", lessonId],
    queryFn: () => api.get(`/lessons/${lessonId}`),
  });

  if (isLoading)
    return <div className="text-base text-ink-3">{t("common.loading")}</div>;
  if (!lesson)
    return <div className="text-base text-ink-3">{t("lessons.notFound")}</div>;

  const hasMaterial = !!lesson.material_url;
  const allItems = [...lesson.homework_items, ...lesson.todo_items];

  return (
    <div>
      <Link
        href={`/teacher/students/${id}`}
        className="mb-4 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-brand-700 hover:text-brand-600"
      >
        <ArrowLeft size={16} className="rtl:rotate-180" />{" "}
        {t("studentDetail.backToStudent")}
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 motion-safe:animate-rise">
        <div className="min-w-0">
          <Badge variant="default" className="mb-3">
            {t(`status.${lesson.status}`)}
          </Badge>
          <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{lesson.title}</h1>
          {lesson.description && (
            <p className="mt-2 text-base text-ink-2">{lesson.description}</p>
          )}
          <p className="mt-2 text-[13px] tabular-nums text-ink-3">
            {formatDate(lesson.generated_at)}
          </p>
        </div>
        <Button
          onClick={() => setReviewOpen(true)}
          variant="secondary"
          className="flex-shrink-0"
        >
          <ClipboardCheck size={17} />
          {t("lessonReview.openButton")}
        </Button>
      </div>

      {/* Material and the student's solution side by side on wide screens,
          the same pair the student sees. */}
      <div className={`mb-4 grid gap-4 ${hasMaterial ? "sm:grid-cols-2" : ""}`}>
      {/* Lesson material PDF */}
      {hasMaterial && (
        <Tile className="justify-center">
          <div className="flex items-center gap-4">
            <FileTypeIcon
              kind={fileKind(null, lesson.material_name ?? lesson.material_url)}
              size={44}
              className="flex-shrink-0"
            />
            <div className="min-w-0 flex-1">
              <p className="mb-0.5 text-[13px] font-semibold text-ink-2">
                {t("student.lessonMaterial")}
              </p>
              <a
                href={withDownloadName(lesson.material_url!, lesson.material_name)}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-base font-semibold text-brand-700 hover:underline"
              >
                {lesson.material_name || t("createLesson.material")}
              </a>
            </div>
          </div>
        </Tile>
      )}

      {/* Student-uploaded solution — read-only on the teacher side. The
          student is the only one who can upload or remove. We always
          render the slot so the teacher knows the feature exists; the
          empty state explains who's expected to fill it. */}
      <Tile className="justify-center">
        <div className="flex items-center gap-4">
          {lesson.student_solution_url ? (
            <FileTypeIcon
              kind={fileKind(null, lesson.student_solution_name ?? lesson.student_solution_url)}
              size={44}
              className="flex-shrink-0"
            />
          ) : (
            <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-fill">
              <FileText size={20} className="text-ink-3" />
            </div>
          )}
          <div className="min-w-0 flex-1">
            <p className="mb-0.5 text-[13px] font-semibold text-ink-2">
              {t("student.yourSolution")}
            </p>
            {lesson.student_solution_url ? (
              <a
                href={withDownloadName(lesson.student_solution_url, lesson.student_solution_name)}
                target="_blank"
                rel="noopener noreferrer"
                className="block truncate text-base font-semibold text-status-green-ink hover:underline"
              >
                {lesson.student_solution_name || t("student.yourSolution")}
              </a>
            ) : (
              <p className="text-base text-ink-3">
                {t("studentDetail.solutionEmpty")}
              </p>
            )}
          </div>
        </div>
      </Tile>
      </div>

      {/* Tasks — read-only for teacher */}
      {allItems.length > 0 && (
        <Tile className="mb-4">
          <h2 className="mb-1 text-[22px] font-semibold text-ink">
            {t("student.tasks")}
          </h2>
          <div className="divide-y divide-[rgba(29,29,31,0.12)]">
            {allItems.map((item) => (
              <ReadOnlyTaskRow
                key={item.id}
                title={item.title}
                description={item.description}
                status={item.status}
              />
            ))}
          </div>
        </Tile>
      )}

      {/* Student reflection — read-only */}
      <Tile>
        <div className="mb-2 flex items-center gap-2">
          <MessageSquare size={18} className="text-ink-2" />
          <h2 className="text-[22px] font-semibold text-ink">
            {t("student.reflection")}
          </h2>
        </div>
        {lesson.student_reflection ? (
          <blockquote className="whitespace-pre-wrap break-words rounded-tile-sm bg-fill px-4 py-3 text-base text-ink">
            {lesson.student_reflection}
          </blockquote>
        ) : (
          <p className="text-base text-ink-3">
            {t("studentDetail.reflectionEmpty")}
          </p>
        )}
      </Tile>

      {/* Teacher review verdict — show what was already decided */}
      {lesson.teacher_decision && (
        <Tile className="mt-4">
          <div className="flex items-start gap-3">
            {lesson.teacher_decision === "repeat" && (
              <RotateCw
                size={20}
                className="mt-0.5 flex-shrink-0 text-status-amber-ink"
              />
            )}
            {lesson.teacher_decision === "next_level" && (
              <ArrowUp
                size={20}
                className="mt-0.5 flex-shrink-0 text-brand-600"
              />
            )}
            {lesson.teacher_decision === "next_topic" && (
              <CheckCircle2
                size={20}
                className="mt-0.5 flex-shrink-0 text-status-green-ink"
              />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold text-ink">
                {t(
                  `lessonReview.${
                    lesson.teacher_decision === "repeat"
                      ? "repeat"
                      : lesson.teacher_decision === "next_level"
                      ? "nextLevel"
                      : "nextTopic"
                  }`
                )}
              </p>
              {lesson.teacher_review_note && (
                <p className="mt-1 whitespace-pre-wrap break-words text-base text-ink-2">
                  {lesson.teacher_review_note}
                </p>
              )}
            </div>
          </div>
        </Tile>
      )}

      {reviewOpen && (
        <LessonReviewModal
          lesson={lesson}
          onClose={() => setReviewOpen(false)}
        />
      )}
    </div>
  );
}

function ReadOnlyTaskRow({
  title,
  description,
  status,
}: {
  title: string;
  description: string | null;
  status: string;
}) {
  const isCompleted = status === "completed";
  const isFailed = status === "failed";
  return (
    <div className="flex items-start gap-3 py-4">
      <div className="mt-0.5 flex-shrink-0">
        {isCompleted && (
          <CheckCircle2 size={22} className="text-green-600" />
        )}
        {isFailed && <XCircle size={22} className="text-red-500" />}
        {!isCompleted && !isFailed && (
          <Circle size={22} className="text-ink-3" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p
          className={`text-base font-medium ${
            isCompleted
              ? "text-ink-3 line-through"
              : isFailed
              ? "text-status-red-ink"
              : "text-ink"
          }`}
        >
          {title}
        </p>
        {description && (
          <p className="mt-1 text-[15px] text-ink-2">{description}</p>
        )}
      </div>
    </div>
  );
}
