"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { api } from "@/lib/api";
import { supabase } from "@/lib/supabase";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { Logo } from "@/components/brand/logo";
import { AlreadySignedIn, useSignedInUser } from "@/components/auth/already-signed-in";
import { GraduationCap, BookOpen, AlertCircle } from "lucide-react";

type Mode = "pick" | "student" | "teacher";

export default function LoginPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const justRegistered = searchParams.get("registered") === "1";
  const setAuth = useAuthStore((s) => s.setAuth);
  // Someone is already signed in in this browser (any tab): offer to carry
  // on or sign out first, instead of silently switching every tab. The ref
  // keeps that screen from flashing after a sign-in made on this page.
  const signedIn = useSignedInUser();
  const signingIn = useRef(false);
  const t = useT();

  const [mode, setMode] = useState<Mode>(
    justRegistered ? "student" : "pick"
  );
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [authErrorOpen, setAuthErrorOpen] = useState(false);

  // Recovery / magic-link landing forwarder.
  // Supabase normalizes redirect_to back to Site URL (the bare host) even when
  // the requested path is in the allow list, so the verify response lands on
  // "/" with auth tokens in the URL hash. Middleware then redirects unauth'd
  // visitors to /login, dragging the hash with them. We catch the hash here
  // and bounce to /auth/callback which knows how to consume it.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    if (hash && hash.includes("access_token=") && hash.includes("type=")) {
      router.replace(`/auth/callback${hash}`);
    }
  }, [router]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);

    try {
      const data = await api.post<{
        access_token: string;
        refresh_token: string;
        user: {
          id: string;
          email: string;
          role: "teacher" | "student";
          full_name: string;
          status?: "pending" | "approved" | "rejected";
        };
      }>("/auth/login", { email, password });

      if (mode === "student" && data.user.role !== "student") {
        setError(t("login.wrongRoleStudent"));
        setLoading(false);
        return;
      }
      if (mode === "teacher" && data.user.role !== "teacher") {
        setError(t("login.wrongRoleTeacher"));
        setLoading(false);
        return;
      }

      // Activate Supabase session so the client auto-refreshes the JWT
      await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });

      signingIn.current = true;
      setAuth(data.user, data.access_token);

      // Pending users go to the waiting room. Status defaults to 'approved'
      // for older sessions where the server didn't return a status field.
      if (data.user.status === "pending") {
        router.push("/auth/pending");
        return;
      }

      router.push(
        data.user.role === "teacher"
          ? "/teacher/dashboard"
          : "/student/map"
      );
    } catch (err: any) {
      const msg = (err?.message ?? "").toString().toLowerCase();
      const isCredsError =
        msg.includes("invalid credentials") ||
        msg.includes("invalid login") ||
        msg.includes("401");
      const isRejected = msg.includes("account access denied");
      if (isRejected) {
        setError(t("login.rejected"));
      } else if (isCredsError) {
        setAuthErrorOpen(true);
      } else {
        setError(err.message ?? t("error.loginFailed"));
      }
    } finally {
      setLoading(false);
    }
  }

  function dismissAuthError() {
    setAuthErrorOpen(false);
    setError("");
    setPassword("");
    setMode("pick");
  }

  const authErrorModal = authErrorOpen ? (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4 backdrop-blur-[2px]"
      onClick={dismissAuthError}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-sm rounded-tile bg-white p-6 text-center shadow-lift"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-red-50">
          <AlertCircle size={28} className="text-status-red-ink" />
        </div>
        <h2 className="mb-2 text-xl font-bold text-ink">
          {t("login.wrongPasswordTitle")}
        </h2>
        <p className="mb-6 text-base text-ink-2">
          {t("login.wrongPasswordBody")}
        </p>
        <button
          onClick={dismissAuthError}
          autoFocus
          className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] disabled:opacity-50 motion-reduce:transform-none"
        >
          {t("login.backToMenu")}
        </button>
      </div>
    </div>
  ) : null;

  // ── Role picker screen ──
  if (signedIn && !signingIn.current) {
    return <AlreadySignedIn name={signedIn.full_name} />;
  }

  if (mode === "pick") {
    return (
      <>
      {authErrorModal}
      <div className="relative">
        <div className="fixed start-4 top-4 z-10">
          <LanguageToggle />
        </div>
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo size={56} className="mb-4" />
          <h1 className="text-[34px] font-bold leading-tight text-ink sm:text-5xl">{t("login.title")}</h1>
          <p className="mt-1 text-base text-ink-2">{t("login.welcome")}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <button
            onClick={() => setMode("student")}
            className="group flex min-h-[88px] w-full items-center gap-4 rounded-tile bg-white p-5 shadow-hair sm:min-h-[200px] sm:flex-col sm:items-start sm:justify-between transition-[transform,box-shadow,background-color] duration-150 ease-soft hover:-translate-y-0.5 hover:shadow-lift hover:ring-brand-300 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
          >
            <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-brand-50 transition-colors group-hover:bg-brand-100">
              <GraduationCap size={24} className="text-brand-600" />
            </div>
            <div className="text-start">
              <p className="text-lg font-semibold text-ink">{t("login.imStudent")}</p>
              <p className="text-[13px] text-ink-3">{t("login.studentSubtext")}</p>
            </div>
          </button>

          <button
            onClick={() => setMode("teacher")}
            className="group flex min-h-[88px] w-full items-center gap-4 rounded-tile bg-white p-5 shadow-hair sm:min-h-[200px] sm:flex-col sm:items-start sm:justify-between transition-[transform,box-shadow,background-color] duration-150 ease-soft hover:-translate-y-0.5 hover:shadow-lift hover:ring-brand-300 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
          >
            <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-xl bg-brand-50 transition-colors group-hover:bg-brand-100">
              <BookOpen size={24} className="text-brand-600" />
            </div>
            <div className="text-start">
              <p className="text-lg font-semibold text-ink">{t("login.imTeacher")}</p>
              <p className="text-[13px] text-ink-3">{t("login.teacherSubtext")}</p>
            </div>
          </button>
        </div>
      </div>
      </>
    );
  }

  // ── Login form (student or teacher) ──
  return (
    <>
    {authErrorModal}
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6 motion-safe:animate-rise">
      <div className="absolute end-4 top-4">
        <LanguageToggle />
      </div>
      <div className="mb-6 flex flex-col items-center text-center">
        <Logo size={44} className="mb-3" />
        <h1 className="text-[34px] font-bold leading-tight text-ink">{t("login.title")}</h1>
        <p className="mt-1 text-base text-ink-2">
          {mode === "student" ? t("login.studentSignIn") : t("login.teacherSignIn")}
        </p>
      </div>

      {justRegistered && (
        <div className="mb-4 rounded-tile-sm bg-green-50 px-4 py-3 text-[15px] font-medium text-status-green-ink">
          {t("login.registered")}
        </div>
      )}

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
          />
        </div>

        <div>
          <label className="mb-1.5 block text-[13px] font-semibold text-ink-2">
            {t("common.password")}
          </label>
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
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
          {loading ? t("login.signingIn") : t("login.signIn")}
        </button>
      </form>

      <div className="mt-6 space-y-2 text-center">
        <p className="text-[15px]">
          <Link href="/forgot-password" className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline">
            {t("login.forgotPassword")}
          </Link>
        </p>
        {mode === "student" && (
          <p className="text-[15px] text-ink-2">
            <Link
              href="/register?role=student"
              className="inline-flex min-h-11 items-center font-medium text-brand-700 hover:underline"
            >
              {t("login.noAccount")}
            </Link>
          </p>
        )}
        <button
          onClick={() => {
            setMode("pick");
            setError("");
            setEmail("");
            setPassword("");
          }}
          className="inline-flex min-h-11 items-center text-[15px] text-ink-2 hover:text-brand-700"
        >
          &larr; {t("login.backToRoles")}
        </button>
      </div>
    </div>
    </>
  );
}
