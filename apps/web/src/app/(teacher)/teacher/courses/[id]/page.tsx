"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft, Plus, Trash2, Share2, ChevronUp, ChevronDown,
  Pencil, Check, X, CalendarDays,
} from "lucide-react";
import { api } from "@/lib/api";
import { notifyChange } from "@/lib/change-signal";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { CourseWithTopics, CourseTopic } from "@studiq/types";
import { ResourcesSection } from "@/components/learning-resources/resources-section";

// ── helper ────────────────────────────────────────────────────────────────────
function buildTree(flat: CourseTopic[]) {
  const parents = flat
    .filter((t) => !t.parent_topic_id)
    .sort((a, b) => a.order_index - b.order_index);
  return parents.map((p) => ({
    ...p,
    children: flat
      .filter((t) => t.parent_topic_id === p.id)
      .sort((a, b) => a.order_index - b.order_index),
  }));
}

type TopicTree = CourseTopic & { children: CourseTopic[] };

export default function CourseDetailPage() {
  const t = useT();
  const { id: courseId } = useParams<{ id: string }>();
  const qc = useQueryClient();

  const { data: course, isLoading } = useQuery<CourseWithTopics>({
    queryKey: ["courses", courseId],
    queryFn: () => api.get(`/courses/${courseId}`),
    enabled: !!courseId,
  });

  const tree: TopicTree[] = course ? buildTree(course.topics) : [];

  // Tabs: topic tree (the default course-editing UI) and learning resources.
  const [activeTab, setActiveTab] = useState<"topics" | "resources">("topics");

  // Flat topic list with depth for the resources upload modal's scope dropdown.
  const flatTopicsForScope = tree.flatMap((p) => [
    { id: p.id, name: p.name, depth: 0 },
    ...p.children.map((c) => ({ id: c.id, name: c.name, depth: 1 })),
  ]);

  // ── course header edit ────────────────────────────────────────────────────
  const [editingCourse, setEditingCourse] = useState(false);
  const [courseName, setCourseName] = useState("");
  const [courseDesc, setCourseDesc] = useState("");
  // Date picker emits "" for empty, otherwise YYYY-MM-DD. We send null to
  // the API to clear the column.
  const [courseExamDate, setCourseExamDate] = useState("");

  const saveCourse = useMutation({
    meta: { notify: { courseId } },
    mutationFn: () =>
      api.patch(`/courses/${courseId}`, {
        name: courseName.trim(),
        description: courseDesc.trim() || undefined,
        exam_date: courseExamDate || null,
      }),
    onSuccess: () => {
      setEditingCourse(false);
      qc.invalidateQueries({ queryKey: ["courses", courseId] });
      qc.invalidateQueries({ queryKey: ["courses"] });
      // The student-facing learning map reads exam_date — keep it in sync.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      // The per-student exam-date editor shows the course default date.
      qc.invalidateQueries({ queryKey: ["exam-date"] });
      // Student cards and lessons display the course name.
      qc.invalidateQueries({ queryKey: ["students"] });
      qc.invalidateQueries({ queryKey: ["lessons"] });
    },
  });

  // ── patch / delete topics ─────────────────────────────────────────────────
  const patchTopic = useMutation({
    meta: { notify: { courseId } },
    mutationFn: (args: { id: string; body: Record<string, unknown> }) =>
      api.patch(`/courses/${courseId}/topics/${args.id}`, args.body),
    onSuccess: () => {
      // The course tree refreshes for sure. Lessons + learning maps
      // also need to refresh because renaming a topic rewrites lesson
      // titles on the server, and reordering / locking changes how the
      // map renders.
      qc.invalidateQueries({ queryKey: ["courses", courseId] });
      qc.invalidateQueries({ queryKey: ["lessons"] });
      qc.invalidateQueries({ queryKey: ["learning-map"] });
    },
  });

  // ── swap two topics' order_index ──────────────────────────────────────────
  // moveParent / moveChild previously called patchTopic.mutate() twice in a
  // row. TanStack Query only fires onSuccess for the *last* mutate() call on a
  // given useMutation instance — if the second PATCH returned before the first,
  // the cache was invalidated with only one of the two updates applied, leaving
  // the UI stuck in the wrong order.
  //
  // Using a single mutation that wraps both PATCHes in Promise.all guarantees:
  //   • Both requests are sent in parallel.
  //   • onSuccess fires exactly once after *both* have completed.
  //   • Cache is invalidated only when the full swap is consistent.
  //
  // IMPORTANT — position-based assignment, not stored-value swap:
  // Existing topics in the DB may all have order_index=0 (the column default).
  // Swapping stored values 0↔0 is a no-op; nothing would move.
  // Instead, moveParent/moveChild pass the *visual positions* (idx, target) as
  // the new order_index values. This assigns fresh, distinct values that
  // correctly separate the two topics and self-heals legacy data over time.
  const swapTopics = useMutation({
    meta: { notify: { courseId } },
    mutationFn: (args: {
      a: { id: string; newOrderIndex: number };
      b: { id: string; newOrderIndex: number };
    }) =>
      Promise.all([
        api.patch(`/courses/${courseId}/topics/${args.a.id}`, {
          order_index: args.a.newOrderIndex,
        }),
        api.patch(`/courses/${courseId}/topics/${args.b.id}`, {
          order_index: args.b.newOrderIndex,
        }),
      ]),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["courses", courseId] });
      qc.invalidateQueries({ queryKey: ["lessons"] });
      qc.invalidateQueries({ queryKey: ["learning-map"] });
    },
  });

  const deleteTopic = useMutation({
    meta: { notify: { courseId } },
    mutationFn: (topicId: string) =>
      api.delete(`/courses/${courseId}/topics/${topicId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["courses", courseId] });
      // The topic disappears from the map; lessons lose their topic link and
      // resources attached to it are deleted with it.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
      qc.invalidateQueries({ queryKey: ["lessons"] });
      qc.invalidateQueries({ queryKey: ["learning-resources"] });
    },
  });

  // ── inline topic edit ─────────────────────────────────────────────────────
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");

  function startEdit(topic: CourseTopic) {
    setEditingId(topic.id);
    setEditName(topic.name);
  }
  function cancelEdit() { setEditingId(null); setEditName(""); }
  function saveEdit(topic: CourseTopic) {
    patchTopic.mutate(
      { id: topic.id, body: { name: editName.trim() } },
      { onSuccess: cancelEdit }
    );
  }

  // ── add parent topic ──────────────────────────────────────────────────────
  const [newParent, setNewParent] = useState("");
  const addParent = useMutation({
    meta: { notify: { courseId } },
    mutationFn: () =>
      api.post(`/courses/${courseId}/topics`, {
        name: newParent.trim(),
        order_index: tree.length,
        is_shared: false,
      }),
    onSuccess: () => {
      setNewParent("");
      qc.invalidateQueries({ queryKey: ["courses", courseId] });
      // A new topic shows up on every student's learning map for this course.
      qc.invalidateQueries({ queryKey: ["learning-map"] });
    },
    // The typed name stays in the field (only onSuccess clears it) for a retry.
    onError: () => alert(t("courses.addParentFailed")),
  });

  // ── add child topic ───────────────────────────────────────────────────────
  const [newChild, setNewChild] = useState<Record<string, string>>({});  // parentId → text

  function addChildFor(parentId: string, childCount: number) {
    const name = newChild[parentId]?.trim();
    if (!name) return;
    api
      .post(`/courses/${courseId}/topics`, {
        name,
        parent_topic_id: parentId,
        order_index: childCount,
        is_shared: false,
      })
      .then(() => {
        setNewChild((prev) => ({ ...prev, [parentId]: "" }));
        qc.invalidateQueries({ queryKey: ["courses", courseId] });
        qc.invalidateQueries({ queryKey: ["learning-map"] });
        // Direct api call, not a useMutation — signal the course explicitly.
        notifyChange({ courseId });
      })
      .catch(() => {
        // Keep the typed name in the field so the teacher can retry.
        alert(t("courses.addChildFailed"));
      });
  }

  // ── reorder parents ───────────────────────────────────────────────────────
  function moveParent(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= tree.length) return;
    // Pass visual positions (idx, target) as the new order_index values so
    // that existing topics with duplicate order_index=0 still move correctly.
    swapTopics.mutate({
      a: { id: tree[idx]!.id,     newOrderIndex: target },
      b: { id: tree[target]!.id,  newOrderIndex: idx },
    });
  }

  // ── reorder children inside a single parent ──────────────────────────────
  function moveChild(parent: TopicTree, idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= parent.children.length) return;
    swapTopics.mutate({
      a: { id: parent.children[idx]!.id,    newOrderIndex: target },
      b: { id: parent.children[target]!.id, newOrderIndex: idx },
    });
  }

  if (isLoading) return <div className="text-base text-ink-3">{t("common.loading")}</div>;
  if (!course)   return <div className="text-base text-ink-2">{t("courses.notFound")}</div>;

  return (
    <div>
      <Link
        href="/teacher/courses"
        className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-brand-700 hover:text-brand-600"
      >
        <ArrowLeft size={16} /> {t("courses.backToList")}
      </Link>

      {/* ── course header ── */}
      <div className="mb-6">
        {editingCourse ? (
          <div className="space-y-3 rounded-tile bg-white p-6 shadow-hair max-sm:p-5">
            <input
              autoFocus
              type="text"
              value={courseName}
              onChange={(e) => setCourseName(e.target.value)}
              className={`${field} min-h-14 text-2xl font-bold`}
            />
            <textarea
              value={courseDesc}
              onChange={(e) => setCourseDesc(e.target.value)}
              rows={2}
              placeholder={t("courses.descriptionPlaceholder")}
              className={`${field} resize-none py-3`}
            />
            <div>
              <label className="mb-1.5 flex items-center gap-1.5 text-[13px] font-semibold text-ink-2">
                <CalendarDays size={15} />
                {t("courses.examDateLabel")}
              </label>
              <input
                type="date"
                value={courseExamDate}
                onChange={(e) => setCourseExamDate(e.target.value)}
                className={`${field} min-h-11 sm:w-64`}
              />
              <p className="mt-1.5 text-[13px] text-ink-3">
                {t("courses.examDateHint")}
              </p>
            </div>
            <div className="flex gap-2">
              <Button size="sm" disabled={!courseName.trim() || saveCourse.isPending} onClick={() => saveCourse.mutate()}>
                <Check size={16} /> {t("common.save")}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setEditingCourse(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="group flex items-start gap-2 motion-safe:animate-rise">
            <div className="min-w-0 flex-1">
              <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{course.name}</h1>
              {course.description && (
                <p className="mt-2 text-base text-ink-2">{course.description}</p>
              )}
              <CourseExamBadge examDateIso={course.exam_date} />
            </div>
            <button
              onClick={() => {
                setCourseName(course.name);
                setCourseDesc(course.description ?? "");
                // Convert "2026-08-05T00:00:00.000Z" → "2026-08-05" for the
                // <input type="date">. Empty when not set.
                setCourseExamDate(
                  course.exam_date ? course.exam_date.slice(0, 10) : ""
                );
                setEditingCourse(true);
              }}
              className={`${iconBtn} mt-1 hover:bg-fill hover:text-brand-700 ${touchVisible}`}
            >
              <Pencil size={18} />
            </button>
          </div>
        )}
      </div>

      {/* ── tabs ── */}
      <div className="mb-4 inline-flex max-w-full flex-wrap gap-1 rounded-tile-sm bg-black/[0.045] p-1">
        <button
          type="button"
          onClick={() => setActiveTab("topics")}
          className={`min-h-11 rounded-xl px-4 text-[15px] font-medium transition-colors duration-150 ease-soft ${
            activeTab === "topics"
              ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
              : "text-ink-2 hover:text-ink"
          }`}
        >
          {t("courses.topics")}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("resources")}
          className={`min-h-11 rounded-xl px-4 text-[15px] font-medium transition-colors duration-150 ease-soft ${
            activeTab === "resources"
              ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
              : "text-ink-2 hover:text-ink"
          }`}
        >
          {t("resources.tabTitle")}
        </button>
      </div>

      {activeTab === "resources" && (
        <div className="rounded-tile bg-white p-6 shadow-hair max-sm:p-5">
          <ResourcesSection
            role="teacher"
            courseId={courseId}
            topics={flatTopicsForScope}
            variant="tab"
          />
        </div>
      )}

      {activeTab === "topics" && (
      <>
      {/* ── topic tree ── */}
      <div className="space-y-3 rounded-tile bg-white p-6 shadow-hair max-sm:p-4">

        {/* add parent topic */}
        <div className="flex items-center gap-2 pb-1">
          <input
            type="text"
            value={newParent}
            onChange={(e) => setNewParent(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && newParent.trim()) addParent.mutate(); }}
            placeholder={t("courses.addParentPlaceholder")}
            className={`${field} min-h-11 min-w-0 flex-1`}
          />
          <Button size="sm" disabled={!newParent.trim() || addParent.isPending} onClick={() => addParent.mutate()}>
            <Plus size={18} />
          </Button>
        </div>

        {tree.length === 0 && (
          <p className="py-6 text-center text-base text-ink-3">{t("courses.noTopics")}</p>
        )}

        {tree.map((parent, pi) => (
          <div key={parent.id} className="overflow-hidden rounded-tile-sm bg-fill">

            {/* Parent row */}
            <div className="group flex min-h-12 flex-wrap items-center gap-x-1.5 px-2 py-1">
              {/* reorder */}
              <div className="flex flex-shrink-0 flex-col">
                <button onClick={() => moveParent(pi, -1)} disabled={pi === 0} className={reorderBtn}>
                  <ChevronUp size={16} />
                </button>
                <button onClick={() => moveParent(pi, 1)} disabled={pi === tree.length - 1} className={reorderBtn}>
                  <ChevronDown size={16} />
                </button>
              </div>

              {editingId === parent.id ? (
                <div className="flex flex-1 items-center gap-1">
                  <input
                    autoFocus
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className="min-h-11 min-w-0 flex-1 rounded-field border-0 bg-white px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                  />
                  <button onClick={() => saveEdit(parent)} className={`${iconBtn} text-brand-700 hover:bg-white`}><Check size={18} /></button>
                  <button onClick={cancelEdit} className={`${iconBtn} hover:bg-white`}><X size={18} /></button>
                </div>
              ) : (
                <>
                  <span className="min-w-[9rem] flex-1 break-words py-2 text-base leading-snug font-semibold text-ink">{parent.name}</span>
                  <div className="ms-auto flex flex-shrink-0 items-center gap-1">
                  <span className="hidden whitespace-nowrap text-[13px] text-ink-3 sm:inline">{t("courses.subTopicsCount", { count: parent.children.length })}</span>

                  <button
                    onClick={() => patchTopic.mutate({ id: parent.id, body: { is_shared: !parent.is_shared } })}
                    className={`${sharedPill} ${touchVisible} ${
                      parent.is_shared ? "bg-brand-50 text-brand-700" : "text-ink-2 hover:bg-white"
                    }`}
                    title={t("courses.toggleSharedHint")}
                  >
                    <Share2 size={14} />
                    {parent.is_shared ? t("courses.shared") : t("courses.unique")}
                  </button>

                  <button onClick={() => startEdit(parent)} className={`${iconBtn} hover:bg-white hover:text-brand-700 ${touchVisible}`}>
                    <Pencil size={16} />
                  </button>
                  <button
                    onClick={() => { if (confirm(t("courses.deleteTopicConfirm", { name: parent.name }))) deleteTopic.mutate(parent.id); }}
                    className={`${iconBtn} hover:bg-red-50 hover:text-status-red-ink ${touchVisible}`}
                  >
                    <Trash2 size={16} />
                  </button>
                  </div>
                </>
              )}
            </div>

            {/* Children */}
            <div className="mx-2 mb-2 divide-y divide-[rgba(29,29,31,0.08)] rounded-xl bg-white">
              {parent.children.map((child, ci) => (
                <div key={child.id} className="group flex min-h-12 flex-wrap items-center gap-x-1.5 px-2 py-0.5">
                  {/* reorder — same chevron pattern as parents, just nested */}
                  <div className="flex flex-shrink-0 flex-col">
                    <button
                      onClick={() => moveChild(parent, ci, -1)}
                      disabled={ci === 0}
                      className={reorderBtn}
                      aria-label={t("courses.moveUp")}
                      title={t("courses.moveUp")}
                    >
                      <ChevronUp size={16} />
                    </button>
                    <button
                      onClick={() => moveChild(parent, ci, 1)}
                      disabled={ci === parent.children.length - 1}
                      className={reorderBtn}
                      aria-label={t("courses.moveDown")}
                      title={t("courses.moveDown")}
                    >
                      <ChevronDown size={16} />
                    </button>
                  </div>

                  {editingId === child.id ? (
                    <div className="flex flex-1 items-center gap-1">
                      <input
                        autoFocus
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="min-h-11 min-w-0 flex-1 rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                      />
                      <button onClick={() => saveEdit(child)} className={`${iconBtn} text-brand-700 hover:bg-fill`}><Check size={18} /></button>
                      <button onClick={cancelEdit} className={`${iconBtn} hover:bg-fill`}><X size={18} /></button>
                    </div>
                  ) : (
                    <>
                      <span className="min-w-[9rem] flex-1 break-words py-2 text-base leading-snug text-ink">{child.name}</span>
                      <div className="ms-auto flex flex-shrink-0 items-center gap-1">
                      <button
                        onClick={() => patchTopic.mutate({ id: child.id, body: { is_shared: !child.is_shared } })}
                        className={`${sharedPill} ${touchVisible} ${
                          child.is_shared ? "bg-brand-50 text-brand-700" : "text-ink-2 hover:bg-fill"
                        }`}
                      >
                        <Share2 size={14} />
                        {child.is_shared ? t("courses.shared") : t("courses.unique")}
                      </button>
                      <button onClick={() => startEdit(child)} className={`${iconBtn} hover:bg-fill hover:text-brand-700 ${touchVisible}`}>
                        <Pencil size={16} />
                      </button>
                      <button
                        onClick={() => { if (confirm(t("courses.deleteTopicConfirm", { name: child.name }))) deleteTopic.mutate(child.id); }}
                        className={`${iconBtn} hover:bg-red-50 hover:text-status-red-ink ${touchVisible}`}
                      >
                        <Trash2 size={16} />
                      </button>
                      </div>
                    </>
                  )}
                </div>
              ))}

              {/* Add child row */}
              <div className="flex min-h-12 items-center gap-2 px-3">
                <Plus size={16} className="flex-shrink-0 text-ink-3" />
                <input
                  type="text"
                  value={newChild[parent.id] ?? ""}
                  onChange={(e) => setNewChild((prev) => ({ ...prev, [parent.id]: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === "Enter") addChildFor(parent.id, parent.children.length); }}
                  placeholder={t("courses.addChildPlaceholder")}
                  className="min-h-11 min-w-0 flex-1 border-0 bg-transparent text-[15px] text-ink placeholder:text-ink-3 focus:outline-none"
                />
                {newChild[parent.id]?.trim() && (
                  <button
                    onClick={() => addChildFor(parent.id, parent.children.length)}
                    className={`${iconBtn} text-brand-700 hover:bg-brand-50`}
                  >
                    <Plus size={18} />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}

        <p className="pt-1 text-[13px] text-ink-3">{t("courses.sharedHint")}</p>
      </div>
      </>
      )}
    </div>
  );
}

const field =
  "w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500";
const iconBtn =
  "flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-ink-3 transition-colors duration-150 ease-soft";
// Two stacked arrows share one 44px-wide, 48px-tall target column.
const reorderBtn =
  "flex h-6 w-11 items-center justify-center rounded-lg text-ink-3 transition-colors hover:text-brand-700 disabled:opacity-25";
const sharedPill =
  "inline-flex min-h-9 flex-shrink-0 items-center gap-1 rounded-full px-3 text-[13px] font-semibold transition-[opacity,background-color]";
// Hover-only on a mouse, always visible on touch screens (no hover there).
const touchVisible =
  "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

/** Inline pill that surfaces the course exam date + days-until in the
 *  course header. Hidden when no exam date has been set. */
function CourseExamBadge({ examDateIso }: { examDateIso: string | null }) {
  const t = useT();
  if (!examDateIso) return null;
  const exam = new Date(examDateIso);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.ceil(
    (exam.getTime() - today.getTime()) / (1000 * 60 * 60 * 24)
  );
  const formatted = exam.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  // Past exam → muted. Future → brand. Today → amber.
  const tone =
    days < 0
      ? "bg-fill text-ink-3"
      : days <= 14
        ? "bg-amber-50 text-status-amber-ink"
        : "bg-brand-50 text-brand-700";
  return (
    <span
      className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-semibold ${tone}`}
    >
      <CalendarDays size={14} />
      {t("courses.examOn", { date: formatted })}
      <span className="opacity-70">·</span>
      <span className="tabular-nums">
        {days < 0
          ? t("courses.examPassed")
          : days === 0
            ? t("courses.examToday")
            : t("courses.daysAway", { count: days })}
      </span>
    </span>
  );
}
