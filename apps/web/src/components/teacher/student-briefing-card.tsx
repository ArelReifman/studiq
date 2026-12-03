"use client";

/**
 * Pre-session briefing card — displayed at the top of the student page so
 * the teacher can see "where we stopped, what was hard, what to focus on"
 * before starting the next session.
 *
 * Content is generated server-side by Claude after each lesson review and
 * stored on student_ai_profiles.next_session_briefing. This component
 * just displays it (no client-side AI calls).
 */
import { Sparkles } from "lucide-react";
import { useT } from "@/i18n";

interface StudentBriefingCardProps {
  briefing: string | null;
  studentName: string | null | undefined;
}

export function StudentBriefingCard({
  briefing,
  studentName,
}: StudentBriefingCardProps) {
  const t = useT();
  if (!briefing) return null;

  const subtitle = studentName
    ? t("briefing.subtitleWithName", { name: studentName })
    : t("briefing.subtitle");

  return (
    <div
      className="mb-6 rounded-tile bg-hero p-6 text-white motion-safe:animate-rise sm:p-7"
    >
      <div className="mb-3 flex items-center gap-2.5">
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[rgba(17,18,40,0.2)]">
          <Sparkles size={17} />
        </div>
        <div>
          <h2 className="text-base font-semibold">
            {t("briefing.title")}
          </h2>
          <p className="text-[13px] text-white/95">{subtitle}</p>
        </div>
      </div>

      <div className="whitespace-pre-line text-base leading-relaxed text-white">
        {briefing}
      </div>
    </div>
  );
}
