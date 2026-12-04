"use client";

/**
 * Student Context Card — two-section panel on the student detail page that
 * captures teacher-curated knowledge:
 *
 *   1. Background  — static context (learning needs, family, personality)
 *                    written once at onboarding, edited rarely.
 *   2. Insights    — append-only log of "what helps this student" — each
 *                    insight is a one-line observation discovered while
 *                    teaching. Old insights stay so we can see how
 *                    understanding of the student evolved.
 *
 * Both fields feed directly into the AI's profile-update prompt so the
 * model personalizes recommendations beyond raw performance numbers.
 *
 * Replaces the previous free-form "feedback to digital teacher" form,
 * which was ambiguous and not tied to any persistent student context.
 */

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, Save, Check } from "lucide-react";
import { api } from "@/lib/api";
import { Tile } from "@/components/ui/tile";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { StudentInsight } from "@studiq/types";

interface StudentContextCardProps {
  studentId: string;
  initialBackground: string | null;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()}.${d.getMonth() + 1}.${String(d.getFullYear()).slice(2)}`;
}

export function StudentContextCard({
  studentId,
  initialBackground,
}: StudentContextCardProps) {
  const t = useT();
  const qc = useQueryClient();

  // ── Background (single editable field, save on demand) ──────────────────
  const [background, setBackground] = useState(initialBackground ?? "");
  const [bgSaved, setBgSaved] = useState(false);
  const isBgDirty =
    background.trim() !== (initialBackground ?? "").trim();

  const saveBackground = useMutation({
    meta: { notify: { studentId } },
    mutationFn: () =>
      api.patch(`/students/${studentId}/background`, {
        background_note: background,
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["students", studentId] });
      // Roster page renders ai_summary from the student list query — keep it fresh.
      qc.invalidateQueries({ queryKey: ["students"] });
      setBgSaved(true);
      setTimeout(() => setBgSaved(false), 2000);
    },
  });

  // ── Insights (append-only log; newest first) ────────────────────────────
  const { data: insights = [] } = useQuery<StudentInsight[]>({
    queryKey: ["students", studentId, "insights"],
    queryFn: () => api.get(`/students/${studentId}/insights`),
  });

  const [newInsight, setNewInsight] = useState("");

  const addInsight = useMutation({
    meta: { notify: { studentId } },
    mutationFn: () =>
      api.post(`/students/${studentId}/insights`, {
        content: newInsight.trim(),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["students", studentId, "insights"] });
      setNewInsight("");
    },
  });

  const removeInsight = useMutation({
    meta: { notify: { studentId } },
    mutationFn: (insightId: string) =>
      api.delete(`/students/${studentId}/insights/${insightId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["students", studentId, "insights"] });
    },
  });

  return (
    <Tile className="space-y-6">
      {/* ── Background section ────────────────────────────────────────── */}
      <div>
        <h2 className="mb-1 text-lg font-semibold text-ink">
          {t("studentContext.backgroundTitle")}
        </h2>
        <p className="mb-3 text-[13px] text-ink-3">
          {t("studentContext.backgroundHint")}
        </p>
        <textarea
          value={background}
          onChange={(e) => setBackground(e.target.value)}
          placeholder={t("studentContext.backgroundPlaceholder")}
          rows={4}
          maxLength={4000}
          className="w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500 resize-none py-3 leading-relaxed"
        />
        <div className="flex items-center justify-between mt-2">
          <span className="text-[13px] tabular-nums text-ink-3">
            {background.length}/4000
          </span>
          <div className="flex items-center gap-2">
            {bgSaved && (
              <span className="inline-flex items-center gap-1 text-[13px] font-medium text-status-green-ink">
                <Check size={14} /> {t("studentContext.saved")}
              </span>
            )}
            <Button
              size="sm"
              variant="secondary"
              disabled={!isBgDirty || saveBackground.isPending}
              onClick={() => saveBackground.mutate()}
            >
              <Save size={16} />
              {saveBackground.isPending
                ? t("studentContext.saving")
                : t("studentContext.saveBackground")}
            </Button>
          </div>
        </div>
      </div>

      {/* ── Insights section ──────────────────────────────────────────── */}
      <div className="border-t border-hair pt-5">
        <h2 className="mb-1 text-lg font-semibold text-ink">
          {t("studentContext.insightsTitle")}
        </h2>
        <p className="mb-3 text-[13px] text-ink-3">
          {t("studentContext.insightsHint")}
        </p>

        {/* Add new insight */}
        <div className="flex gap-2 mb-3">
          <input
            type="text"
            value={newInsight}
            onChange={(e) => setNewInsight(e.target.value)}
            placeholder={t("studentContext.insightPlaceholder")}
            maxLength={500}
            className="min-h-11 min-w-0 flex-1 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
            onKeyDown={(e) => {
              if (e.key === "Enter" && newInsight.trim() && !addInsight.isPending) {
                addInsight.mutate();
              }
            }}
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={!newInsight.trim() || addInsight.isPending}
            onClick={() => addInsight.mutate()}
          >
            <Plus size={16} />
            {t("studentContext.addInsight")}
          </Button>
        </div>

        {/* Insight list */}
        {insights.length === 0 ? (
          <p className="text-[15px] text-ink-3">
            {t("studentContext.insightsEmpty")}
          </p>
        ) : (
          <ul>
            {insights.map((ins) => (
              <li
                key={ins.id}
                className="group flex min-h-12 items-center gap-2 border-b border-hair py-1.5 text-base last:border-b-0"
              >
                <span className="min-w-0 flex-1 text-ink">{ins.content}</span>
                <span className="flex-shrink-0 text-[13px] tabular-nums text-ink-3">
                  {formatShortDate(ins.created_at)}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (confirm(t("studentContext.confirmDelete"))) {
                      removeInsight.mutate(ins.id);
                    }
                  }}
                  disabled={removeInsight.isPending}
                  className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 opacity-0 transition-opacity hover:bg-red-50 hover:text-status-red-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100"
                  aria-label={t("studentContext.removeInsight")}
                >
                  <Trash2 size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Tile>
  );
}
