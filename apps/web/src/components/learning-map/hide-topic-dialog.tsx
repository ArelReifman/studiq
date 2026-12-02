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
      className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!pending) onConfirm(lessonCount > 0 && deleteLessons);
        }}
        className="bg-white rounded-xl shadow-xl w-full max-w-sm p-5 flex flex-col gap-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">
              {t("hiddenTopics.title", { name: topic.name })}
            </h2>
            <p className="text-xs text-gray-500 mt-0.5">{forWhom}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("common.cancel")}
            className="text-gray-400 hover:text-gray-600"
          >
            <X size={18} />
          </button>
        </div>

        {lessonCount > 0 ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-xs font-medium text-gray-700 mb-1">
              {t("hiddenTopics.lessonsQuestion", { count: lessonCount })}
            </legend>
            <label className="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input
                type="radio"
                name="lessons"
                checked={!deleteLessons}
                onChange={() => setDeleteLessons(false)}
                className="mt-1"
              />
              <span>{t("hiddenTopics.keepLessons")}</span>
            </label>
            <label className="flex items-start gap-2 text-sm text-gray-800 cursor-pointer">
              <input
                type="radio"
                name="lessons"
                checked={deleteLessons}
                onChange={() => setDeleteLessons(true)}
                className="mt-1"
              />
              <span>{t("hiddenTopics.deleteLessons", { count: lessonCount })}</span>
            </label>
            {deleteLessons && (
              <p className="text-xs text-red-600">{t("hiddenTopics.deleteWarning")}</p>
            )}
          </fieldset>
        ) : (
          <p className="text-sm text-gray-700">{t("hiddenTopics.noLessons")}</p>
        )}

        {error && <p className="text-xs text-red-600">{t("hiddenTopics.error")}</p>}

        <div className="flex items-center gap-2 justify-end">
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2"
          >
            {t("common.cancel")}
          </button>
          <button
            type="submit"
            disabled={pending}
            className={`text-sm text-white rounded-lg px-4 py-2 disabled:opacity-50 ${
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
