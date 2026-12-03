"use client";

import { useLocaleStore, useT } from "@/i18n";
import { useRouter } from "next/navigation";
import { Globe } from "lucide-react";

export function LanguageToggle({ className }: { className?: string }) {
  const { locale, setLocale } = useLocaleStore();
  const t = useT();
  const router = useRouter();

  function toggle() {
    const next = locale === "he" ? "en" : "he";
    setLocale(next);
    router.refresh();
  }

  // The tooltip describes the action in the *current* language so the user
  // reads it before the switch. The button label shows the *target* language
  // abbreviation ("EN" / "עב") — that's the convention for language toggles
  // and is intentional, not a translation gap.
  const title =
    locale === "he" ? t("ui.switchToEnglish") : t("ui.switchToHebrew");
  const targetLabel = locale === "he" ? "EN" : "עב";

  return (
    <button
      onClick={toggle}
      className={`flex min-h-11 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-ink-2 transition-colors hover:bg-fill hover:text-ink ${className ?? ""}`}
      title={title}
      // WCAG 2.5.3: the accessible name must contain the visible label
      // ("EN" / "עב") so speech-input users can activate it by its label.
      aria-label={`${targetLabel} — ${title}`}
    >
      <Globe size={14} />
      {targetLabel}
    </button>
  );
}
