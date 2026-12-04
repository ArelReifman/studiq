"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { Course } from "@studiq/types";

interface Props {
  onClose: () => void;
  onCreated?: (course: Course) => void;
}

export function CreateCourseModal({ onClose, onCreated }: Props) {
  const t = useT();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");

  const createMutation = useMutation({
    meta: { notify: "teacher" },
    mutationFn: () =>
      api.post<Course>("/courses", {
        name: name.trim(),
        description: description.trim() || undefined,
      }),
    onSuccess: (course) => {
      qc.invalidateQueries({ queryKey: ["courses"] });
      onCreated?.(course);
      onClose();
    },
  });

  const isValid = name.trim().length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]">
      <div className="w-full rounded-tile bg-white shadow-lift max-w-md">
        <div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
          <h2 className="text-xl font-semibold text-ink">{t("courses.createTitle")}</h2>
          <button onClick={onClose} className="-me-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink">
            <X size={20} />
          </button>
        </div>

        <div className="space-y-4 px-6 py-4">
          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("courses.name")} *
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t("courses.namePlaceholder")}
              className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 min-h-11"
            />
          </div>

          <div>
            <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
              {t("courses.description")} {t("common.optional")}
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={3}
              placeholder={t("courses.descriptionPlaceholder")}
              className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none py-3"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2 px-6 pb-6 pt-2">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!isValid || createMutation.isPending}
            onClick={() => createMutation.mutate()}
          >
            {createMutation.isPending ? t("common.loading") : t("courses.create")}
          </Button>
          {createMutation.isError && (
            <p className="self-center text-[13px] font-medium text-status-red-ink">
              {createMutation.error.message}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
