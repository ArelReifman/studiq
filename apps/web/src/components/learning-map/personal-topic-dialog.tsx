"use client";

import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (canSubmit && !pending)
            onSubmit({ name: trimmed, parentId: parentId || null });
        }}
        className="w-full rounded-tile bg-white shadow-lift flex max-w-sm flex-col gap-4 p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold text-ink">{title}</h2>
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

        <label className="flex flex-col gap-1">
          <span className="text-[13px] font-semibold text-ink-2">
            {t("personalTopics.nameLabel")}
          </span>
          <input
            autoFocus
            value={name}
            maxLength={120}
            onChange={(e) => setName(e.target.value)}
            className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 min-h-11"
          />
        </label>

        {mode === "edit" && topic?.original_name && (
          <p className="text-[13px] text-ink-3">
            {t("personalTopics.originalName", { name: topic.original_name })}
          </p>
        )}

        {mode === "add" && (
          <label className="flex flex-col gap-1">
            <span className="text-[13px] font-semibold text-ink-2">
              {t("personalTopics.parentLabel")}
            </span>
            <div className="relative">
              <select
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                className="min-h-11 w-full appearance-none rounded-field border-0 bg-fill pe-11 ps-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="">{t("personalTopics.noParent")}</option>
                {rootTopics.map((tp) => (
                  <option key={tp.id} value={tp.id}>
                    {tp.name}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3"
              />
            </div>
          </label>
        )}

        {error && (
          <p className="text-[13px] font-medium text-status-red-ink">{t("personalTopics.error")}</p>
        )}

        <div className="flex items-center gap-2 justify-end flex-wrap">
          {mode === "edit" && topic?.original_name && onRestore && (
            <button
              type="button"
              onClick={onRestore}
              disabled={pending}
              className="me-auto inline-flex min-h-11 items-center rounded-full px-3 text-[15px] font-medium text-ink-2 hover:bg-fill hover:text-brand-700 disabled:opacity-50"
            >
              {t("personalTopics.restoreName")}
            </button>
          )}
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
            disabled={!canSubmit || pending}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
          >
            {mode === "add" ? t("personalTopics.addSubmit") : t("common.save")}
          </button>
        </div>
      </form>
    </div>
  );
}
