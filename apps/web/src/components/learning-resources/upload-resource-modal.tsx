"use client";

import { useState, useMemo, useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import { learningResourcesApi } from "@/lib/api";
import type { LearningResourceVisibility } from "@studiq/types";

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
]);

export interface TopicOption {
  id: string;
  name: string;
  /** Indent level for nested rendering — 0 = root, 1 = subtopic. */
  depth?: number;
}

interface Props {
  courseId: string;
  /** Optional list to populate the scope dropdown. When empty: course-only. */
  topics?: TopicOption[];
  /** Pre-select this topic in the dropdown. */
  defaultTopicId?: string | null;
  /** When set, the resource becomes private to that one student. Used when
   *  the modal is opened from a specific student's Learning Map. */
  studentId?: string | null;
  onClose: () => void;
}

export function UploadResourceModal({
  courseId,
  topics = [],
  defaultTopicId = null,
  studentId = null,
  onClose,
}: Props) {
  const t = useT();
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [topicId, setTopicId] = useState<string | "">(defaultTopicId ?? "");
  const [visibility, setVisibility] =
    useState<LearningResourceVisibility>("teacher_only");
  const [error, setError] = useState<string | null>(null);

  // Keep the selected topic in sync with the active topic/subtopic the modal
  // was opened from. Without this, `topicId` is captured once at mount and can
  // hold a stale topic id from a previously active topic, causing the resource
  // to be saved under the wrong topic. Manual dropdown selections are preserved
  // because `defaultTopicId` is stable while the modal is open.
  useEffect(() => {
    setTopicId(defaultTopicId ?? "");
  }, [defaultTopicId]);

  const upload = useMutation({
    meta: { notify: studentId ? { studentId } : { courseId } },
    mutationFn: () => {
      if (!file) throw new Error(t("resources.fileRequired"));
      return learningResourcesApi.upload(file, {
        course_id: courseId,
        topic_id: topicId || null,
        student_id: studentId ?? null,
        title: title.trim(),
        description: description.trim() || null,
        visibility,
      });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["learning-resources"] });
      onClose();
    },
    onError: (err) => {
      setError((err as Error).message || t("resources.uploadError"));
    },
  });

  const isValid = useMemo(() => {
    if (!title.trim()) return false;
    if (!file) return false;
    return true;
  }, [title, file]);

  function handleFile(f: File | null) {
    setError(null);
    if (!f) {
      setFile(null);
      return;
    }
    if (f.size > MAX_FILE_SIZE) {
      setError(t("resources.fileTooLarge"));
      return;
    }
    if (!ALLOWED_TYPES.has(f.type)) {
      setError(t("resources.invalidFileType"));
      return;
    }
    setFile(f);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <div className="w-full rounded-tile bg-white shadow-lift max-w-md">
        <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
          <h2 className="text-xl font-semibold text-ink">
            {t("resources.uploadTitle")}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="-me-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink"
            aria-label={t("resources.cancel")}
          >
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4 px-6 py-4">
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("resources.titleLabel")}
            </label>
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={255}
              placeholder={t("resources.titlePlaceholder")}
              className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 min-h-11"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("resources.descriptionLabel")}
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={2000}
              rows={2}
              placeholder={t("resources.descriptionPlaceholder")}
              className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none py-3"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("resources.fileLabel")}
            </label>
            <input
              type="file"
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
              className="block w-full text-[15px] text-ink-2 file:me-3 file:min-h-11 file:cursor-pointer file:rounded-full file:border file:border-solid file:border-hair-strong file:bg-fill file:px-5 file:text-[15px] file:font-medium file:text-ink hover:file:bg-gray-200"
            />
            {file && (
              <div className="mt-1.5 truncate text-[13px] text-ink-3">
                {file.name} · {Math.round(file.size / 1024)} KB
              </div>
            )}
          </div>

          {topics.length > 0 && (
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
                {t("resources.scopeLabel")}
              </label>
              <div className="relative">
                <select
                  value={topicId}
                  onChange={(e) => setTopicId(e.target.value)}
                  className="min-h-11 w-full appearance-none rounded-field border-0 bg-fill pe-11 ps-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <option value="">{t("resources.scopeWholeCourse")}</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>
                      {topic.depth ? "— " : ""}
                      {topic.name}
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

          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("resources.visibilityLabel")}
            </label>
            <div className="flex flex-col gap-1.5 text-base">
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-base text-ink">
                <input
                  type="radio"
                  name="vis"
                  checked={visibility === "teacher_only"}
                  onChange={() => setVisibility("teacher_only")}
                />
                {t("resources.visibilityTeacher")}
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-2.5 text-base text-ink">
                <input
                  type="radio"
                  name="vis"
                  checked={visibility === "student_visible"}
                  onChange={() => setVisibility("student_visible")}
                />
                {t("resources.visibilityStudent")}
              </label>
            </div>
          </div>

          {error && (
            <div className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
              {error}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-6 pb-6 pt-2">
          <Button variant="ghost" onClick={onClose} disabled={upload.isPending}>
            {t("resources.cancel")}
          </Button>
          <Button
            onClick={() => upload.mutate()}
            disabled={!isValid || upload.isPending}
          >
            {upload.isPending ? "…" : t("resources.submit")}
          </Button>
        </div>
      </div>
    </div>
  );
}
