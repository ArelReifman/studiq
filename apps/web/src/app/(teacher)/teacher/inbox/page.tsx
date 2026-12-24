"use client";

/**
 * "שיעורים ממתינים": lesson pages shared from the teacher's iPad wait here.
 * The file name found the topic (or didn't), the page was read for the to-dos,
 * and nothing reaches the student until the teacher presses "אשר", which
 * creates a normal lesson. The switch on top turns page reading on and off.
 */
import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, FileText, Inbox, Plus, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { Tile } from "@/components/ui/tile";
import { Button } from "@/components/ui/button";
import { FileLink } from "@/components/ui/file-link";
import { notifyChange } from "@/lib/change-signal";

interface Todo {
  title: string;
  description: string | null;
}

interface InboxItem {
  id: string;
  /** Null when the calendar couldn't tell who the lesson was with. */
  student_id: string | null;
  student_name: string | null;
  file_name: string;
  course_id: string | null;
  topic_id: string | null;
  topic_name: string | null;
  is_new_part: boolean;
  match_status: "matched" | "new_part" | "no_match" | "ambiguous";
  read_status: "pending" | "done" | "failed" | "off";
  todos: Todo[];
  created_at: string;
}

interface Candidate {
  id: string;
  name: string;
  parentId: string | null;
  courseId: string;
}

const ERROR_KEYS: Record<string, string> = {
  no_student: "inbox.errNoStudent",
  active_exists: "inbox.errActiveExists",
  no_topic: "inbox.errNoTopic",
  topic_gone: "inbox.errTopicGone",
  file_missing: "inbox.errFileMissing",
  not_pending: "inbox.errNotPending",
};

export default function InboxPage() {
  const t = useT();
  const qc = useQueryClient();

  const { data: items = [], isLoading } = useQuery<InboxItem[]>({
    queryKey: ["inbox"],
    queryFn: () => api.get("/inbox"),
    refetchOnMount: "always",
    staleTime: 0,
    // While a page is still being read, look again every few seconds.
    refetchInterval: (q) =>
      (q.state.data ?? []).some((i) => i.read_status === "pending") ? 5000 : false,
  });

  const { data: settings } = useQuery<{ read_pages: boolean }>({
    queryKey: ["inbox-settings"],
    queryFn: () => api.get("/inbox/settings"),
  });

  const toggleReading = useMutation({
    mutationFn: (read_pages: boolean) => api.put("/inbox/settings", { read_pages }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["inbox-settings"] }),
  });

  const readingOn = settings?.read_pages ?? true;

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[34px] font-bold leading-tight text-ink motion-safe:animate-rise sm:text-5xl">
          {t("inbox.title")}
        </h1>
        {items.length > 0 && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1 text-[13px] font-semibold tabular-nums text-status-amber-ink">
            <Inbox size={14} /> {items.length}
          </span>
        )}
      </div>

      <Tile>
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-base font-semibold text-ink">{t("inbox.readPages")}</div>
            <p className="mt-1 text-[15px] text-ink-2">
              {readingOn ? t("inbox.readPagesOnHint") : t("inbox.readPagesOffHint")}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={readingOn}
            aria-label={t("inbox.readPages")}
            disabled={!settings || toggleReading.isPending}
            onClick={() => toggleReading.mutate(!readingOn)}
            className={`inline-flex h-8 w-14 shrink-0 items-center rounded-full px-1 transition-colors duration-150 disabled:opacity-60 ${
              readingOn ? "justify-end bg-brand-600" : "justify-start bg-gray-300"
            }`}
          >
            <span className="inline-block h-6 w-6 rounded-full bg-white shadow" />
          </button>
        </div>
      </Tile>

      {isLoading && <div className="py-12 text-center text-base text-ink-3">{t("common.loading")}</div>}

      {!isLoading && items.length === 0 && (
        <Tile className="items-center py-12 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-green-50">
            <Check size={22} className="text-status-green-ink" />
          </div>
          <p className="text-base text-ink-2">{t("inbox.empty")}</p>
        </Tile>
      )}

      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2 lg:gap-6">
        {items.map((item) => (
          <InboxCard key={item.id} item={item} />
        ))}
      </div>
    </div>
  );
}

function InboxCard({ item }: { item: InboxItem }) {
  const t = useT();
  const qc = useQueryClient();
  const [todos, setTodos] = useState<Todo[]>(item.todos);
  const [dirty, setDirty] = useState(false);
  const [pickTopic, setPickTopic] = useState(item.match_status === "no_match" || item.match_status === "ambiguous");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // New to-dos arrive when the page reading finishes; don't overwrite edits.
  useEffect(() => {
    if (!dirty) setTodos(item.todos);
  }, [item.todos, dirty]);

  const needsStudent = !item.student_id;
  const needsTopic = !needsStudent && !item.topic_id && !item.is_new_part;

  const { data: students = [] } = useQuery<Array<{ id: string; name: string }>>({
    queryKey: ["inbox-students"],
    queryFn: () => api.get("/inbox/students"),
    enabled: needsStudent,
  });

  const setStudent = useMutation({
    mutationFn: (student_id: string) => api.patch(`/inbox/${item.id}`, { student_id }),
    onSuccess: () => {
      setError(null);
      setPickTopic(false);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["inbox-topics", item.id] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const { data: candidates = [] } = useQuery<Candidate[]>({
    queryKey: ["inbox-topics", item.id],
    queryFn: () => api.get(`/inbox/${item.id}/topics`),
    enabled: pickTopic && !needsStudent,
  });

  const setTopic = useMutation({
    mutationFn: (topic_id: string) => api.patch(`/inbox/${item.id}`, { topic_id }),
    onSuccess: () => {
      setPickTopic(false);
      setError(null);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
    },
    onError: (e: Error) => setError(e.message),
  });

  const approve = useMutation({
    mutationFn: async () => {
      const clean = todos
        .map((td) => ({ title: td.title.trim(), description: td.description?.trim() || null }))
        .filter((td) => td.title.length > 0);
      if (dirty && clean.length > 0) await api.patch(`/inbox/${item.id}`, { todos: clean });
      return api.post<{ lesson_id: string }>(`/inbox/${item.id}/approve`, {});
    },
    onSuccess: () => {
      setError(null);
      void qc.invalidateQueries({ queryKey: ["inbox"] });
      void qc.invalidateQueries({ queryKey: ["lessons"] });
      void qc.invalidateQueries({ queryKey: ["learning-map"] });
      void qc.invalidateQueries({ queryKey: ["students"] });
      if (item.student_id) notifyChange({ studentId: item.student_id });
    },
    onError: (e: Error) => {
      const key = ERROR_KEYS[e.message];
      setError(key ? t(key) : e.message);
    },
  });

  const discard = useMutation({
    mutationFn: () => api.delete(`/inbox/${item.id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["inbox"] }),
    onError: (e: Error) => setError(e.message),
  });

  const updateTodo = (i: number, field: "title" | "description", value: string) => {
    setDirty(true);
    setTodos((prev) => prev.map((td, idx) => (idx === i ? { ...td, [field]: value } : td)));
  };

  const busy = approve.isPending || discard.isPending || setTopic.isPending || setStudent.isPending;

  return (
    <Tile>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          {needsStudent ? (
            <div className="space-y-1">
              <p className="text-[15px] text-status-amber-ink">{t("inbox.pickStudentHint")}</p>
              <select
                id={`inbox-student-${item.id}`}
                defaultValue=""
                disabled={busy}
                onChange={(e) => e.target.value && setStudent.mutate(e.target.value)}
                className="min-h-11 w-full rounded-field border-0 bg-fill px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                <option value="" disabled>
                  {t("inbox.pickStudent")}
                </option>
                {students.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="text-lg font-semibold text-ink">{item.student_name ?? "—"}</div>
          )}
          <FileLink
            path={`/inbox/${item.id}/file`}
            className="mt-1 inline-flex items-center gap-1.5 break-all text-[13px] text-brand-700 underline-offset-2 hover:underline"
          >
            <FileText size={14} className="shrink-0" /> {item.file_name}
          </FileLink>
        </div>
        <span className="whitespace-nowrap text-[13px] tabular-nums text-ink-3">
          {new Date(item.created_at).toLocaleDateString()}
        </span>
      </div>

      {/* Topic (once the student is known) */}
      {!needsStudent && (
      <div className="mb-3 rounded-tile-sm bg-fill p-4">
        <div className="mb-1 text-[13px] font-semibold text-ink-3">{t("inbox.topic")}</div>
        {!pickTopic && !needsTopic && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-medium text-ink">{item.topic_name}</span>
            {item.is_new_part && (
              <span className="rounded-full bg-brand-50 px-2 py-0.5 text-[12px] font-semibold text-brand-700">
                {t("inbox.newPart")}
              </span>
            )}
            <button
              type="button"
              onClick={() => setPickTopic(true)}
              className="text-[13px] font-medium text-brand-700 hover:underline"
            >
              {t("inbox.changeTopic")}
            </button>
          </div>
        )}
        {(pickTopic || needsTopic) && (
          <div className="space-y-2">
            {needsTopic && <p className="text-[15px] text-status-amber-ink">{t("inbox.pickTopicHint")}</p>}
            <select
              id={`inbox-topic-${item.id}`}
              defaultValue=""
              disabled={busy}
              onChange={(e) => e.target.value && setTopic.mutate(e.target.value)}
              className="min-h-11 w-full rounded-field border-0 bg-white px-3 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
            >
              <option value="" disabled>
                {t("inbox.pickTopic")}
              </option>
              {candidates.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {!needsTopic && (
              <button
                type="button"
                onClick={() => setPickTopic(false)}
                className="text-[13px] font-medium text-ink-2 hover:underline"
              >
                {t("common.cancel")}
              </button>
            )}
          </div>
        )}
      </div>
      )}

      {/* To-dos */}
      <div className="mb-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-ink-3">{t("inbox.todos")}</span>
          <span className="text-[13px] text-ink-3">{t(`inbox.read.${item.read_status}`)}</span>
        </div>
        <div className="space-y-2">
          {todos.map((td, i) => (
            <div key={i} className="flex items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <input
                  id={`inbox-todo-${item.id}-${i}`}
                  type="text"
                  value={td.title}
                  onChange={(e) => updateTodo(i, "title", e.target.value)}
                  className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
                <input
                  id={`inbox-note-${item.id}-${i}`}
                  type="text"
                  value={td.description ?? ""}
                  placeholder={t("inbox.notePlaceholder")}
                  onChange={(e) => updateTodo(i, "description", e.target.value)}
                  className="min-h-10 w-full rounded-field border-0 bg-fill px-4 text-[15px] text-ink-2 focus:outline-none focus:ring-2 focus:ring-brand-500"
                />
              </div>
              <button
                type="button"
                aria-label={t("inbox.removeTodo")}
                onClick={() => {
                  setDirty(true);
                  setTodos((prev) => prev.filter((_, idx) => idx !== i));
                }}
                className="mt-2 rounded-full p-1.5 text-ink-3 hover:bg-fill hover:text-ink"
              >
                <X size={16} />
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => {
              setDirty(true);
              setTodos((prev) => [...prev, { title: "", description: null }]);
            }}
            className="inline-flex items-center gap-1.5 text-[15px] font-medium text-brand-700 hover:underline"
          >
            <Plus size={16} /> {t("inbox.addTodo")}
          </button>
        </div>
      </div>

      {error && <p className="mb-3 text-[15px] font-medium text-status-red-ink">{error}</p>}

      {!confirmDelete ? (
        <div className="mt-auto flex flex-wrap gap-2">
          <Button
            onClick={() => approve.mutate()}
            disabled={busy || needsStudent || needsTopic || todos.every((td) => !td.title.trim())}
            className="flex-1 sm:flex-none"
          >
            <Check size={16} /> {approve.isPending ? t("inbox.approving") : t("inbox.approve")}
          </Button>
          <Button variant="secondary" onClick={() => setConfirmDelete(true)} disabled={busy} className="flex-1 sm:flex-none">
            <Trash2 size={16} /> {t("inbox.discard")}
          </Button>
        </div>
      ) : (
        <div className="mt-auto rounded-tile-sm bg-red-50 p-3">
          <p className="mb-2 text-[15px] text-ink">{t("inbox.discardConfirm")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" onClick={() => discard.mutate()} disabled={busy}>
              {t("inbox.discardYes")}
            </Button>
            <Button variant="secondary" onClick={() => setConfirmDelete(false)} disabled={busy}>
              {t("common.cancel")}
            </Button>
          </div>
        </div>
      )}
    </Tile>
  );
}
