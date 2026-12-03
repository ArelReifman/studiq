"use client";

import { useMemo, useState } from "react";
import {
  Sparkles,
  Lock,
  LockOpen,
  BookOpen,
  CheckCircle2,
  Clock,
  AlertTriangle,
  TrendingUp,
  ThumbsUp,
  CalendarClock,
  Pencil,
  Trash2,
  Plus,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
} from "lucide-react";
import type {
  LearningMap,
  LearningMapTopic,
  TopicStatus,
} from "@studiq/types";
import { useT } from "@/i18n";
import { ResourcesSection } from "@/components/learning-resources/resources-section";

/**
 * Learning Map — light theme matching Studiq system chrome.
 * Horizontal scrollable topic cards with SVG progress rings, click to
 * expand sub-topic panel. One component, two roles (teacher | student).
 *
 * NOTE: All visible text goes through t(). Direction is inherited from
 * <html dir> set in the root layout based on the user's locale, so no
 * hardcoded `dir` attribute here.
 */
export function LearningMapView({
  role,
  map,
  onCreateLesson,
  onOpenLesson,
  onToggleLock,
  topicActions,
}: {
  role: "teacher" | "student";
  map: LearningMap;
  onCreateLesson?: (topicId: string) => void;
  /**
   * Open an existing lesson by id. The parent page builds the role-correct
   * URL (teacher vs student) and navigates.
   */
  onOpenLesson?: (lessonId: string) => void;
  /**
   * Teacher-only: toggle the manual lock flag on a topic. The server is
   * source of truth; the parent page handles the mutation + invalidation.
   */
  onToggleLock?: (topicId: string, nextLocked: boolean) => void;
  /**
   * Teacher-only: per-student topic actions (add a personal topic, rename a
   * topic for this student, delete a personal topic). Ignored for students,
   * so the student's map never shows them.
   */
  topicActions?: TopicActions;
}) {
  const t = useT();
  const topics = map.topics;
  const actions = role === "teacher" ? topicActions : undefined;

  const initialId = useMemo(() => {
    const struggling = topics.find((tp) => tp.stats.status === "struggling");
    if (struggling) return struggling.id;
    const inProg = topics.find((tp) => tp.stats.status === "in_progress");
    return inProg?.id ?? topics[0]?.id ?? null;
  }, [topics]);

  const [activeId, setActiveId] = useState<string | null>(initialId);
  const active = topics.find((tp) => tp.id === activeId) ?? null;

  // Recommendation order — exam-aware. Topics with imminent deadlines and
  // weak mastery jump the queue; only when the schedule is calm do we fall
  // back to the original "weakest topic" heuristic.
  const recommendation = useMemo(() => {
    const open = topics.filter((tp) => !tp.locked);
    const withUrgency = open.map((tp) => ({
      tp,
      days: deadlineDaysUntil(tp.effective_deadline),
    }));

    // 1. Critical: <= 7 days left and below 70% mastery — this is the topic
    //    that will fail the exam.
    const critical = withUrgency
      .filter(
        ({ tp, days }) => days !== null && days >= 0 && days <= 7 && tp.stats.pct < 70
      )
      .sort((a, b) => a.tp.stats.pct - b.tp.stats.pct);
    if (critical[0]) return critical[0].tp;

    // 2. Soon: <= 21 days and not mastered.
    const soon = withUrgency
      .filter(
        ({ tp, days }) =>
          days !== null && days >= 0 && days <= 21 && tp.stats.status !== "mastered"
      )
      .sort((a, b) => {
        // Closer deadline wins; tie-broken by lower mastery.
        if (a.days !== b.days) return (a.days ?? 0) - (b.days ?? 0);
        return a.tp.stats.pct - b.tp.stats.pct;
      });
    if (soon[0]) return soon[0].tp;

    // 3. Fallback: original heuristic — struggling > in_progress > anything.
    const struggling = open.find((tp) => tp.stats.status === "struggling");
    if (struggling) return struggling;
    const inProgress = open
      .filter((tp) => tp.stats.status === "in_progress")
      .sort((a, b) => a.stats.pct - b.stats.pct)[0];
    if (inProgress) return inProgress;
    return open.find((tp) => tp.stats.status === "not_started") ?? open[0] ?? null;
  }, [topics]);

  const counts = map.overall;

  return (
    <div className="flex flex-1 min-h-0 flex-col gap-4">
      {/* TOPBAR — role/title line, then the counts as their own tiles so the
          student gets the full picture at a glance. */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
          <span className="font-semibold text-ink-2">
            {role === "teacher" ? t("map.roleTeacher") : t("map.roleStudent")}
          </span>
          <span aria-hidden="true">·</span>
          <span>{t("map.title")}</span>
          <span aria-hidden="true">·</span>
          <span className="max-w-[16rem] truncate">{map.course_name}</span>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5 [&>*:last-child:nth-child(odd)]:col-span-2 sm:[&>*:last-child:nth-child(odd)]:col-span-1">
          <Stat
            icon={BookOpen}
            label={t("map.statTotal")}
            value={counts.total_topics}
            iconBg="bg-brand-600"
            iconColor="text-brand-600"
          />
          <Stat
            icon={CheckCircle2}
            label={t("map.statMastered")}
            value={counts.mastered}
            iconBg="bg-green-500"
            iconColor="text-green-600"
          />
          <Stat
            icon={Clock}
            label={t("map.statInProgress")}
            value={counts.in_progress}
            iconBg="bg-amber-500"
            iconColor="text-amber-600"
          />
          <Stat
            icon={AlertTriangle}
            label={t("map.statStruggling")}
            value={counts.struggling}
            iconBg="bg-red-500"
            iconColor="text-red-600"
            valueColor={
              counts.struggling > 0 ? "text-status-red-ink" : "text-ink"
            }
          />
          <Stat
            icon={TrendingUp}
            label={t("map.statOverall")}
            value={`${counts.overall_pct}%`}
            iconBg="bg-ink-3"
            iconColor="text-gray-600"
          />
        </div>
      </div>

      <div className="flex flex-1 min-h-0 flex-col gap-4 lg:flex-row">
        {/* SIDE PANEL */}
        <aside className="order-2 flex w-full flex-col gap-4 lg:order-none lg:w-64 lg:flex-shrink-0">
          {/* AI recommendation panel — hidden when the teacher is already
              focused on the recommended topic, since the active card has its
              own big "create lesson" CTA in that case. Showing both creates
              two identical buttons in the same eyeline. When the teacher
              navigates to a different topic, the panel reappears as a
              "you should look at this instead" nudge — which is when the
              recommendation is actually useful. */}
          {role === "teacher" && recommendation && activeId !== recommendation.id && (
            <button
              onClick={() => setActiveId(recommendation.id)}
              className="group flex flex-col gap-2 rounded-tile bg-brand-50 p-5 text-start transition-[transform,box-shadow] duration-[120ms] ease-soft hover:-translate-y-0.5 hover:shadow-lift active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
              title={t("map.aiRecommendation")}
            >
              <div className="flex items-center gap-2">
                <Sparkles size={14} className="text-brand-700" />
                <span className="text-[13px] font-semibold text-brand-700">
                  {t("map.aiRecommendation")}
                </span>
              </div>
              <div className="line-clamp-2 text-[17px] font-semibold leading-tight text-ink">
                {recommendation.name}
              </div>
              <div className="text-[13px] text-ink-2">
                {t(`map.recReason.${recReasonKey(recommendation.stats.status)}`)}
                {recommendation.stats.tasks_failed > 0 &&
                  ` · ${t("map.failuresCount", {
                    count: recommendation.stats.tasks_failed,
                  })}`}
              </div>
            </button>
          )}

          {role === "student" && (
            <div className="flex flex-col gap-3 rounded-tile bg-white p-5 shadow-hair">
              <div className="flex items-center gap-2">
                <ThumbsUp size={15} className="text-ink-2" />
                <span className="text-[13px] font-semibold text-ink-2">
                  {t("map.overallProgress")}
                </span>
              </div>

              <div className="text-4xl font-semibold leading-none tracking-tight text-ink tabular-nums">
                {counts.overall_pct}%
              </div>

              <div className="relative h-1.5 overflow-hidden rounded-full bg-fill">
                <div
                  className="absolute end-0 top-0 bottom-0 rounded-full bg-green-500 transition-[width] duration-500 ease-soft"
                  style={{ width: `${counts.overall_pct}%` }}
                />
              </div>

              <div className="text-[13px] text-ink-3">
                {t("map.keepGoing")}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex flex-col items-start rounded-tile-sm bg-fill px-3 py-2">
                  <span className="text-[13px] text-ink-2">
                    {t("map.statMastered")}
                  </span>
                  <span className="text-lg font-semibold text-ink tabular-nums">
                    {counts.mastered}
                  </span>
                </div>
                <div className="flex flex-col items-start rounded-tile-sm bg-fill px-3 py-2">
                  <span className="text-[13px] text-ink-2">
                    {t("map.statInProgress")}
                  </span>
                  <span className="text-lg font-semibold text-status-amber-ink tabular-nums">
                    {counts.in_progress}
                  </span>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-tile bg-white p-3 shadow-hair">
          <div className="px-2 pb-2 pt-1 text-[13px] font-semibold text-ink-2">
            {t("map.allTopics")}
          </div>
          <div className="flex flex-col gap-0.5">
            {topics.map((tp) => (
              <button
                key={tp.id}
                onClick={() => !tp.locked && setActiveId(tp.id)}
                disabled={tp.locked}
                className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 text-start transition-colors duration-150 ease-soft ${
                  tp.locked
                    ? "cursor-default opacity-50"
                    : activeId === tp.id
                    ? "bg-fill"
                    : "hover:bg-fill/60"
                }`}
              >
                <span
                  className={`h-2 w-2 flex-shrink-0 rounded-full ${dotBg(
                    tp.stats.status
                  )}`}
                />
                <span
                  className={`flex-1 truncate text-[15px] ${
                    activeId === tp.id
                      ? "font-semibold text-ink"
                      : "text-ink-2"
                  }`}
                >
                  {tp.name}
                </span>
                {tp.locked ? (
                  <Lock size={14} className="flex-shrink-0 text-ink-3" />
                ) : (
                  <span
                    className={`text-[13px] font-semibold tabular-nums ${statusText(
                      tp.stats.status
                    )}`}
                  >
                    {tp.stats.pct}%
                  </span>
                )}
              </button>
            ))}
          </div>
          </div>
        </aside>

        {/* MAIN */}
        <main className="order-1 flex min-w-0 flex-1 flex-col gap-4 lg:order-none">
          {/* Card row */}
          <div className="-mx-1 overflow-x-auto px-1 pb-1 pt-1 [scrollbar-width:thin]">
            <div
              className="flex items-stretch gap-3"
              style={{ width: "max-content" }}
            >
              {topics.map((tp, i) => (
                <TopicCard
                  key={tp.id}
                  topic={tp}
                  place={{ index: i, count: topics.length }}
                  active={activeId === tp.id}
                  role={role}
                  onClick={() => !tp.locked && setActiveId(tp.id)}
                  onCreateLesson={onCreateLesson}
                  onOpenLesson={onOpenLesson}
                  onToggleLock={onToggleLock}
                  actions={actions}
                />
              ))}
              {actions && (
                <button
                  onClick={actions.onAdd}
                  className="flex min-h-[196px] w-[224px] flex-shrink-0 flex-col items-center justify-center gap-2 rounded-tile border-[1.5px] border-dashed border-hair-strong px-4 text-ink-2 transition-colors duration-150 ease-soft hover:border-brand-400 hover:bg-brand-50/50 hover:text-brand-700"
                >
                  <Plus size={20} />
                  <span className="text-[15px] font-semibold">
                    {t("personalTopics.add")}
                  </span>
                  <span className="text-center text-[13px] leading-snug text-ink-3">
                    {t("personalTopics.addHint")}
                  </span>
                </button>
              )}
              {topics.length === 0 && !actions && (
                <div className="p-6 text-base text-ink-3">
                  {t("map.noTopics")}
                </div>
              )}
            </div>
          </div>

          {/* Detail panel */}
          {active && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-tile bg-white shadow-hair">
              <div className="flex items-center gap-3 px-5 pb-3 pt-5">
                <h2 className="flex-1 truncate text-[22px] font-semibold text-ink">
                  {active.name}
                </h2>
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full bg-fill px-2.5 py-1 text-[13px] font-semibold ${statusText(
                    active.stats.status
                  )}`}
                >
                  <span className={`h-2 w-2 rounded-full ${dotBg(active.stats.status)}`} />
                  {statusLabel(t, active.stats.status, role)}
                </span>
                {/* The lesson action lives on the active topic card (single
                    primary CTA). The duplicate "create lesson on this topic"
                    button that used to sit here was removed to avoid three
                    competing lesson buttons per topic. */}
              </div>

              {/* Stat grid */}
              <div className="grid grid-cols-2 gap-2 px-5 pb-3 sm:grid-cols-4">
                <KpiCell
                  label={t("map.kpiProgress")}
                  value={`${active.stats.pct}%`}
                  tone={active.stats.status}
                />
                <KpiCell
                  label={t("map.kpiLessons")}
                  value={active.stats.lessons_total}
                />
                <KpiCell
                  label={t("map.kpiTasks")}
                  value={t("map.tasksFraction", {
                    done: active.stats.tasks_completed,
                    total: active.stats.tasks_total,
                  })}
                />
                <KpiCell
                  label={t("map.kpiStruggling")}
                  value={active.stats.tasks_failed}
                  tone={
                    active.stats.tasks_failed > 0
                      ? "struggling"
                      : "not_started"
                  }
                />
              </div>

              {active.children.length > 0 ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-5">
                  {active.children.map((c, i) => (
                    <SubtopicRow
                      key={c.id}
                      topic={c}
                      place={{ index: i, count: active.children.length }}
                      role={role}
                      actions={actions}
                      onCreateLesson={onCreateLesson}
                      onOpenLesson={onOpenLesson}
                    />
                  ))}
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 items-center justify-center px-5 py-6 text-center text-base text-ink-3">
                  {active.stats.lessons_total === 0
                    ? role === "teacher"
                      ? t("map.noLessonsTeacher")
                      : t("map.notStartedStudent")
                    : t("map.noSubtopics")}
                </div>
              )}

              {/* Learning resources for this topic. The list combines shared
                  course resources (student_id IS NULL) with this student's
                  private resources; per-student isolation is enforced server
                  side. Uploads from here default to attaching the resource
                  to the active student so it stays private. */}
              <div className="flex-shrink-0 px-5 pb-5">
                <ResourcesSection
                  role={role}
                  courseId={map.course_id}
                  topicId={active.id}
                  studentId={map.student_id}
                  topics={[
                    { id: active.id, name: active.name, depth: 0 },
                    ...active.children.map((c) => ({
                      id: c.id,
                      name: c.name,
                      depth: 1,
                    })),
                  ]}
                />
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}

// ─── Sub-components ────────────────────────────────────────────────────────

export interface TopicActions {
  /** Open the "new personal topic" dialog. */
  onAdd: () => void;
  /** Rename for this student only (personal topic or course topic). */
  onEdit: (topic: LearningMapTopic) => void;
  /** Delete a personal topic. Never offered for course topics. */
  onDelete: (topic: LearningMapTopic) => void;
  /**
   * Remove a course topic (with its subtopics) from this student's map only.
   * The syllabus and other students don't change; it can be restored.
   */
  onHide: (topic: LearningMapTopic) => void;
  /**
   * Move a topic one place earlier (-1) or later (+1) among its siblings,
   * on this student's map only. The syllabus order doesn't change.
   */
  onMove: (topic: LearningMapTopic, dir: -1 | 1) => void;
}

/** Where a topic sits among its siblings (for the move arrows). */
export interface SiblingPlace {
  index: number;
  count: number;
}

/**
 * Teacher-only marks and actions on a topic: an "אישי" badge on personal
 * topics, a "custom name" badge (original name on hover), rename, move,
 * delete for personal topics and "remove from this student's map" for
 * course topics. Rendered only when `actions` is passed, which
 * LearningMapView does for the teacher role only.
 */
function TopicMarks({
  topic: tp,
  actions,
  place,
  vertical = false,
  className = "",
}: {
  topic: LearningMapTopic;
  actions: TopicActions;
  place: SiblingPlace;
  /** Subtopic rows stack vertically → up/down arrows instead of start/end. */
  vertical?: boolean;
  className?: string;
}) {
  const t = useT();
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  return (
    <div className={`flex items-center gap-1 flex-wrap ${className}`}>
      {tp.is_personal && (
        <span className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-semibold text-ink-2">
          {t("personalTopics.badge")}
        </span>
      )}
      {tp.original_name && (
        <span
          title={t("personalTopics.originalName", { name: tp.original_name })}
          className="rounded-full bg-fill px-2 py-0.5 text-[13px] font-semibold text-ink-2"
        >
          {t("personalTopics.customNameBadge")}
        </span>
      )}
      <button
        onClick={stop(() => actions.onEdit(tp))}
        title={t("personalTopics.rename")}
        aria-label={t("personalTopics.rename")}
        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink"
      >
        <Pencil size={14} />
      </button>
      {place.count > 1 && (
        <>
          <button
            onClick={stop(() => actions.onMove(tp, -1))}
            disabled={place.index === 0}
            title={t("topicOrder.moveEarlier")}
            aria-label={t("topicOrder.moveEarlier")}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
          >
            {vertical ? (
              <ChevronUp size={15} />
            ) : (
              // Earlier = the inline-start side: right in Hebrew, left in English.
              <ChevronLeft size={15} className="rtl:rotate-180" />
            )}
          </button>
          <button
            onClick={stop(() => actions.onMove(tp, 1))}
            disabled={place.index === place.count - 1}
            title={t("topicOrder.moveLater")}
            aria-label={t("topicOrder.moveLater")}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
          >
            {vertical ? (
              <ChevronDown size={15} />
            ) : (
              <ChevronRight size={15} className="rtl:rotate-180" />
            )}
          </button>
        </>
      )}
      {tp.is_personal ? (
        <button
          onClick={stop(() => actions.onDelete(tp))}
          title={t("personalTopics.delete")}
          aria-label={t("personalTopics.delete")}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink"
        >
          <Trash2 size={14} />
        </button>
      ) : (
        <button
          onClick={stop(() => actions.onHide(tp))}
          title={t("hiddenTopics.hide")}
          aria-label={t("hiddenTopics.hide")}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-red-50 hover:text-status-red-ink"
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}

// icon / iconColor are kept in the props so call sites stay as they were;
// the new tile shows the status as a coloured dot (iconBg) instead.
function Stat({
  label,
  value,
  iconBg,
  valueColor,
}: {
  icon: React.ComponentType<{ size?: number; className?: string }>;
  label: string;
  value: string | number;
  iconBg: string;
  iconColor: string;
  valueColor?: string;
}) {
  // A count tile: label with a status dot, then the figure. The coloured
  // dot carries the status; the figure stays in ink unless it's a warning.
  return (
    <div className="flex flex-col justify-between gap-2 rounded-tile bg-white p-4 shadow-hair max-sm:gap-1.5 max-sm:p-3.5">
      <span className="flex items-center gap-2 text-[13px] font-semibold text-ink-2">
        <span className={`h-2 w-2 flex-shrink-0 rounded-full ${iconBg}`} />
        <span className="truncate">{label}</span>
      </span>
      <span
        className={`text-[26px] font-semibold leading-none tracking-tight tabular-nums sm:text-[30px] ${
          valueColor ?? "text-ink"
        }`}
      >
        {value}
      </span>
    </div>
  );
}

function KpiCell({
  label,
  value,
  tone,
}: {
  label: string;
  value: string | number;
  tone?: TopicStatus;
}) {
  const color = tone ? statusText(tone) : "text-ink";
  return (
    <div className="flex flex-col gap-0.5 rounded-tile-sm bg-fill px-3.5 py-2.5">
      <span className="text-[13px] text-ink-2">
        {label}
      </span>
      <span className={`text-xl font-semibold tabular-nums ${color}`}>
        {value}
      </span>
    </div>
  );
}

function TopicCard({
  topic: tp,
  active,
  role,
  onClick,
  onCreateLesson,
  onOpenLesson,
  onToggleLock,
  actions,
  place,
}: {
  topic: LearningMapTopic;
  place: SiblingPlace;
  active: boolean;
  role: "teacher" | "student";
  onClick: () => void;
  onCreateLesson?: (id: string) => void;
  onOpenLesson?: (lessonId: string) => void;
  onToggleLock?: (id: string, nextLocked: boolean) => void;
  actions?: TopicActions;
}) {
  const t = useT();
  const status = tp.stats.status;
  const pct = tp.stats.pct;
  // A topic "has a lesson" only when the API gave us an id to open. This
  // single flag drives the one primary action: open it vs. create one.
  const hasLesson = tp.stats.lessons_total > 0 && !!tp.latest_lesson_id;
  // Big CTA on the currently-selected, unlocked card — both roles get one,
  // with the label switched: teachers see "create lesson", students see
  // "start/continue learning". Removes the need to hunt for a small button.
  const showCta = active && !tp.locked;
  // Slightly taller card when CTA is showing so the button has room.
  const cardHeight = showCta ? "min-h-[244px]" : "min-h-[196px]";

  // ── Locked state ── render a clearly-disabled card with a prominent
  // lock badge instead of just dimming opacity. Communicates "blocked" at
  // a glance (matches the reference design).
  if (tp.locked) {
    // Teachers see an unlock button at the foot of the card (replacing
    // the stats line); students see only the stats line and no button.
    // Card height stays at 172px in both cases — the contents are
    // tightened so nothing overflows.
    const showUnlockButton = role === "teacher" && !!onToggleLock;
    return (
      <div className="relative flex min-h-[196px] w-[224px] flex-shrink-0 cursor-not-allowed select-none flex-col overflow-hidden rounded-tile bg-transparent p-4 shadow-[inset_0_0_0_1px_rgba(29,29,31,0.12)]">
        <div className="mb-1.5 flex items-center justify-between">
          <span className="text-[13px] font-medium text-ink-3">
            {statusLabel(t, status, role)}
          </span>
          <span className="text-[13px] text-ink-3">
            {t("map.lessonsCount", { count: tp.stats.lessons_total })}
          </span>
        </div>

        <div className="flex flex-col items-center justify-center flex-1 text-center gap-1.5 min-h-0">
          <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-white shadow-hair">
            <Lock size={16} className="text-ink-3" />
          </div>
          <div className="line-clamp-2 px-0.5 text-[17px] font-semibold leading-tight text-ink-2">
            {tp.name}
          </div>
          {actions && (
            <TopicMarks
              topic={tp}
              actions={actions}
              place={place}
              className="justify-center"
            />
          )}
          {!showUnlockButton && (
            <div className="line-clamp-2 px-0.5 text-[13px] leading-snug text-ink-3">
              {t("map.lockedHint")}
            </div>
          )}
        </div>

        {showUnlockButton ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onToggleLock?.(tp.id, false);
            }}
            className="mt-2 flex min-h-11 w-full flex-shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-hair-strong bg-fill text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
          >
            <LockOpen size={15} />
            {t("map.unlockTopic")}
          </button>
        ) : (
          <div className="flex flex-shrink-0 items-center justify-between pt-2">
            <span className="text-[13px] text-ink-3 tabular-nums">
              {t("map.tasksFraction", {
                done: tp.stats.tasks_completed,
                total: tp.stats.tasks_total,
              })}
            </span>
            <span className="text-[13px] font-medium text-ink-3">
              {t("map.notStartedShort")}
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      onClick={onClick}
      className={`relative flex w-[224px] ${cardHeight} flex-shrink-0 cursor-pointer flex-col rounded-tile bg-white p-4 transition-[transform,box-shadow] duration-[120ms] ease-soft active:translate-y-px active:scale-[.985] motion-reduce:transform-none ${
        active
          ? "shadow-[0_0_0_2px_#4f5bd5,0_12px_28px_rgba(79,91,213,0.14)]"
          : "shadow-hair hover:-translate-y-0.5 hover:shadow-lift"
      }`}
    >
      {/* Status lives in the dot and the ring; the side stripe is gone. */}

      <div className="mb-2 flex flex-wrap items-center justify-between gap-1">
        <span
          className={`inline-flex items-center gap-1.5 whitespace-nowrap text-[13px] font-semibold ${statusText(
            status
          )}`}
        >
          <span className={`h-2 w-2 rounded-full ${dotBg(status)}`} />
          {statusLabel(t, status, role)}
        </span>
        <DeadlineBadge deadline={tp.effective_deadline} pct={tp.stats.pct} />
        <div className="flex items-center gap-1.5">
          <span className="whitespace-nowrap text-[13px] text-ink-3">
            {t("map.lessonsCount", { count: tp.stats.lessons_total })}
          </span>
          {role === "teacher" && onToggleLock && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onToggleLock(tp.id, true);
              }}
              title={t("map.lockTopic")}
              aria-label={t("map.lockTopic")}
              className="-m-1 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-ink-3 transition-colors hover:bg-fill hover:text-ink"
            >
              <LockOpen size={14} />
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 flex-1 min-h-0">
        <div className="flex-1 min-w-0">
          <div
            className={`text-[17px] font-semibold leading-tight ${
              actions ? "line-clamp-2" : "line-clamp-3"
            } ${
              status === "not_started"
                ? "text-ink-2"
                : status === "struggling"
                ? "text-status-red-ink"
                : "text-ink"
            }`}
          >
            {tp.name}
          </div>
          {actions && (
            <TopicMarks topic={tp} actions={actions} place={place} className="mt-1" />
          )}
          <div className="mt-1 text-[13px] text-ink-3">
            {tp.children.length > 0
              ? t("map.subtopicsCount", { count: tp.children.length })
              : t("map.standalone")}
          </div>
        </div>
        <ProgressRing pct={pct} status={status} />
      </div>

      <div className="mt-2 flex items-center justify-between pt-2">
        {tp.stats.tasks_failed > 0 ? (
          <span className="text-[13px] font-medium text-status-red-ink">
            {t("map.failuresCount", { count: tp.stats.tasks_failed })}
          </span>
        ) : (
          <span className="text-[13px] text-ink-3 tabular-nums">
            {t("map.tasksFraction", {
              done: tp.stats.tasks_completed,
              total: tp.stats.tasks_total,
            })}
          </span>
        )}
        {/* Teachers no longer get a footer "Lesson" button — the single
            primary action (create/open) is the CTA on the active card.
            Students keep a lightweight status hint here. */}
        {role === "student" && (
          <span
            className={`text-[13px] font-semibold ${statusText(status)}`}
          >
            {pct === 100
              ? "✓"
              : status === "not_started"
              ? t("map.notStartedShort")
              : t("map.continue")}
          </span>
        )}
      </div>

      {/* Single primary action on the active card. One topic → one button:
          • has a lesson  → "Open lesson" (navigate to latest_lesson_id)
          • no lesson yet → teacher creates one; student starts/continues. */}
      {showCta &&
        (hasLesson ? (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onOpenLesson?.(tp.latest_lesson_id!);
            }}
            className="mt-3 min-h-11 w-full rounded-full bg-brand-600 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
          >
            {t("map.openLesson")}
          </button>
        ) : (
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCreateLesson?.(tp.id);
            }}
            className="mt-3 min-h-11 w-full rounded-full bg-brand-600 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
          >
            {role === "teacher"
              ? t("map.createLesson")
              : status === "not_started"
              ? t("map.startLearning")
              : t("map.continueLearning")}
          </button>
        ))}
    </div>
  );
}

function ProgressRing({
  pct,
  status,
}: {
  pct: number;
  status: TopicStatus;
}) {
  const r = 23;
  const cx = 27;
  const cy = 27;
  const circ = 2 * Math.PI * r;
  const dash = (pct / 100) * circ;
  const stroke = ringStroke(status);
  return (
    <div className="relative flex-shrink-0">
      <svg width={54} height={54} className="block">
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="#ececef"
          strokeWidth={4}
        />
        {pct > 0 && (
          <circle
            cx={cx}
            cy={cy}
            r={r}
            fill="none"
            stroke={stroke}
            strokeWidth={4}
            strokeLinecap="round"
            strokeDasharray={`${dash} ${circ}`}
            transform={`rotate(-90 ${cx} ${cy})`}
          />
        )}
      </svg>
      <span
        className={`absolute inset-0 flex items-center justify-center text-[13px] font-semibold tabular-nums ${statusText(
          status
        )}`}
      >
        {pct}%
      </span>
    </div>
  );
}

function SubtopicRow({
  topic: tp,
  role,
  actions,
  place,
  onCreateLesson,
  onOpenLesson,
}: {
  topic: LearningMapTopic;
  role: "teacher" | "student";
  actions?: TopicActions;
  place: SiblingPlace;
  onCreateLesson?: (topicId: string) => void;
  onOpenLesson?: (lessonId: string) => void;
}) {
  const t = useT();
  const status = tp.stats.status;
  // Same rule as the topic card: open the subtopic's newest lesson, or (for
  // the teacher) create the first one right on this subtopic.
  const hasLesson = tp.stats.lessons_total > 0 && !!tp.latest_lesson_id;
  return (
    <div className="flex min-h-[52px] flex-wrap items-center gap-x-3 gap-y-1 border-b border-hair py-2 last:border-b-0">
      <span
        className={`h-2 w-2 flex-shrink-0 rounded-full ${dotBg(status)}`}
      />
      <span
        className={`min-w-[8rem] flex-1 truncate text-base font-medium ${
          status === "struggling"
            ? "text-status-red-ink"
            : status === "not_started"
            ? "text-ink-2"
            : "text-ink"
        }`}
      >
        {tp.name}
      </span>
      {actions && (
        <TopicMarks
          topic={tp}
          actions={actions}
          place={place}
          vertical
          className="flex-shrink-0"
        />
      )}
      <div className="flex items-center gap-2">
        <div className="relative hidden h-1.5 w-16 overflow-hidden rounded-full bg-fill sm:block">
          <div
            className={`absolute end-0 top-0 bottom-0 rounded-full ${barBg(
              status
            )}`}
            style={{ width: `${tp.stats.pct}%` }}
          />
        </div>
        <span className="w-10 text-start text-[13px] font-semibold tabular-nums text-ink-2">
          {tp.stats.pct}%
        </span>
      </div>
      <span
        className={`hidden w-16 text-center text-[13px] font-semibold sm:inline ${statusText(
          status
        )}`}
      >
        {statusLabel(t, status, role)}
      </span>
      {hasLesson && onOpenLesson ? (
        <button
          onClick={() => onOpenLesson(tp.latest_lesson_id!)}
          className="min-h-11 flex-shrink-0 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
        >
          {t("map.openLesson")}
        </button>
      ) : role === "teacher" && onCreateLesson ? (
        <button
          onClick={() => onCreateLesson(tp.id)}
          className="min-h-11 flex-shrink-0 rounded-full border border-hair-strong bg-fill px-4 text-[15px] font-medium text-ink transition-[transform,background-color] duration-150 ease-soft hover:bg-gray-200 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
        >
          {t("map.createLesson")}
        </button>
      ) : null}
    </div>
  );
}

// ─── Color + label helpers ────────────────────────────────────────────────

/** Map a status + role into the right translation key. */
function statusLabel(
  t: ReturnType<typeof useT>,
  s: TopicStatus,
  role: "teacher" | "student"
): string {
  const suffix = role === "teacher" ? "Teacher" : "Student";
  const base =
    s === "mastered"
      ? "statusMastered"
      : s === "in_progress"
      ? "statusInProgress"
      : s === "struggling"
      ? "statusStruggling"
      : "statusNotStarted";
  return t(`map.${base}${suffix}`);
}

function recReasonKey(s: TopicStatus): string {
  if (s === "struggling") return "struggling";
  if (s === "in_progress") return "in_progress";
  if (s === "not_started") return "not_started";
  return "default";
}

function statusText(s: TopicStatus): string {
  switch (s) {
    case "mastered":
      return "text-status-green-ink";
    case "in_progress":
      return "text-status-amber-ink";
    case "struggling":
      return "text-status-red-ink";
    default:
      return "text-ink-3";
  }
}

function dotBg(s: TopicStatus): string {
  switch (s) {
    case "mastered":
      return "bg-green-500";
    case "in_progress":
      return "bg-amber-500";
    case "struggling":
      return "bg-red-500";
    default:
      return "bg-gray-300";
  }
}

function barBg(s: TopicStatus): string {
  switch (s) {
    case "mastered":
      return "bg-green-500";
    case "in_progress":
      return "bg-amber-500";
    case "struggling":
      return "bg-red-500";
    default:
      return "bg-gray-300";
  }
}

// ─── Deadline helpers ─────────────────────────────────────────────────────

/** Days from today (00:00 local) to deadline. Negative = past. Null = no
 *  deadline set on the topic or course. */
function deadlineDaysUntil(deadline: string | null): number | null {
  if (!deadline) return null;
  const target = new Date(deadline + "T00:00:00");
  if (isNaN(target.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return Math.ceil(
    (target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );
}

/** Small pill on a topic card surfacing imminent deadlines. Quiet by
 *  default — only renders inside the danger window or when overdue while
 *  the topic isn't mastered yet. */
function DeadlineBadge({
  deadline,
  pct,
}: {
  deadline: string | null;
  pct: number;
}) {
  const t = useT();
  const days = deadlineDaysUntil(deadline);
  if (days === null) return null;
  // Once the student is at 100% the topic is done — the deadline doesn't
  // need to scream at them anymore.
  if (pct >= 100) return null;
  // Render only when within the meaningful window. Far-future deadlines
  // would just clutter the cards.
  if (days > 21 && days >= 0) return null;

  const overdue = days < 0;
  const tone = overdue
    ? "bg-red-50 text-status-red-ink"
    : days <= 7
      ? "bg-red-50 text-status-red-ink"
      : "bg-amber-50 text-status-amber-ink";

  const label = overdue
    ? t("map.deadlineOverdue")
    : days === 0
      ? t("map.deadlineToday")
      : t("map.deadlineDays", { count: days });

  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[13px] font-semibold tabular-nums ${tone}`}
    >
      <CalendarClock size={12} />
      {label}
    </span>
  );
}

function ringStroke(s: TopicStatus): string {
  switch (s) {
    case "mastered":
      return "#16A34A";
    case "in_progress":
      return "#D97706";
    case "struggling":
      return "#DC2626";
    default:
      // Brand indigo instead of dead gray — signals "ready to start"
      // rather than "disabled".
      return "#4f5bd5";
  }
}
