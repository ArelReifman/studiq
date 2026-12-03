"use client";

import { useState } from "react";
import { X } from "lucide-react";
import type { LearningMapTopic } from "@studiq/types";
import { useT } from "@/i18n";

/**
 * Teacher-only dialog: remove a COURSE topic (and its subtopics) from one
 * student's learning map. The syllabus and other students don't change, and
 * "restore" brings it back. When the topic has lessons, the teacher chooses
 * to keep them (default) or delete them for good.
 */
export function HideTopicDialog({
  topic,
  studentName,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  topic: LearningMapTopic;
  studentName: string | null;
  pending: boolean;
  error: boolean;
  onConfirm: (deleteLessons: boolean) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [deleteLessons, setDeleteLessons] = useState(false);
  // Rolled up on the map: a topic's count includes its subtopics' lessons,
  // the same set the server deletes.
  const lessonCount = topic.stats.lessons_total;
  const forWhom = studentName
    ? t("hiddenTopics.onlyFor", { name: studentName })
    : t("hiddenTopics.onlyForStudent");

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) onConfirm(lessonCount > 0 && deleteLessons);
        }}
        className="w-full rounded-tile bg-white shadow-lift flex max-w-sm flex-col gap-4 p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-ink">
              {t("hiddenTopics.title", { name: topic.name })}
            </h2>
            <p className="mt-0.5 text-[13px] text-ink-3">{forWhom}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.cancel")}
            className="-me-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>

        {lessonCount > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("hiddenTopics.lessonsQuestion", { count: lessonCount })}
            </legend>
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 text-base text-ink">
              <input
                type="radio"
                name="lessons"
                checked={!deleteLessons}
                onChange={() => setDeleteLessons(false)}
                className="mt-0.5 h-5 w-5 flex-shrink-0 accent-brand-600"
              />
              <span>{t("hiddenTopics.keepLessons")}</span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-start gap-2.5 py-1.5 text-base text-ink">
              <input
                type="radio"
                name="lessons"
                checked={deleteLessons}
                onChange={() => setDeleteLessons(true)}
                className="mt-0.5 h-5 w-5 flex-shrink-0 accent-brand-600"
              />
              <span>{t("hiddenTopics.deleteLessons", { count: lessonCount })}</span>
            </label>
            {deleteLessons && (
              <p className="text-[13px] font-medium text-status-red-ink">{t("hiddenTopics.deleteWarning")}</p>
            )}
          </fieldset>
        ) : (
          <p className="text-base text-ink">{t("hiddenTopics.noLessons")}</p>
        )}

        {error && <p className="text-[13px] font-medium text-status-red-ink">{t("hiddenTopics.error")}</p>}

        <div className="flex items-center gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="inline-flex min-h-11 items-center justify-center rounded-full px-5 text-base font-medium text-ink-2 transition-colors hover:bg-fill hover:text-ink"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={pending}
            className={`inline-flex min-h-11 items-center justify-center rounded-full px-6 text-base font-medium text-white transition-colors disabled:opacity-50 ${
              deleteLessons && lessonCount > 0
                ? "bg-red-600 hover:bg-red-700"
                : "bg-brand-600 hover:bg-brand-700"
            }`}
          >
            {deleteLessons && lessonCount > 0
              ? t("hiddenTopics.submitDelete")
              : t("hiddenTopics.submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
