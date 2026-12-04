"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { Button } from "@/components/ui/button";
import { FileTypeIcon, fileKind } from "@/components/ui/file-type-icon";
import { TaskItem } from "@/components/student/task-item";
import { LessonSolutionUpload } from "@/components/student/lesson-solution-upload";
import { formatDate } from "@/lib/utils";
import { withDownloadName } from "@/lib/download-url";
import type { LessonWithItems } from "@studiq/types";
import Link from "next/link";
import { ArrowLeft, MessageSquare, Check, Map, Pencil, CheckCircle2 } from "lucide-react";
import { useT } from "@/i18n";

export default function LessonDetailPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const t = useT();
  const qc = useQueryClient();

  const { data: lesson, isLoading } = useQuery<LessonWithItems>({
    queryKey: ["lessons", id],
    queryFn: () => api.get(`/lessons/${id}`),
  });

  const [reflection, setReflection] = useState("");
  const [justSaved, setJustSaved] = useState(false);
  // When reflection has been saved, the card collapses into a "submitted"
  // state. The student can re-open the editor to revise — but the default
  // is closure, not "you can keep typing forever".
  const [editing, setEditing] = useState(false);

  // Sync the textarea when server data arrives / changes
  useEffect(() => {
    if (lesson?.student_reflection !== undefined) {
      setReflection(lesson.student_reflection ?? "");
    }
  }, [lesson?.student_reflection]);

  const saveReflection = useMutation({
    mutationFn: () =>
      api.patch(`/lessons/${id}/reflection`, { reflection: reflection.trim() }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["lessons", id] });
      qc.invalidateQueries({ queryKey: ["lessons"] });
      setJustSaved(true);
      setEditing(false);
      setTimeout(() => setJustSaved(false), 2000);
    },
  });

  if (isLoading) return <div className="text-base text-ink-3">{t("common.loading")}</div>;
  if (!lesson) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[50vh] text-center px-4">
        <h2 className="mb-2 text-[22px] font-semibold text-ink">
          {t("lessons.notFound")}
        </h2>
        <p className="mb-5 max-w-md text-base text-ink-2">
          {t("lessons.notFoundHint")}
        </p>
        <Link
          href="/student/map"
          className="inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
        >
          <Map size={16} />
          {t("student.backToMap")}
        </Link>
      </div>
    );
  }

  const hasMaterial = !!lesson.material_url;
  const originalReflection = lesson.student_reflection ?? "";
  const isDirty = reflection.trim() !== originalReflection.trim();

  return (
    <div>
      {/* /student/lessons doesn't exist as a list page (lessons are reached
          from the map or dashboard), so the back action uses router history
          and falls back to /student/map if there's nothing to go back to. */}
      <button
        type="button"
        onClick={() => {
          if (window.history.length > 1) router.back();
          else router.push("/student/map");
        }}
        className="-ms-1 mb-4 inline-flex min-h-11 items-center gap-1.5 rounded-full px-1 text-[15px] font-medium text-brand-700 transition-colors hover:text-brand-800"
      >
        <ArrowLeft size={16} className="rtl:rotate-180" /> {t("lessons.back")}
      </button>

      <div className="mb-8 motion-safe:animate-rise">
        <span className="mb-3 inline-flex items-center rounded-full bg-brand-50 px-2.5 py-1 text-[13px] font-semibold text-brand-700">
          {t(`status.${lesson.status}`)}
        </span>
        <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{lesson.title}</h1>
        {lesson.description && (
          <p className="mt-2 text-base text-ink-2">{lesson.description}</p>
        )}
        <p className="mt-2 text-[13px] text-ink-3">
          {formatDate(lesson.generated_at)}
        </p>
      </div>

      {/* Material and the student's solution side by side on wide screens:
          "see the questions, then submit my answers" in one glance. */}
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

      {/* Student's own solution upload — sits right under the teacher's
          material so it's easy to "see the questions, then submit my
          answers" in a single scroll. */}
      <LessonSolutionUpload
        lessonId={id}
        solutionUrl={lesson.student_solution_url}
        solutionName={lesson.student_solution_name}
      />
      </div>

      {(lesson.homework_items.length > 0 || lesson.todo_items.length > 0) && (
        <Tile className="mb-4">
          <h2 className="mb-1 text-[22px] font-semibold text-ink">{t("student.tasks")}</h2>
          <div className="divide-y divide-[rgba(29,29,31,0.12)]">
            {/* Legacy homework items (older lessons) */}
            {lesson.homework_items.map((item) => (
              <TaskItem key={item.id} item={item} type="homework" lessonId={id} />
            ))}
            {lesson.todo_items.map((item) => (
              <TaskItem key={item.id} item={item} type="todo" lessonId={id} />
            ))}
          </div>
        </Tile>
      )}

      {/* Student reflection */}
      {/* Once a reflection has been saved, the card flips into a "submitted"
          state with closure messaging + a CTA back to the map. Re-opens for
          edit if the student wants to revise. Without this, the page just
          left them stranded after they hit save — no signal that the loop
          had closed. */}
      {originalReflection && !editing ? (
        <Tile>
          <div className="flex items-start gap-3">
            <CheckCircle2 size={24} className="mt-0.5 flex-shrink-0 text-green-600" />
            <div className="min-w-0 flex-1">
              <h2 className="text-[22px] font-semibold text-ink">
                {t("student.reflectionSubmittedTitle")}
              </h2>
              <p className="mt-1 text-base text-ink-2">
                {t("student.reflectionSubmittedBody")}
              </p>
              <blockquote className="mt-3 whitespace-pre-wrap rounded-tile-sm bg-fill px-4 py-3 text-base text-ink-2">
                {originalReflection}
              </blockquote>
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Link
                  href="/student/map"
                  className="inline-flex min-h-11 items-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
                >
                  <Map size={16} />
                  {t("student.backToMap")}
                </Link>
                <button
                  type="button"
                  onClick={() => setEditing(true)}
                  className="inline-flex min-h-11 items-center gap-2 rounded-full border border-hair-strong bg-fill px-5 text-base font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
                >
                  <Pencil size={15} />
                  {t("student.editReflection")}
                </button>
              </div>
            </div>
          </div>
        </Tile>
      ) : (
        <Tile>
          <div className="mb-2 flex items-center gap-2">
            <MessageSquare size={18} className="text-ink-2" />
            <h2 className="text-[22px] font-semibold text-ink">{t("student.reflection")}</h2>
          </div>
          <p className="mb-3 text-[15px] text-ink-2">
            {t("student.reflectionHint")}
          </p>
          <textarea
            value={reflection}
            onChange={(e) => setReflection(e.target.value)}
            placeholder={t("student.reflectionPlaceholder")}
            rows={4}
            maxLength={2000}
            className="w-full resize-none rounded-field border-0 bg-fill px-4 py-3 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
          <div className="mt-3 flex items-center justify-between gap-2">
            <span className="text-[13px] text-ink-3 tabular-nums">
              {reflection.length}/2000
            </span>
            <div className="flex items-center gap-2">
              {justSaved && (
                <span className="inline-flex items-center gap-1 text-[13px] font-medium text-status-green-ink">
                  <Check size={14} /> {t("student.reflectionSaved")}
                </span>
              )}
              {editing && originalReflection && (
                <button
                  type="button"
                  onClick={() => {
                    setReflection(originalReflection);
                    setEditing(false);
                  }}
                  className="min-h-11 rounded-full px-3 text-[15px] text-ink-2 transition-colors hover:bg-fill hover:text-ink"
                >
                  {t("common.cancel")}
                </button>
              )}
              <Button
                size="sm"
                disabled={!isDirty || saveReflection.isPending}
                onClick={() => saveReflection.mutate()}
              >
                {saveReflection.isPending
                  ? t("student.saving")
                  : t("student.saveReflection")}
              </Button>
            </div>
          </div>
          {saveReflection.isError && (
            <p className="mt-2 text-[13px] text-status-red-ink">
              {saveReflection.error.message}
            </p>
          )}
        </Tile>
      )}
    </div>
  );
}
