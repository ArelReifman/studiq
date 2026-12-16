"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Clock, Lock, LogOut, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { logout } from "@/lib/logout";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { Logo } from "@/components/brand/logo";

interface CourseOption {
  id: string;
  name: string;
  /** The student had this course before (active or archived): a repeat. */
  taken: boolean;
}

/**
 * For a student the teacher locked by hand: pick a course to continue with
 * (a new one, or one they took before) and send it to the teacher as a
 * request. Approving it on the approvals page enrolls them.
 */
function CourseRequestCard() {
  const t = useT();
  const [courses, setCourses] = useState<CourseOption[]>([]);
  const [requested, setRequested] = useState<CourseOption | null>(null);
  const [choice, setChoice] = useState("");
  const [editing, setEditing] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api
      .get<{ courses: CourseOption[]; requested: CourseOption | null }>("/auth/course-request")
      .then((d) => {
        setCourses(d.courses);
        setRequested(d.requested);
      })
      .catch(() => setCourses([]));
  }, []);

  async function send() {
    if (!choice) return;
    setSending(true);
    setFailed(false);
    try {
      const d = await api.post<{ requested: CourseOption }>("/auth/course-request", { course_id: choice });
      setRequested(d.requested);
      setEditing(false);
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  }

  if (courses.length === 0) return null;

  if (requested && !editing) {
    return (
      <div className="mb-6 rounded-tile-sm bg-brand-50 px-4 py-3 text-start">
        <div className="text-[13px] font-semibold text-brand-700">{t("pending.requestSent")}</div>
        <div className="mt-0.5 text-base font-medium text-ink">
          {requested.name}
          {requested.taken && <span className="text-[13px] font-normal text-ink-2"> · {t("pending.repeatTag")}</span>}
        </div>
        <button
          onClick={() => {
            setChoice(requested.id);
            setEditing(true);
          }}
          className="mt-1 inline-flex min-h-11 items-center text-[15px] font-medium text-brand-700 hover:underline"
        >
          {t("pending.changeChoice")}
        </button>
      </div>
    );
  }

  const fresh = courses.filter((c) => !c.taken);
  const again = courses.filter((c) => c.taken);
  return (
    <div className="mb-6 rounded-tile-sm bg-fill px-4 py-4 text-start">
      <div className="text-base font-semibold text-ink">{t("pending.continueTitle")}</div>
      <p className="mb-3 mt-0.5 text-[15px] text-ink-2">{t("pending.continueHint")}</p>
      <div className="relative mb-3">
        <select
          name="requested_course_id"
          value={choice}
          onChange={(e) => setChoice(e.target.value)}
          className="min-h-11 w-full appearance-none rounded-field border-0 bg-white pe-11 ps-4 text-base text-ink focus:outline-none focus:ring-2 focus:ring-brand-500"
        >
          <option value="">{t("pending.coursePlaceholder")}</option>
          {fresh.length > 0 && (
            <optgroup label={t("pending.newCourses")}>
              {fresh.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </optgroup>
          )}
          {again.length > 0 && (
            <optgroup label={t("pending.repeatCourses")}>
              {again.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </optgroup>
          )}
        </select>
        <ChevronDown size={16} className="pointer-events-none absolute end-4 top-1/2 -translate-y-1/2 text-ink-3" />
      </div>
      {failed && <p className="mb-2 text-[15px] font-medium text-status-red-ink">{t("pending.requestFailed")}</p>}
      <button
        onClick={send}
        disabled={!choice || sending}
        // A solid light colour when disabled instead of opacity, so the
        // label never renders on a differently shaded patch.
        className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:cursor-not-allowed disabled:bg-brand-300 disabled:hover:bg-brand-300 disabled:active:transform-none motion-reduce:transform-none"
      >
        {sending ? t("pending.sending") : t("pending.sendRequest")}
      </button>
    </div>
  );
}

export default function PendingApprovalPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const { user, setAuth, token } = useAuthStore();
  const t = useT();
  const [checking, setChecking] = useState(false);
  // True for a student sent back here after a long break (not a new signup),
  // so the page can say that their data is safe.
  const [returning, setReturning] = useState(false);
  // Set when the teacher locked the student by hand; shown as their message.
  const [lockReason, setLockReason] = useState<string | null>(null);

  // Check once right away (so a returning student sees the right message
  // immediately), then periodically. If the teacher approves, the next
  // /auth/me call returns status='approved' and we forward to the dashboard.
  useEffect(() => {
    if (!token) {
      router.push("/login");
      return;
    }
    void checkStatus();
    const interval = setInterval(checkStatus, 15_000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function checkStatus() {
    if (!user || !token) return;
    setChecking(true);
    try {
      const me = await api.get<{
        status: "pending" | "approved" | "rejected";
        profile?: { reapproval_requested_at?: string | null; lock_reason?: string | null } | null;
      }>("/auth/me");
      setReturning(!!me.profile?.reapproval_requested_at);
      setLockReason(me.profile?.lock_reason ?? null);
      if (me.status === "approved") {
        setAuth({ ...user, status: "approved" }, token);
        router.push(user.role === "teacher" ? "/teacher/dashboard" : "/student/map");
      } else if (me.status === "rejected") {
        // Rejected — sign them out cleanly.
        await logout(qc, "/login?rejected=1");
      }
    } catch {
      // Silently swallow — middleware will redirect on real auth failure.
    } finally {
      setChecking(false);
    }
  }

  function handleLogout() {
    void logout(qc);
  }

  return (
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6 text-center">
      <div className="flex justify-center mb-6">
        <Logo size={40} withWordmark />
      </div>

      <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-amber-50">
        {lockReason ? (
          <Lock size={28} className="text-status-amber-ink" />
        ) : (
          <Clock size={28} className="text-status-amber-ink" />
        )}
      </div>

      {lockReason ? (
        <>
          <h1 className="mb-3 text-xl font-bold text-ink">{t("pending.lockedTitle")}</h1>
          <div className="mb-3 rounded-tile-sm bg-amber-50 px-4 py-3 text-start">
            <div className="mb-1 text-[13px] font-semibold text-status-amber-ink">{t("pending.lockedReasonLabel")}</div>
            <p className="whitespace-pre-line text-base text-ink">{lockReason}</p>
          </div>
          <p className="mb-6 text-base leading-relaxed text-ink-2">{t("pending.lockedBody")}</p>
          <CourseRequestCard />
        </>
      ) : (
        <>
          <h1 className="mb-2 text-xl font-bold text-ink">
            {t(returning ? "pending.returningTitle" : "pending.title")}
          </h1>
          <p className="mb-6 text-base leading-relaxed text-ink-2">
            {t(returning ? "pending.returningBody" : "pending.body")}
          </p>
        </>
      )}

      {user?.email && (
        <div className="mb-6 rounded-tile-sm bg-fill px-4 py-3">
          <div className="mb-1 text-[13px] font-semibold text-ink-3">
            {t(returning || lockReason ? "pending.signedInAs" : "pending.registeredAs")}
          </div>
          <div className="text-base font-medium text-ink">{user.full_name}</div>
          <div className="text-[13px] text-ink-3">{user.email}</div>
        </div>
      )}

      <button
        onClick={checkStatus}
        disabled={checking}
        className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none mb-2"
      >
        <RefreshCw size={16} className={checking ? "animate-spin" : ""} />
        {checking ? t("pending.checking") : t("pending.checkAgain")}
      </button>

      <button
        onClick={handleLogout}
        className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full text-[15px] font-medium text-ink-2 transition-colors hover:bg-fill hover:text-ink"
      >
        <LogOut size={14} />
        {t("common.signOut")}
      </button>

      <div className="mt-6 border-t border-hair pt-6">
        <LanguageToggle className="justify-center" />
      </div>
    </div>
  );
}
