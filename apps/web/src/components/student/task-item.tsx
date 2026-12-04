"use client";

import { useState, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, XCircle, Paperclip, X, Upload, Undo2 } from "lucide-react";
import { FileTypeIcon, fileKind } from "@/components/ui/file-type-icon";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import { withDownloadName } from "@/lib/download-url";
import { useT } from "@/i18n";
import type { HomeworkItem, TodoItem } from "@studiq/types";

interface TaskItemProps {
  item: HomeworkItem | TodoItem;
  type: "homework" | "todo";
  lessonId: string;
}

export function TaskItem({ item, type, lessonId }: TaskItemProps) {
  const qc = useQueryClient();
  const t = useT();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const queryKey = type === "homework" ? ["homework", lessonId] : ["todos", lessonId];
  const lessonQueryKey = ["lessons", lessonId];

  const { mutate, isPending } = useMutation({
    mutationFn: (status: "completed" | "failed" | "pending") =>
      api.patch(`/${type === "homework" ? "homework" : "todos"}/${item.id}/mark`, {
        status,
      }),
    onMutate: async (status) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData(queryKey);
      qc.setQueryData(queryKey, (old: typeof item[] = []) =>
        old.map((i) => (i.id === item.id ? { ...i, status } : i))
      );
      return { prev };
    },
    onError: (_err, _vars, ctx) => {
      qc.setQueryData(queryKey, ctx?.prev);
    },
    onSettled: () => {
      // The mark drives task counts on the lesson page, the difficulty
      // chip on the teacher's student page, and the percent / status of
      // the topic on the learning map — invalidate all of them so every
      // surface reflects the new state without a manual refresh.
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: lessonQueryKey });
      qc.invalidateQueries({ queryKey: ["difficulties"] });
      qc.invalidateQueries({ queryKey: ["learning-map"] });
    },
  });

  const uploadMutation = useMutation({
    mutationFn: (file: File) =>
      api.uploadDirect<{ file_url: string; file_name: string }>(
        `/upload/homework/${item.id}/sign`,
        `/upload/homework/${item.id}/confirm`,
        file
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: lessonQueryKey });
    },
  });

  const removeMutation = useMutation({
    mutationFn: () => api.delete(`/upload/homework/${item.id}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey });
      qc.invalidateQueries({ queryKey: lessonQueryKey });
    },
  });

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      uploadMutation.mutate(file);
    }
    // Reset input so the same file can be re-selected
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const isPending_ = item.status === "pending";
  const isCompleted = item.status === "completed";
  const isFailed = item.status === "failed";

  // Only homework items have file fields
  const isHomework = type === "homework";
  const hwItem = isHomework ? (item as HomeworkItem) : null;
  const hasFile = hwItem?.file_url && hwItem?.file_name;

  return (
    // A row inside the lesson's tasks tile; the status shows as an icon and
    // the text, not as a tinted box.
    <div className="flex flex-wrap items-start gap-x-3 gap-y-3 py-4">
      {/* Status icon — only render once the student has marked the task.
          The empty circle on a pending task read like a checkbox the
          student should click, which it isn't. */}
      {(isCompleted || isFailed) && (
        <div className="mt-0.5 flex-shrink-0">
          {isCompleted && <CheckCircle2 size={22} className="text-green-600" />}
          {isFailed && <XCircle size={22} className="text-red-500" />}
        </div>
      )}

      {/* Content */}
      <div className="min-w-[12rem] flex-1">
        <p
          className={cn(
            "text-base font-medium",
            isCompleted && "text-ink-3 line-through",
            isFailed && "text-status-red-ink",
            isPending_ && "text-ink"
          )}
        >
          {item.title}
        </p>
        {"description" in item && item.description && (
          <p className="mt-1 text-[15px] text-ink-2">{item.description}</p>
        )}

        {/* File attachment display */}
        {isHomework && hasFile && (
          <div className="mt-2 flex w-fit max-w-full items-center gap-2 rounded-full bg-fill py-0.5 pe-0.5 ps-3">
            <FileTypeIcon kind={fileKind(null, hwItem!.file_name)} size={18} className="flex-shrink-0" />
            <a
              href={withDownloadName(hwItem!.file_url!, hwItem!.file_name)}
              target="_blank"
              rel="noopener noreferrer"
              className="max-w-[200px] truncate text-[15px] font-medium text-brand-700 hover:underline"
            >
              {hwItem!.file_name}
            </a>
            <button
              onClick={() => removeMutation.mutate()}
              disabled={removeMutation.isPending}
              className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink"
              title={t("upload.remove")}
            >
              <X size={15} />
            </button>
          </div>
        )}

        {/* Upload button for homework without file */}
        {isHomework && !hasFile && (
          <div className="mt-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,image/jpeg,image/png,image/webp"
              onChange={handleFileSelect}
              className="hidden"
            />
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={uploadMutation.isPending}
              className="-ms-1 flex min-h-11 items-center gap-1.5 rounded-full px-1 text-[15px] font-medium text-brand-700 transition-colors hover:text-brand-800 disabled:opacity-50"
            >
              {uploadMutation.isPending ? (
                <>
                  <Upload size={15} className="animate-pulse" />
                  {t("upload.uploading")}
                </>
              ) : (
                <>
                  <Paperclip size={15} />
                  {t("upload.attachFile")}
                </>
              )}
            </button>
            {uploadMutation.isError && (
              <p className="mt-1 text-[13px] text-status-red-ink">
                {uploadMutation.error.message}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Actions — pending items get the two big buttons; already-marked
          items get a small "undo" button so a misclick is recoverable. */}
      {isPending_ ? (
        <div className="ms-auto flex flex-shrink-0 gap-2">
          <button
            onClick={() => mutate("completed")}
            disabled={isPending}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
          >
            <CheckCircle2 size={16} className="text-green-600" />
            {t("student.markDone")}
          </button>
          <button
            onClick={() => mutate("failed")}
            disabled={isPending}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
          >
            <XCircle size={16} className="text-red-500" />
            {t("student.markStuck")}
          </button>
        </div>
      ) : (
        <button
          onClick={() => mutate("pending")}
          disabled={isPending}
          aria-label={t("student.undoMarkAria")}
          className="ms-auto flex-shrink-0 inline-flex min-h-11 items-center gap-1.5 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
        >
          <Undo2 size={15} />
          {t("student.undoMark")}
        </button>
      )}
    </div>
  );
}
