"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { useT } from "@/i18n";

/** Spaces don't count: "Dana  Cohen " matches "Dana Cohen". */
function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * Teacher-only dialog: delete a student for good (every row, their files,
 * their upcoming calendar lessons and their login). It can't be undone, so
 * the red button only unlocks once the teacher types the student's name.
 */
export function DeleteStudentDialog({
  studentName,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  studentName: string;
  pending: boolean;
  error: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [typed, setTyped] = useState("");
  const matches = normalizeName(typed) === normalizeName(studentName);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={pending ? undefined : onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (matches && !pending) onConfirm();
        }}
        className="w-full rounded-tile bg-white shadow-lift flex max-w-sm flex-col gap-4 p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 break-words text-xl font-semibold text-ink">
            {t("teacher.deleteStudent", { name: studentName })}
          </h2>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            aria-label={t("common.cancel")}
            className="-me-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <p className="text-[13px] font-semibold text-ink-2">{t("deleteStudent.willDelete")}</p>
          <ul className="list-disc space-y-1 ps-5 text-base text-ink">
            <li>{t("deleteStudent.itemLessons")}</li>
            <li>{t("deleteStudent.itemProgress")}</li>
            <li>{t("deleteStudent.itemCalendar")}</li>
            <li>{t("deleteStudent.itemAccount")}</li>
          </ul>
          <p className="text-[13px] font-medium text-status-red-ink">{t("deleteStudent.reRegister")}</p>
        </div>

        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold text-ink-2">
            {t("deleteStudent.typeName")}{" "}
            <span dir="auto" className="break-words font-bold text-ink">
              {studentName}
            </span>
          </span>
          <input
            type="text"
            dir="auto"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={pending}
            autoComplete="off"
            autoFocus
            className="min-h-11 w-full rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-red-500"
          />
        </label>

        {error && <p className="text-[13px] font-medium text-status-red-ink">{t("deleteStudent.error")}</p>}

        <div className="flex flex-wrap items-center justify-end gap-2">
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
            disabled={!matches || pending}
            className="inline-flex min-h-11 items-center justify-center rounded-full bg-red-600 px-6 text-base font-medium text-white transition-colors hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-red-600"
          >
            {pending ? t("common.deleting") : t("deleteStudent.submit")}
          </button>
        </div>
      </form>
    </div>
  );
}
