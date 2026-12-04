"use client";

import { useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { useT } from "@/i18n";
import { ArrowLeft, Mail } from "lucide-react";
import { Logo } from "@/components/brand/logo";

export default function ForgotPasswordPage() {
  const t = useT();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      await api.post("/auth/forgot-password", { email });
      setSent(true);
    } catch (err: any) {
      setError(err.message ?? t("error.unexpected"));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6">
      <div className="mb-6 flex flex-col items-center text-center">
        <Logo size={44} className="mb-3" />
        <h1 className="text-[28px] font-bold leading-tight text-ink">
          {t("forgot.title")}
        </h1>
        <p className="mt-1 text-[15px] text-ink-2">
          {t("forgot.subtitle")}
        </p>
      </div>

      {sent ? (
        <div className="text-center space-y-4">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-green-50">
            <Mail size={24} className="text-status-green-ink" />
          </div>
          <p className="text-base text-ink">
            {t("forgot.sent")}
          </p>
          <p className="text-[13px] text-ink-3">
            {t("forgot.checkSpam")}
          </p>
          <Link
            href="/login"
            className="mt-4 inline-flex min-h-11 items-center gap-1 text-[15px] font-medium text-brand-700 hover:underline"
          >
            <ArrowLeft size={14} className="rtl:rotate-180" />
            {t("forgot.backToLogin")}
          </Link>
        </div>
      ) : (
        <>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
                {t("common.email")}
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="min-h-11 w-full rounded-field border-0 bg-fill px-4 text-base text-ink placeholder:text-ink-3 focus:outline-none focus:ring-2 focus:ring-brand-500"
                placeholder={t("forgot.emailPlaceholder")}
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
              {loading ? t("forgot.sending") : t("forgot.sendLink")}
            </button>
          </form>

          <div className="mt-6 text-center">
            <Link
              href="/login"
              className="inline-flex min-h-11 items-center gap-1 text-[15px] text-ink-2 hover:text-brand-700"
            >
              <ArrowLeft size={12} className="rtl:rotate-180" />
              {t("forgot.backToLogin")}
            </Link>
          </div>
        </>
      )}
    </div>
  );
}
