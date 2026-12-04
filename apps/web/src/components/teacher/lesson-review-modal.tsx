"use client";

/**
 * Lesson Review Modal — teacher records verdict after inspecting a student's
 * submitted solution. Three decisions: repeat / next_level / next_topic.
 * The verdict + optional note are sent to the AI so it learns the teacher's
 * grading standards over time.
 *
 * Additive: this component does not modify any existing UI. It opens via a
 * new button on the lesson card and writes only to fields added in
 * migration 013 (teacher_review_note, teacher_decision, teacher_reviewed_at).
 */

import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X, RotateCw, ArrowUp, CheckCircle2, Sparkles } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { LessonSession, TeacherDecision } from "@studiq/types";

interface LessonReviewModalProps {
  lesson: LessonSession;
  onClose: () => void;
}

const DECISIONS: Array<{
  value: TeacherDecision;
  icon: typeof RotateCw;
  labelKey: string;
  hintKey: string;
  tone: "warning" | "info" | "success";
}> = [
  {
    value: "repeat",
    icon: RotateCw,
    labelKey: "lessonReview.repeat",
    hintKey: "lessonReview.repeatHint",
    tone: "warning",
  },
  {
    value: "next_level",
    icon: ArrowUp,
    labelKey: "lessonReview.nextLevel",
    hintKey: "lessonReview.nextLevelHint",
    tone: "info",
  },
  {
    value: "next_topic",
    icon: CheckCircle2,
    labelKey: "lessonReview.nextTopic",
    hintKey: "lessonReview.nextTopicHint",
    tone: "success",
  },
];

const TONE_CLASSES: Record<"warning" | "info" | "success", string> = {
  warning: "bg-amber-50 text-status-amber-ink ring-2 ring-amber-300",
  info: "bg-brand-50 text-brand-700 ring-2 ring-brand-300",
  success: "bg-green-50 text-status-green-ink ring-2 ring-green-300",
};

export function LessonReviewModal({ lesson, onClose }: LessonReviewModalProps) {
  const t = useT();
  const qc = useQueryClient();

  // Pre-fill from existing review (so opening the modal again shows last verdict)
  const [decision, setDecision] = useState<TeacherDecision | null>(
    lesson.teacher_decision ?? null
  );
  const [note, setNote] = useState<string>(lesson.teacher_review_note ?? "");

  // Phase AI-0.5 — after a successful `repeat` review the modal stays open and
  // swaps the review action row for the "generate retry lesson" CTA. Other
  // decisions (next_level / next_topic) keep the original auto-close behaviour.
  const [showRetryCta, setShowRetryCta] = useState(false);

  // Shared invalidations for any write the review/retry can affect: lesson cards
  // (verdict + flipped task statuses), student AI profile, difficulties
  // (auto-resolved on next_level / next_topic), the learning map (topic progress
  // rolls up from tasks), and homework / todos.
  const invalidateReviewQueries = () => {
    qc.invalidateQueries({ queryKey: ["lessons"] });
    qc.invalidateQueries({ queryKey: ["students", lesson.student_id, "profile"] });
    qc.invalidateQueries({ queryKey: ["difficulties"] });
    // Student cards show an unreviewed-difficulties count, and auto-resolved
    // difficulties change it.
    qc.invalidateQueries({ queryKey: ["students"], exact: true });
    qc.invalidateQueries({ queryKey: ["learning-map"] });
    qc.invalidateQueries({ queryKey: ["homework"] });
    qc.invalidateQueries({ queryKey: ["todos"] });
  };

  const submit = useMutation({
    meta: { notify: { studentId: lesson.student_id } },
    mutationFn: () =>
      api.patch(`/lessons/${lesson.id}/review`, {
        teacher_decision: decision,
        teacher_review_note: note.trim() || undefined,
      }),
    onSuccess: () => {
      invalidateReviewQueries();
      // `repeat` keeps the modal open and reveals the retry CTA; the other
      // two decisions close immediately, exactly as before.
      if (decision === "repeat") {
        setShowRetryCta(true);
      } else {
        onClose();
      }
    },
  });

  // Phase AI-0.5 — generate a retry lesson for the same student / course / topic.
  // The backend reads the anchor from `retry_of_lesson_id`, enforces the
  // teacher_decision=repeat precondition and the duplicate-active guard.
  const retry = useMutation({
    meta: { notify: { studentId: lesson.student_id } },
    mutationFn: () =>
      api.post("/lessons/generate", {
        student_id: lesson.student_id,
        retry_of_lesson_id: lesson.id,
      }),
    onSuccess: () => {
      // The retry archives the old lesson and creates a new active one, so the
      // same query set must refresh (lessons list, schedule, learning map).
      invalidateReviewQueries();
    },
  });

  // After a successful retry, show the success state briefly, then close.
  useEffect(() => {
    if (!retry.isSuccess) return;
    const timer = setTimeout(onClose, 1500);
    return () => clearTimeout(timer);
  }, [retry.isSuccess, onClose]);

  const canSubmit = !!decision && !submit.isPending;
  const retryPending = retry.isPending;

  // While a retry is generating, block every dismiss path (backdrop, X, footer)
  // so the teacher doesn't lose the success feedback — and, just as important,
  // so the component stays mounted until the mutation settles (an unmounted
  // observer would skip the onSuccess invalidations in react-query v5).
  const requestClose = () => {
    if (!retryPending) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 backdrop-blur-[2px]"
      onClick={requestClose}
    >
      <div
        className="w-full rounded-tile bg-white shadow-lift max-h-[90vh] max-w-lg overflow-y-auto p-6 max-sm:p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between mb-4">
          <div>
            <h2 className="text-xl font-semibold text-ink">{t("lessonReview.title")}</h2>
            <p className="mt-0.5 text-[13px] text-ink-3">{lesson.title}</p>
          </div>
          <button
            onClick={requestClose}
            disabled={retryPending}
            className="-me-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink disabled:cursor-not-allowed disabled:opacity-40"
            aria-label={t("common.close")}
          >
            <X size={18} />
          </button>
        </div>

        {/* Student reflection (read-only context) */}
        {lesson.student_reflection && (
          <div className="mb-4 rounded-tile-sm bg-fill p-4">
            <p className="mb-1 text-[13px] font-semibold text-ink-3">
              {t("lessonReview.studentSaid")}
            </p>
            <p className="whitespace-pre-wrap text-base text-ink">
              {lesson.student_reflection}
            </p>
          </div>
        )}

        {/* Decision picker */}
        <div className="mb-4">
          <label className="mb-2 block text-[13px] font-semibold text-ink-2">
            {t("lessonReview.decisionLabel")}
          </label>
          <div className="space-y-2">
            {DECISIONS.map(({ value, icon: Icon, labelKey, hintKey, tone }) => {
              const selected = decision === value;
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => setDecision(value)}
                  disabled={showRetryCta}
                  className={`min-h-11 w-full rounded-tile-sm p-4 text-start transition-[box-shadow,background-color] duration-150 ease-soft disabled:cursor-not-allowed disabled:opacity-60 ${
                    selected
                      ? TONE_CLASSES[tone]
                      : "bg-white text-ink ring-1 ring-hair-strong hover:bg-fill"
                  }`}
                >
                  <div className="mb-1 flex items-center gap-2">
                    <Icon size={16} />
                    <span className="text-base font-semibold">{t(labelKey)}</span>
                  </div>
                  <p className="ms-6 text-[13px] opacity-90">{t(hintKey)}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* Optional note */}
        <div className="mb-4">
          <label className="mb-2 block text-[13px] font-semibold text-ink-2">
            {t("lessonReview.noteLabel")}
          </label>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t("lessonReview.notePlaceholder")}
            rows={3}
            maxLength={2000}
            disabled={showRetryCta}
            className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none py-3 disabled:opacity-60"
          />
          <p className="mt-1.5 text-[13px] text-ink-3">{t("lessonReview.noteHint")}</p>
        </div>

        {submit.isError && !showRetryCta && (
          <p className="mb-3 text-[15px] font-medium text-status-red-ink">
            {submit.error instanceof Error
              ? submit.error.message
              : t("lessonReview.saveFailed")}
          </p>
        )}

        {/* Phase AI-0.5 — retry CTA, shown only after a successful `repeat`. */}
        {showRetryCta ? (
          <div>
            {retry.isSuccess ? (
              <div className="flex items-center gap-2 rounded-tile-sm bg-green-50 p-4 text-[15px] font-medium text-status-green-ink">
                <CheckCircle2 size={16} />
                <span>{t("lessonReview.retrySuccess")}</span>
              </div>
            ) : (
              <>
                <div className="mb-3 flex items-center gap-2 rounded-tile-sm bg-amber-50 p-4 text-[15px] text-status-amber-ink">
                  <CheckCircle2 size={16} />
                  <span>{t("lessonReview.repeatSaved")}</span>
                </div>
                <p className="mb-3 text-[13px] text-ink-3">
                  {t("lessonReview.retryHint")}
                </p>
                {retry.isError && (
                  <p className="mb-3 text-[15px] font-medium text-status-red-ink">
                    {retry.error instanceof Error
                      ? retry.error.message
                      : t("lessonReview.retryFailed")}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Button
                    variant="secondary"
                    onClick={onClose}
                    disabled={retryPending}
                  >
                    {t("common.close")}
                  </Button>
                  <Button onClick={() => retry.mutate()} disabled={retryPending}>
                    <Sparkles size={16} className="me-1.5" />
                    {retryPending
                      ? t("lessonReview.generatingRetry")
                      : t("lessonReview.generateRetry")}
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose} disabled={submit.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              onClick={() => submit.mutate()}
              disabled={!canSubmit}
            >
              {submit.isPending ? t("lessonReview.saving") : t("lessonReview.save")}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
