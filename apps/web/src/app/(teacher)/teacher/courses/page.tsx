"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, BookOpen } from "lucide-react";
import { api } from "@/lib/api";
import { notifyChange } from "@/lib/change-signal";
import { Button } from "@/components/ui/button";
import { CreateCourseModal } from "@/components/teacher/create-course-modal";
import { useT } from "@/i18n";
import type { Course } from "@studiq/types";

export default function CoursesPage() {
  const t = useT();
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);

  const { data: courses = [], isLoading } = useQuery<Course[]>({
    queryKey: ["courses"],
    queryFn: () => api.get("/courses"),
  });

  const deleteMutation = useMutation({
    // Target is the deleted course — notified in onSuccess below.
    meta: { notify: "manual" },
    mutationFn: (id: string) => api.delete(`/courses/${id}`),
    onSuccess: (_data, id) => {
      notifyChange({ courseId: id });
      qc.invalidateQueries({ queryKey: ["courses"] });
      // Deleting a course unenrolls students from it and clears any map state.
      qc.invalidateQueries({ queryKey: ["students"] });
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      // Lessons lose their course link and the course's resources are deleted.
      qc.invalidateQueries({ queryKey: ["lessons"] });
      qc.invalidateQueries({ queryKey: ["learning-resources"] });
    },
  });

  return (
    <div>
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 motion-safe:animate-rise">
        <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{t("courses.pageTitle")}</h1>
        <Button onClick={() => setShowCreate(true)}>
          <Plus size={18} />
          {t("courses.new")}
        </Button>
      </div>

      {isLoading ? (
        <div className="text-base text-ink-3">{t("common.loading")}</div>
      ) : courses.length === 0 ? (
        <div className="flex flex-col items-center rounded-tile bg-brand-50 px-6 py-14 text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-brand-600">
            <BookOpen size={22} />
          </div>
          <p className="mb-5 text-base text-ink-2">{t("courses.empty")}</p>
          <Button onClick={() => setShowCreate(true)} variant="secondary">
            {t("courses.createFirst")}
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:gap-6 lg:grid-cols-3">
          {courses.map((c) => (
            <div
              key={c.id}
              className="group relative rounded-tile bg-white shadow-hair transition-[transform,box-shadow] duration-[120ms] ease-soft hover:-translate-y-0.5 hover:shadow-lift hover:duration-150 motion-reduce:transition-none motion-reduce:hover:translate-y-0"
            >
              <Link
                href={`/teacher/courses/${c.id}`}
                className="flex min-h-[168px] flex-col rounded-tile p-6 active:scale-[.985] active:duration-[90ms] motion-reduce:active:transform-none max-sm:p-5"
              >
                <span className="mb-auto flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                  <BookOpen size={20} />
                </span>
                <h3 className="mt-6 text-lg font-semibold text-ink">{c.name}</h3>
                {c.description && (
                  <p className="mt-1 line-clamp-2 text-[15px] text-ink-2">
                    {c.description}
                  </p>
                )}
              </Link>
              {/* Hover-only on a mouse; always visible on touch screens. */}
              <button
                onClick={() => {
                  if (confirm(t("courses.deleteConfirm", { name: c.name }))) {
                    deleteMutation.mutate(c.id);
                  }
                }}
                className="absolute end-3 top-3 flex h-11 w-11 items-center justify-center rounded-full text-ink-3 opacity-0 transition-opacity hover:bg-red-50 hover:text-status-red-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                aria-label={t("common.delete")}
              >
                <Trash2 size={17} />
              </button>
            </div>
          ))}
        </div>
      )}

      {showCreate && <CreateCourseModal onClose={() => setShowCreate(false)} />}
    </div>
  );
}
