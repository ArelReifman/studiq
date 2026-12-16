"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Clock, LogOut, RefreshCw } from "lucide-react";
import { api } from "@/lib/api";
import { logout } from "@/lib/logout";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { Logo } from "@/components/brand/logo";

export default function PendingApprovalPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const { user, setAuth, token } = useAuthStore();
  const t = useT();
  const [checking, setChecking] = useState(false);
  // True for a student sent back here after a long break (not a new signup),
  // so the page can say that their data is safe.
  const [returning, setReturning] = useState(false);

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
        profile?: { reapproval_requested_at?: string | null } | null;
      }>("/auth/me");
      setReturning(!!me.profile?.reapproval_requested_at);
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
        <Clock size={28} className="text-status-amber-ink" />
      </div>

      <h1 className="mb-2 text-xl font-bold text-ink">
        {t(returning ? "pending.returningTitle" : "pending.title")}
      </h1>
      <p className="mb-6 text-base leading-relaxed text-ink-2">
        {t(returning ? "pending.returningBody" : "pending.body")}
      </p>

      {user?.email && (
        <div className="mb-6 rounded-tile-sm bg-fill px-4 py-3">
          <div className="mb-1 text-[13px] font-semibold text-ink-3">
            {t(returning ? "pending.signedInAs" : "pending.registeredAs")}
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
