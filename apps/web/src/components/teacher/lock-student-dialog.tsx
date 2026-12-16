"use client";

import { useState } from "react";
import { Lock, X } from "lucide-react";
import { useT } from "@/i18n";

/**
 * Teacher-only dialog: lock a student's access with a message they will see
 * (prefilled with "the course has ended…", editable). Same mechanism as the
 * 60-day re-approval: the student waits on the pending page until the teacher
 * approves them again. Nothing is deleted.
 */
export function LockStudentDialog({
  studentName,
  pending,
  error,
  onConfirm,
  onClose,
}: {
  studentName: string;
  pending: boolean;
  error: boolean;
  onConfirm: (reason: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [reason, setReason] = useState(t("lock.defaultReason"));
  const ready = reason.trim().length > 0 && reason.trim().length <= 300;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={pending ? undefined : onClose}
    >
      <form
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (ready && !pending) onConfirm(reason.trim());
        }}
        className="w-full rounded-tile bg-white shadow-lift flex max-w-sm flex-col gap-4 p-6"
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="min-w-0 break-words text-xl font-semibold text-ink">
            {t("lock.dialogTitle", { name: studentName })}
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

        <p className="text-[15px] text-ink-2">{t("lock.explain")}</p>

        <label className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold text-ink-2">{t("lock.reasonLabel")}</span>
          <textarea
            name="lock_reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={4}
            maxLength={300}
            disabled={pending}
            className="w-full resize-none rounded-field border-0 bg-fill px-4 py-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </label>

        {error && <p className="text-[15px] font-medium text-status-red-ink">{t("lock.failed")}</p>}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={!ready || pending}
            className="inline-flex min-h-11 flex-1 items-center justify-center gap-2 rounded-full bg-brand-600 px-5 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
          >
            <Lock size={16} />
            {pending ? t("lock.locking") : t("lock.confirm")}
          </button>
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="inline-flex min-h-11 flex-1 items-center justify-center rounded-full border border-hair-strong bg-fill px-5 text-base font-medium text-ink transition-colors hover:bg-gray-200"
          >
            {t("common.cancel")}
          </button>
        </div>
      </form>
    </div>
  );
}
