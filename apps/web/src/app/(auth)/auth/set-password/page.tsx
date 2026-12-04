"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { Logo } from "@/components/brand/logo";

export default function SetPasswordPage() {
  const router = useRouter();
  const { user } = useAuthStore();
  const t = useT();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    if (password.length < 8) {
      setError(t("register.password8"));
      return;
    }

    if (password !== confirm) {
      setError(t("setPassword.mismatch"));
      return;
    }

    setLoading(true);
    try {
      const { error: updateError } = await supabase.auth.updateUser({
        password,
      });

      if (updateError) {
        setError(updateError.message);
        setLoading(false);
        return;
      }

      // After password reset, redirect to the appropriate dashboard
      if (user?.role === "student") {
        router.replace("/student/map");
      } else if (user?.role === "teacher") {
        router.replace("/teacher/dashboard");
      } else {
        // Recovery flow without user context — send to login
        router.replace("/login");
      }
    } catch (e: any) {
      setError(e.message ?? t("error.passwordUpdate"));
      setLoading(false);
    }
  }

  return (
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6">
      <div className="mb-6 flex flex-col items-center text-center">
        <Logo size={44} className="mb-3" />
        <h1 className="text-[28px] font-bold leading-tight text-ink">
          {t("setPassword.title")}
        </h1>
        <p className="mt-1 text-[15px] text-ink-2">
          {t("setPassword.subtitle")}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("setPassword.newPassword")}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={8}
            className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("setPassword.confirm")}
          </label>
          <input
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            required
            className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
          />
        </div>

        {error && (
          <p className="rounded-tile-sm bg-red-50 px-4 py-3 text-[15px] font-medium text-status-red-ink">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
        >
          {loading ? t("setPassword.saving") : t("setPassword.save")}
        </button>
      </form>
    </div>
  );
}
