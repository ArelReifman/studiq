"use client";

import { useState } from "react";
import { X } from "lucide-react";
import type { LearningMapTopic } from "@studiq/types";
import { useT } from "@/i18n";

/**
 * Teacher-only dialog on a student's learning map.
 *   mode "add"  → name + optional parent (a top-level topic) for a new
 *                 topic that exists only for this student.
 *   mode "edit" → rename a topic for this student only. For a course topic
 *                 this sets a custom name (the syllabus is unchanged), and
 *                 "restore original name" removes it.
 */
export function PersonalTopicDialog({
  mode,
  topic,
  rootTopics,
  studentName,
  pending,
  error,
  onSubmit,
  onRestore,
  onClose,
}: {
  mode: "add" | "edit";
  topic?: LearningMapTopic;
  /** Top-level topics the new topic can go under (mode "add"). */
  rootTopics: LearningMapTopic[];
  studentName: string | null;
  pending: boolean;
  error: boolean;
  onSubmit: (values: { name: string; parentId: string | null }) => void;
  onRestore?: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(mode === "edit" ? (topic?.name ?? "") : "");
  const [parentId, setParentId] = useState<string>("");

  const trimmed = name.trim();
  const unchanged = mode === "edit" && trimmed === topic?.name;
  const canSubmit = trimmed.length > 0 && trimmed.length <= 120 && !unchanged;

  const title =
    mode === "add"
      ? t("personalTopics.addTitle")
      : t("personalTopics.renameTitle");
  const forWhom = studentName
    ? t("personalTopics.onlyFor", { name: studentName })
    : t("personalTopics.onlyForStudent");

  return (
    <div
      className="fixed inset-0 z-50 bg-black/30 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !pending)
            onSubmit({ name: trimmed, parentId: parentId || null });
        }}
        className="bg-white rounded-xl shadow-xl w-full max-w-sm p-5 flex flex-col gap-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">{title}</h2>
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

        <label className="flex flex-col gap-1">
          <span className="text-xs font-medium text-gray-700">
            {t("personalTopics.nameLabel")}
          </span>
          <input
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </label>

        {mode === "edit" && topic?.original_name && (
          <p className="text-xs text-gray-500">
            {t("personalTopics.originalName", { name: topic.original_name })}
          </p>
        )}

        {mode === "add" && (
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-gray-700">
              {t("personalTopics.parentLabel")}
            </span>
            <select
              value={parentId}
              onChange={(e) => setParentId(e.target.value)}
              className="border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              <option value="">{t("personalTopics.noParent")}</option>
              {rootTopics.map((tp) => (
                <option key={tp.id} value={tp.id}>
                  {tp.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {error && (
          <p className="text-xs text-red-600">{t("personalTopics.error")}</p>
        )}

        <div className="flex items-center gap-2 justify-end flex-wrap">
          {mode === "edit" && topic?.original_name && onRestore && (
            <button
              type="button"
              onClick={onRestore}
              disabled={pending}
              className="me-auto text-xs text-gray-600 hover:text-brand-700 disabled:opacity-50"
            >
              {t("personalTopics.restoreName")}
            </button>
          )}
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
            disabled={!canSubmit || pending}
            className="text-sm text-white bg-brand-600 hover:bg-brand-700 disabled:opacity-50 rounded-lg px-4 py-2"
          >
            {mode === "add" ? t("personalTopics.addSubmit") : t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}
