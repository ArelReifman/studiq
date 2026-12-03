"use client";

/**
 * Lesson-level "your solution" upload card. Sits below the teacher's
 * lesson material on the student lesson page so the student can upload
 * a single PDF / image with their answers and the teacher can see it on
 * their side without exchanging messages.
 *
 * Independent of per-task homework attachments (those still live on
 * each individual task).
 */
import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Upload, X, Paperclip } from "lucide-react";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { FileTypeIcon, fileKind } from "@/components/ui/file-type-icon";
import { useT } from "@/i18n";
import { withDownloadName } from "@/lib/download-url";

interface Props {
  lessonId: string;
  solutionUrl: string | null;
  solutionName: string | null;
}

export function LessonSolutionUpload({
  lessonId,
  solutionUrl,
  solutionName,
}: Props) {
  const t = useT();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const isRemoving = useRef(false);

  // Anti-flicker local state. The component is fed `solutionUrl`/`solutionName`
  // from the parent ["lessons", lessonId] query. After a successful upload the
  // mutation triggers a background refetch (plus the Realtime lesson_sessions
  // echo), but until the refreshed lesson data lands the props still say
  // "no solution", which would briefly flip the card back to the empty
  // upload state — the visible flicker. We hold the confirmed file locally so
  // the card shows the uploaded state immediately and stays put through the
  // refetch. Server props remain the source of truth (see effective* below).
  const [justUploaded, setJustUploaded] = useState<{
    url: string;
    name: string;
  } | null>(null);
  // Optimistic removal flag. The DELETE request can take ~1s; without this the
  // card keeps showing the file (button just dimmed) until the request + refetch
  // finish, which feels slow. We hide the file immediately on click and only
  // roll back if the DELETE fails.
  const [optimisticRemoved, setOptimisticRemoved] = useState(false);

  const upload = useMutation({
    mutationFn: (file: File) =>
      api.uploadDirect<{ student_solution_url: string; student_solution_name: string }>(
        `/upload/lesson/${lessonId}/solution/sign`,
        `/upload/lesson/${lessonId}/solution/confirm`,
        file
      ),
    onMutate: () => {
      // A fresh upload supersedes any prior optimistic removal so the new file
      // is never hidden by a stale "removed" flag.
      setOptimisticRemoved(false);
    },
    onSuccess: (data) => {
      // Show the uploaded file right away, before the refetch arrives.
      setJustUploaded({
        url: data.student_solution_url,
        name: data.student_solution_name,
      });
      // The confirm endpoint only updates this lesson's lesson_sessions row
      // (student_solution_url/name) — it does NOT touch tasks/homework/todos.
      // So refetching this single lesson is enough for the student's own view.
      // Cross-surface refresh (teacher map/student list) is handled by the
      // teacher's separate Realtime subscription, not by invalidating the
      // student's own cache here. Broad invalidations were redundant and
      // collided with the Realtime echo of this same write, causing repeated
      // GET /lessons/:id refetches and visible flicker.
      qc.invalidateQueries({ queryKey: ["lessons", lessonId] });
    },
  });

  const remove = useMutation({
    mutationFn: () => api.delete(`/upload/lesson/${lessonId}/solution`),
    onMutate: () => {
      // Hide the file instantly; the DELETE + refetch finish in the background.
      setOptimisticRemoved(true);
    },
    onSuccess: () => {
      // Drop the local override so the card follows the server (now empty).
      setJustUploaded(null);
      // Only this lesson's detail query needs refreshing — removing a solution
      // only clears lesson_sessions.student_solution_url/name, which the
      // dashboard/map ["lessons"] lists don't render. The broad ["lessons"]
      // prefix was redundant (it overlaps ["lessons", lessonId] → duplicate
      // refetch of the mounted detail query, same issue fixed on upload) and
      // the Realtime lesson_sessions echo already covers any other surface.
      qc.invalidateQueries({ queryKey: ["lessons", lessonId] });
    },
    onError: () => {
      // DELETE failed — restore the file. The existing remove.isError message
      // surfaces the error to the student.
      setOptimisticRemoved(false);
    },
    onSettled: () => {
      isRemoving.current = false;
    },
  });

  // Server data wins once it arrives; the local fallback only covers the gap
  // between a successful upload and the refetch/Realtime echo catching up.
  // `optimisticRemoved` overrides both so deletion feels instant.
  const effectiveUrl = optimisticRemoved
    ? null
    : solutionUrl ?? justUploaded?.url ?? null;
  const effectiveName = optimisticRemoved
    ? null
    : solutionName ?? justUploaded?.name ?? null;

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) upload.mutate(file);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const hasSolution = !!effectiveUrl;

  return (
    <Tile>
      <div className="mb-1 flex items-center gap-2">
        <Paperclip size={15} className="text-ink-2" />
        <h2 className="text-[13px] font-semibold text-ink-2">{t("student.yourSolution")}</h2>
      </div>
      <p className="mb-3 text-[15px] text-ink-2">{t("student.solutionHint")}</p>

      {hasSolution ? (
        <div className="flex items-center gap-3 rounded-tile-sm bg-fill py-1 pe-1 ps-3">
          <FileTypeIcon kind={fileKind(null, effectiveName)} size={24} className="flex-shrink-0" />
          <a
            href={withDownloadName(effectiveUrl, effectiveName)}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 truncate text-base font-semibold text-brand-700 hover:underline"
          >
            {effectiveName || t("student.yourSolution")}
          </a>
          <button
            onClick={() => {
              if (isRemoving.current) return;
              isRemoving.current = true;
              remove.mutate();
            }}
            disabled={remove.isPending}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink disabled:opacity-50"
            title={t("upload.remove")}
          >
            <X size={16} />
          </button>
        </div>
      ) : (
        <>
          <input
            ref={fileInputRef}
            type="file"
            accept=".pdf,image/jpeg,image/png,image/webp"
            onChange={handleFileSelect}
            className="hidden"
          />
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={upload.isPending}
            className="flex min-h-12 w-full items-center justify-center gap-2 rounded-tile-sm border-[1.5px] border-dashed border-hair-strong px-4 text-base font-medium text-ink-2 transition-colors duration-150 ease-soft hover:border-brand-400 hover:bg-brand-50/50 hover:text-brand-700 disabled:opacity-50"
          >
            {upload.isPending ? (
              <>
                <Upload size={16} className="animate-pulse" />
                {t("upload.uploading")}
              </>
            ) : (
              <>
                <Upload size={16} />
                {t("student.uploadSolution")}
              </>
            )}
          </button>
        </>
      )}

      {upload.isError && (
        <p className="mt-2 text-[13px] text-status-red-ink">{upload.error.message}</p>
      )}
      {remove.isError && (
        <p className="mt-2 text-[13px] text-status-red-ink">{remove.error.message}</p>
      )}
    </Tile>
  );
}
