"use client";

import { useState, useRef, useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X, Plus, Trash2, Upload, FileText } from "lucide-react";
import { api } from "@/lib/api";
import { notifyChange } from "@/lib/change-signal";
import { Button } from "@/components/ui/button";
import { useT } from "@/i18n";
import type { Course, CourseWithTopics, LessonSession } from "@studiq/types";

interface CreateLessonModalProps {
  studentId: string;
  onClose: () => void;
  /**
   * Pre-fill the topic when the modal is opened from a specific learning
   * map card. Without this, the teacher has to re-pick the topic and a
   * misclick creates a lesson on the wrong row in the map. The course is
   * inferred from the topic on the server side; we still pre-fill it here
   * so the dropdowns display the right selection.
   */
  initialTopicId?: string;
  initialCourseId?: string;
}


export function CreateLessonModal({
  studentId,
  onClose,
  initialTopicId,
  initialCourseId,
}: CreateLessonModalProps) {
  const t = useT();
  const qc = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState("");
  // If the teacher hasn't typed a custom title, we keep auto-filling from the topic.
  const [titleAutoFilled, setTitleAutoFilled] = useState(true);
  const [tasks, setTasks] = useState<{ title: string; description: string }[]>([
    { title: "", description: "" },
  ]);
  const [file, setFile] = useState<File | null>(null);
  // Phase 2E: when a PDF is attached the modal stays open through the upload.
  // `uploading` flips the busy label from "creating" to "uploading" so the
  // ~few-second upload reads as progress rather than a frozen modal.
  const [uploading, setUploading] = useState(false);
  const [courseId, setCourseId] = useState<string>(initialCourseId ?? "");
  const [topicId, setTopicId] = useState<string>(initialTopicId ?? "");
  const { data: allCourses = [] } = useQuery<Course[]>({
    queryKey: ["courses"],
    queryFn: () => api.get("/courses"),
  });

  // Pull the student's existing lessons so we can narrow the course
  // dropdown to courses the student is actually learning. Mirrors the
  // filter on the teacher map page so manual lesson creation matches the
  // map-driven creation. If the student has no lessons yet, fall back to
  // showing every course so the very first lesson is still createable.
  const { data: studentLessons = [] } = useQuery<LessonSession[]>({
    queryKey: ["lessons", { student_id: studentId }],
    queryFn: () => api.get(`/lessons?student_id=${studentId}`),
  });
  const studentCourseIds = new Set(
    studentLessons.map((l) => l.course_id).filter((id): id is string => !!id)
  );
  const filteredCourses =
    studentCourseIds.size > 0
      ? allCourses.filter((c) => studentCourseIds.has(c.id))
      : allCourses;
  // If a course is pre-selected (e.g. from the map) keep it visible even
  // if the student has no lessons there yet — that's the whole point of
  // creating the first one.
  const courses =
    initialCourseId && !filteredCourses.some((c) => c.id === initialCourseId)
      ? [
          ...filteredCourses,
          ...allCourses.filter((c) => c.id === initialCourseId),
        ]
      : filteredCourses;

  // The topics THIS student sees: the syllabus plus their personal topics,
  // with their custom names. The server scopes it to this student only.
  const { data: courseDetail } = useQuery<CourseWithTopics>({
    queryKey: ["courses", courseId, { student_id: studentId }],
    queryFn: () => api.get(`/courses/${courseId}?student_id=${studentId}`),
    enabled: !!courseId,
  });

  // Reset topic when the teacher actively switches courses, but skip the
  // very first effect run so an initialTopicId passed in from the map
  // survives mount. Without this, the pre-filled topic would be wiped
  // before the user sees it.
  const didMount = useRef(false);
  useEffect(() => {
    if (!didMount.current) {
      didMount.current = true;
      return;
    }
    setTopicId("");
  }, [courseId]);

  // If the modal opened on a parent topic that has children, jump to
  // the first child — lessons should attach to a leaf (sub-topic), not
  // the umbrella, so the map's progress rolls up correctly. Runs once
  // courseDetail loads so we can see the children.
  const didResolveParent = useRef(false);
  useEffect(() => {
    if (didResolveParent.current) return;
    if (!courseDetail || !topicId) return;
    const isParent = courseDetail.topics.some(
      (tp) => tp.parent_topic_id === topicId
    );
    if (isParent) {
      const firstChild = courseDetail.topics
        .filter((tp) => tp.parent_topic_id === topicId)
        .sort((a, b) => a.order_index - b.order_index)[0];
      if (firstChild) {
        setTopicId(firstChild.id);
      }
    }
    didResolveParent.current = true;
  }, [courseDetail, topicId]);

  // Auto-fill the title from the selected topic (only if the teacher hasn't typed one manually)
  useEffect(() => {
    if (!titleAutoFilled) return;
    const topic = courseDetail?.topics.find((tp) => tp.id === topicId);
    if (topic) {
      setTitle(topic.name);
    } else {
      setTitle("");
    }
  }, [topicId, courseDetail, titleAutoFilled]);

  // Single source of truth for the create payload, shared by the optimistic
  // no-file path and the modal-blocking file path so the two can never drift.
  const buildPayload = () => {
    const validTasks = tasks.filter((td) => td.title.trim());
    return {
      student_id: studentId,
      title: title.trim(),
      todos: validTasks.map((td) => ({
        title: td.title.trim(),
        description: td.description.trim() || undefined,
      })),
      course_id: courseId || null,
      topic_id: topicId || null,
    };
  };

  // Contract-preserving invalidations (LEARNING_MAP_CONTRACT §4/§5): a new
  // content lesson affects the map, the lessons list, and the student card.
  // We invalidate (refetch) — we never optimistically recompute map data.
  const invalidateAfterCreate = () => {
    qc.invalidateQueries({ queryKey: ["lessons"] });
    qc.invalidateQueries({ queryKey: ["learning-map"] });
    // A new lesson changes the student card's completion stats and weak topics.
    qc.invalidateQueries({ queryKey: ["students"] });
  };

  // File/PDF path only. The modal must stay open here because the upload can
  // fail and trigger a rollback delete, so an early close would be unsafe.
  // The staged `uploading` flag drives the "creating" → "uploading" label.
  const createMutation = useMutation({
    meta: { notify: { studentId } },
    mutationFn: async () => {
      const lesson = await api.post<{ id: string }>(
        "/lessons/create",
        buildPayload()
      );

      // Upload material PDF if provided — direct to Supabase, bypassing Vercel's body limit.
      if (file && lesson.id) {
        setUploading(true);
        try {
          await api.uploadDirect(
            `/upload/lesson/${lesson.id}/sign`,
            `/upload/lesson/${lesson.id}/confirm`,
            file
          );
        } catch (uploadErr) {
          try {
            await api.delete(`/lessons/${lesson.id}`);
          } catch {
            // swallow rollback error; surface the original upload error below
          }
          throw uploadErr;
        }
      }

      return lesson;
    },
    onSuccess: () => {
      invalidateAfterCreate();
      onClose();
    },
    // Reset the staged label whether the upload succeeded or failed; on
    // failure the inline `createMutation.isError` message stays visible
    // because the modal is still open.
    onSettled: () => setUploading(false),
  });

  // Submit handler — splits the two Phase 2E paths.
  const handleCreate = () => {
    if (!isValid || createMutation.isPending) return;

    // File path: keep the modal open and run through the mutation so the
    // staged progress label and rollback semantics are preserved.
    if (file) {
      createMutation.mutate();
      return;
    }

    // No-file path: optimistic close. Snapshot the payload, close the modal
    // immediately, and run the POST + invalidations in the background. `qc`,
    // `api` and `window` are provider/module-level stable refs, so the
    // in-flight promise completes even after this modal unmounts. On failure
    // we surface an alert so the create never fails silently.
    const payload = buildPayload();
    onClose();
    void (async () => {
      try {
        await api.post("/lessons/create", payload);
        invalidateAfterCreate();
        // Direct api call, not a useMutation — signal the student explicitly.
        notifyChange({ studentId });
      } catch (err) {
        window.alert((err as Error).message);
      }
    })();
  };

  const addTask = () => setTasks([...tasks, { title: "", description: "" }]);
  const removeTask = (i: number) => setTasks(tasks.filter((_, idx) => idx !== i));
  const updateTask = (i: number, field: "title" | "description", value: string) => {
    const copy = [...tasks];
    copy[i] = { ...copy[i], [field]: value };
    setTasks(copy);
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (selected) setFile(selected);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const isValid = title.trim().length > 0;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <h2 className="text-lg font-semibold">{t("createLesson.title")}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X size={20} />
          </button>
        </div>

        <div className="px-6 py-5 space-y-5">
          {/* Course + topic (optional) */}
          {courses.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t("createLesson.course")} {t("common.optional")}
                </label>
                <select
                  value={courseId}
                  onChange={(e) => setCourseId(e.target.value)}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <option value="">—</option>
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                {/* "Next sub-topic" quick-pick — when the modal is on a
                    leaf sub-topic, surface the next sibling so the teacher
                    can advance with one click instead of hunting through
                    the dropdown. */}
                {(() => {
                  const topics = courseDetail?.topics ?? [];
                  const current = topics.find((tp) => tp.id === topicId);
                  if (!current?.parent_topic_id) return null;
                  const siblings = topics
                    .filter((tp) => tp.parent_topic_id === current.parent_topic_id)
                    .sort((a, b) => a.order_index - b.order_index);
                  const idx = siblings.findIndex((s) => s.id === current.id);
                  const next = idx >= 0 ? siblings[idx + 1] : undefined;
                  if (!next) return null;
                  return (
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-sm font-medium text-gray-700">
                        {t("createLesson.topic")}
                      </label>
                      <button
                        type="button"
                        onClick={() => setTopicId(next.id)}
                        className="text-xs text-brand-600 hover:text-brand-700 hover:underline"
                        title={next.name}
                      >
                        ← {t("createLesson.jumpToNext")}: {next.name.length > 20 ? next.name.slice(0, 20) + "…" : next.name}
                      </button>
                    </div>
                  );
                })()}
                {/* Render the label only if the quick-pick block above
                    didn't render its own (current && next exist). */}
                {(() => {
                  const topics = courseDetail?.topics ?? [];
                  const current = topics.find((tp) => tp.id === topicId);
                  const siblings = current?.parent_topic_id
                    ? topics
                        .filter((tp) => tp.parent_topic_id === current.parent_topic_id)
                        .sort((a, b) => a.order_index - b.order_index)
                    : [];
                  const idx = current ? siblings.findIndex((s) => s.id === current.id) : -1;
                  const hasNext = idx >= 0 && siblings[idx + 1];
                  if (hasNext) return null;
                  return (
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t("createLesson.topic")}
                    </label>
                  );
                })()}
                <select
                  value={topicId}
                  onChange={(e) => setTopicId(e.target.value)}
                  disabled={!courseId || !courseDetail}
                  className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500 disabled:bg-gray-50 disabled:text-gray-400"
                >
                  <option value="">—</option>
                  {/* Render parents and their sub-topics in groups so the
                      teacher can see which sub-topic belongs to which
                      parent and pick the leaf (sub-topic) directly — that
                      matches how lessons should be tied: to the leaf, not
                      the umbrella. Parents without children stay pickable. */}
                  {(() => {
                    const topics = courseDetail?.topics ?? [];
                    const parents = topics
                      .filter((tp) => !tp.parent_topic_id)
                      .sort((a, b) => a.order_index - b.order_index);
                    return parents.map((parent) => {
                      const children = topics
                        .filter((tp) => tp.parent_topic_id === parent.id)
                        .sort((a, b) => a.order_index - b.order_index);
                      if (children.length === 0) {
                        return (
                          <option key={parent.id} value={parent.id}>
                            {parent.name}
                            {parent.is_shared ? " ★" : ""}
                          </option>
                        );
                      }
                      return (
                        <optgroup key={parent.id} label={parent.name}>
                          {children.map((child) => (
                            <option key={child.id} value={child.id}>
                              {child.name}
                              {child.is_shared ? " ★" : ""}
                            </option>
                          ))}
                        </optgroup>
                      );
                    });
                  })()}
                </select>
              </div>
            </div>
          )}

          {/* Lesson title */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t("createLesson.lessonTitle")} *
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setTitleAutoFilled(false);
              }}
              placeholder={t("createLesson.titlePlaceholder")}
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
            />
            {titleAutoFilled && topicId && (
              <p className="text-xs text-gray-400 mt-1">
                {t("createLesson.titleAutoHint")}
              </p>
            )}
          </div>

          {/* Material upload */}
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              {t("createLesson.material")} {t("common.optional")}
            </label>
            {file ? (
              <div className="flex items-center gap-2 bg-gray-50 rounded-lg px-3 py-2">
                <FileText size={16} className="text-brand-500 flex-shrink-0" />
                <span className="text-sm text-gray-700 truncate flex-1">{file.name}</span>
                <button
                  onClick={() => setFile(null)}
                  className="text-gray-400 hover:text-red-500"
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,image/jpeg,image/png,image/webp"
                  onChange={handleFileSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-2 text-sm text-gray-500 hover:text-brand-500 border border-dashed border-gray-300 rounded-lg px-4 py-3 w-full justify-center transition-colors"
                >
                  <Upload size={16} />
                  {t("createLesson.uploadMaterial")}
                </button>
              </>
            )}
          </div>

          {/* Tasks (single unified list) */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-sm font-medium text-gray-700">
                {t("createLesson.tasks")}
              </label>
              <button
                type="button"
                onClick={addTask}
                className="flex items-center gap-1 text-xs text-brand-600 hover:text-brand-700"
              >
                <Plus size={14} /> {t("createLesson.addItem")}
              </button>
            </div>
            <div className="space-y-2">
              {tasks.map((td, i) => (
                <div key={i} className="flex gap-2">
                  <div className="flex-1 space-y-1">
                    <input
                      type="text"
                      value={td.title}
                      onChange={(e) => updateTask(i, "title", e.target.value)}
                      placeholder={t("createLesson.taskTitlePlaceholder", { n: i + 1 })}
                      className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                    <input
                      type="text"
                      value={td.description}
                      onChange={(e) => updateTask(i, "description", e.target.value)}
                      placeholder={t("createLesson.taskDescPlaceholder")}
                      className="w-full border border-gray-100 rounded-lg px-3 py-1.5 text-xs text-gray-500 focus:outline-none focus:ring-2 focus:ring-brand-500"
                    />
                  </div>
                  {tasks.length > 1 && (
                    <button
                      onClick={() => removeTask(i)}
                      className="text-gray-300 hover:text-red-400 mt-2"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-3 px-6 py-4 border-t border-gray-100">
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!isValid || createMutation.isPending}
            onClick={handleCreate}
          >
            {createMutation.isPending
              ? uploading
                ? t("upload.uploading")
                : t("createLesson.creating")
              : t("createLesson.create")}
          </Button>
          {createMutation.isError && (
            <p className="text-xs text-red-500 self-center">
              {createMutation.error.message}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
