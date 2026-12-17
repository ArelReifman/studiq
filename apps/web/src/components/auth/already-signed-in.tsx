"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { UserRound } from "lucide-react";
import { useAuthStore } from "@/store/auth";
import { logout } from "@/lib/logout";
import { useT } from "@/i18n";
import { Logo } from "@/components/brand/logo";

/**
 * The login and register pages show this instead of their form when this
 * browser already has someone signed in. All tabs share one login, so
 * signing in as another user here would silently switch every other open
 * tab too. The choice is explicit: carry on as that user, or sign out first.
 *
 * Returns null until mounted: the signed-in user lives in localStorage, which
 * the server render can't see, so rendering it right away would mismatch.
 */
export function useSignedInUser() {
  const user = useAuthStore((s) => s.user);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return mounted ? user : null;
}

export function AlreadySignedIn({ name }: { name: string }) {
  const t = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);

  return (
    <div className="relative rounded-tile bg-white p-8 shadow-lift ring-1 ring-hair max-sm:p-6 text-center" data-already-signed-in>
      <div className="mb-6 flex justify-center">
        <Logo size={40} withWordmark />
      </div>
      <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-brand-50">
        <UserRound size={28} className="text-brand-600" />
      </div>
      <h1 className="mb-2 break-words text-xl font-bold text-ink">{t("login.alreadyTitle", { name })}</h1>
      <p className="mb-6 text-base leading-relaxed text-ink-2">{t("login.alreadyHint")}</p>

      <button
        type="button"
        // "/" lets the page router send them to their own home.
        onClick={() => router.push("/")}
        className="mb-2 inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand-600 px-6 text-base font-medium text-white transition-[transform,background-color] duration-150 ease-soft hover:bg-brand-700 active:translate-y-px active:scale-[.985] motion-reduce:transform-none"
      >
        <span className="min-w-0 break-words">{t("login.continueAs", { name })}</span>
      </button>
      <button
        type="button"
        disabled={leaving}
        onClick={() => {
          setLeaving(true);
          // Back to this same page, now signed out, so the form shows.
          void logout(qc, window.location.pathname + window.location.search);
        }}
        className="flex min-h-11 w-full items-center justify-center rounded-full text-[15px] font-medium text-ink-2 transition-colors hover:bg-fill hover:text-ink disabled:opacity-60"
      >
        {t("login.switchUser")}
      </button>
    </div>
  );
}
