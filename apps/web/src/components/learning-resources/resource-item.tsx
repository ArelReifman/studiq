"use client";

import { Trash2, ArrowUpRight } from "lucide-react";
import { FileTypeIcon, fileKind } from "@/components/ui/file-type-icon";
import type { LearningResource } from "@studiq/types";
import { useT } from "@/i18n";
import { FileLink } from "@/components/ui/file-link";

interface Props {
  resource: LearningResource;
  /** Teacher view shows the delete button. */
  canManage?: boolean;
  onDelete?: (id: string) => void;
  /** Pre-resolved topic/subtopic label. Shown as a small badge so the teacher
   *  can tell which subtopic (or course-level) a resource belongs to when the
   *  list aggregates a parent topic's whole subtree. */
  topicLabel?: string | null;
}

export function ResourceItem({
  resource,
  canManage = false,
  onDelete,
  topicLabel = null,
}: Props) {
  const t = useT();
  // Full-colour file-type icon: PDF, image, or a neutral file for the rest.
  const kind = fileKind(resource.file_type, resource.file_name);

  return (
    <div className="flex items-center gap-3 border-b border-hair py-2.5 last:border-b-0">
      <FileTypeIcon kind={kind} size={32} className="flex-shrink-0" />

      <div className="min-w-0 flex-1">
        <div className="truncate text-base font-semibold text-ink">
          {resource.title}
        </div>
        {resource.description ? (
          <div className="truncate text-[13px] text-ink-2">
            {resource.description}
          </div>
        ) : (
          <div className="truncate text-[13px] text-ink-3">
            {resource.file_name}
          </div>
        )}
        {topicLabel && (
          <span className="mt-1 inline-block max-w-full truncate rounded-full bg-fill px-2 py-0.5 align-top text-[13px] font-medium text-ink-2">
            {topicLabel}
          </span>
        )}
      </div>

      <FileLink
        path={`/files/resource/${resource.id}`}
        className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-fill hover:text-brand-700"
        title={t("resources.open")}
      >
        <ArrowUpRight size={18} />
      </FileLink>

      {canManage && onDelete && (
        <button
          type="button"
          onClick={() => {
            if (confirm(t("resources.deleteConfirm"))) onDelete(resource.id);
          }}
          className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink"
          title={t("resources.delete")}
        >
          <Trash2 size={17} />
        </button>
      )}
    </div>
  );
}
