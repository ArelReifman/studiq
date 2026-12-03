"use client";

/**
 * Hero strip for the student's "My learning map" page.
 *
 * Has two faces:
 *  1. With an exam date set on the course — countdown card with days remaining,
 *     mastery percent, and a triage line ("3 topics in danger / 7 mastered").
 *     This is the "real" student face — academic students live around exam dates.
 *  2. Without an exam date — softer welcome with overall progress only. Falls
 *     back here so the map keeps working for teachers who haven't filled the
 *     course details yet.
 *
 * Teacher view of the map skips this entirely (they want data density, not
 * motivation).
 */
import { useT } from "@/i18n";
import { CalendarClock, Target, AlertTriangle, CheckCircle2 } from "lucide-react";
import type { LearningMapTopic } from "@studiq/types";

export function LearningMapHero({
  studentName,
  courseName,
  overallPct,
  examDate,
  topics,
}: {
  studentName?: string | null;
  courseName?: string | null;
  overallPct: number;
  /** ISO timestamp of the course exam, or null if not set. */
  examDate?: string | null;
  /** Top-level topics — used to count "in danger" without re-fetching. */
  topics?: LearningMapTopic[];
}) {
  const t = useT();

  // No exam date → fall back to the lightweight progress hero.
  if (!examDate) {
    return <SoftHero studentName={studentName} overallPct={overallPct} />;
  }

  const exam = new Date(examDate);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const msPerDay = 1000 * 60 * 60 * 24;
  const daysUntil = Math.ceil((exam.getTime() - today.getTime()) / msPerDay);

  // "In danger" = below 70% mastery AND the deadline is within the relevant
  // window. The window scales with how close the exam is: when there's a
  // month left, only topics with imminent deadlines count; when the exam is
  // next week, every unmastered topic is in danger.
  const dangerCutoff = daysUntil <= 14 ? Infinity : 14;
  const inDanger = (topics ?? []).filter((t) => {
    if (t.locked) return false;
    if (t.stats.pct >= 70) return false;
    const dl = effectiveDeadlineDays(t.effective_deadline);
    return dl !== null && dl <= dangerCutoff;
  }).length;
  const mastered = (topics ?? []).filter(
    (t) => t.stats.status === "mastered"
  ).length;

  const pastExam = daysUntil < 0;
  const dateFormatted = exam.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

  // Urgency of the countdown. The tile itself stays calm indigo (one hero
  // colour across the app); urgency shows as a dot in the label chip.
  const urgencyDot =
    pastExam
      ? "bg-white/50"
      : daysUntil <= 7
        ? "bg-[#ff6b5e]"
        : daysUntil <= 21
          ? "bg-amber-400"
          : null;

  return (
    <div className="relative mb-4 overflow-hidden rounded-tile bg-hero px-5 py-5 text-white motion-safe:animate-rise sm:px-7 sm:py-6">
      {/* Soft corner glow, decorative only. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -end-16 -top-16 h-60 w-60 rounded-full bg-[radial-gradient(circle,rgba(255,255,255,0.28),transparent_70%)] opacity-35"
      />
      <div className="relative flex flex-col gap-5 sm:flex-row sm:items-center sm:gap-8">
        {/* Countdown block */}
        <div className="flex flex-shrink-0 flex-col items-start">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(17,18,40,0.2)] px-2.5 py-1 text-[13px] font-medium">
            {urgencyDot ? (
              <span className={`h-2 w-2 rounded-full ${urgencyDot}`} />
            ) : (
              <CalendarClock size={13} />
            )}
            {t("map.heroExamLabel")}
          </span>
          {/* The figure never grows past the page title (h1). */}
          <div className="mt-2.5 flex items-baseline gap-2 tabular-nums">
            <span className="text-[26px] font-semibold leading-none tracking-tight sm:text-4xl">
              {pastExam ? "—" : daysUntil}
            </span>
            <span className="text-base font-medium text-white/95">
              {pastExam
                ? t("map.heroExamPassed")
                : daysUntil === 0
                  ? t("map.heroExamToday")
                  : daysUntil === 1
                    ? t("map.heroDay")
                    : t("map.heroDays")}
            </span>
          </div>
          <span className="mt-1 text-[13px] text-white/95">{dateFormatted}</span>
        </div>

        {/* Title + course + mastery bar */}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-[26px] font-bold leading-tight sm:text-4xl">
            {courseName ?? t("map.myTitle")}
            {studentName ? (
              <span className="font-medium text-white/75">
                {" · "}
                {studentName}
              </span>
            ) : null}
          </h1>

          <div className="mt-3.5 flex items-center gap-3">
            <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/25">
              <div
                className="h-full rounded-full bg-white transition-[width] duration-500 ease-soft"
                style={{ width: `${overallPct}%` }}
              />
            </div>
            <span className="whitespace-nowrap text-base font-semibold tabular-nums">
              {overallPct}%
            </span>
          </div>
          <p className="mt-1 text-[13px] text-white/95">{t("map.heroMasteryLabel")}</p>

          {/* Triage line — only render if we have signal. */}
          {(inDanger > 0 || mastered > 0) && (
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {inDanger > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(17,18,40,0.2)] px-2.5 py-1 text-[13px] font-medium">
                  <AlertTriangle size={13} />
                  {t("map.heroInDanger", { count: inDanger })}
                </span>
              )}
              {mastered > 0 && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(17,18,40,0.2)] px-2.5 py-1 text-[13px] font-medium">
                  <CheckCircle2 size={13} />
                  {t("map.heroMastered", { count: mastered })}
                </span>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Lightweight hero for courses without an exam date set. Plain, professional,
 *  no decorative illustration. */
function SoftHero({
  studentName,
  overallPct,
}: {
  studentName?: string | null;
  overallPct: number;
}) {
  const t = useT();
  return (
    <div className="relative mb-4 overflow-hidden rounded-tile bg-hero px-5 py-5 text-white motion-safe:animate-rise sm:px-7 sm:py-6">
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -end-16 -top-16 h-60 w-60 rounded-full bg-[radial-gradient(circle,rgba(255,255,255,0.28),transparent_70%)] opacity-35"
      />
      <div className="relative">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-[rgba(17,18,40,0.2)] px-2.5 py-1 text-[13px] font-medium">
          <Target size={13} />
          {t("map.heroBadge")}
        </span>
        <h1 className="mt-3 text-[26px] font-bold leading-tight sm:text-4xl">
          {t("map.myTitle")}
          {studentName ? (
            <span className="font-medium text-white/75"> · {studentName}</span>
          ) : null}
        </h1>
        <p className="mt-1.5 max-w-md text-base text-white/95">
          {t("map.mySubtitle")}
        </p>
        <div className="mt-4 flex max-w-md items-center gap-3">
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-white/25">
            <div
              className="h-full rounded-full bg-white transition-[width] duration-500 ease-soft"
              style={{ width: `${overallPct}%` }}
            />
          </div>
          <span className="text-base font-semibold tabular-nums">
            {overallPct}%
          </span>
        </div>
      </div>
    </div>
  );
}

/** Days from today to the topic's effective deadline. Negative = past.
 *  Returns null when no deadline is set. */
function effectiveDeadlineDays(deadline: string | null): number | null {
  if (!deadline) return null;
  const target = new Date(deadline + "T00:00:00");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.ceil(
    (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );
}
