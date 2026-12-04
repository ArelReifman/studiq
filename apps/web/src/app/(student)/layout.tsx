"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, Suspense } from "react";
import { useAuthStore } from "@/store/auth";
import { logout } from "@/lib/logout";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { cn } from "@/lib/utils";
import { BookOpen, BarChart2, CalendarDays, Map, LogOut, UserCog } from "lucide-react";
import { useRealtimeSync } from "@/hooks/use-realtime-sync";
import { Logo } from "@/components/brand/logo";
import { CourseSelector } from "@/components/student/course-selector";
import { AppShell } from "@/components/shell/app-shell";

export default function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const qc = useQueryClient();
  const { user } = useAuthStore();
  const t = useT();
  useRealtimeSync();
  const [drawerOpen, setDrawerOpen] = useState(false);

  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  // History is rendered inline on the dashboard now — no separate nav entry.
  // The learning map comes first: it is the student's home (middleware sends
  // every sign-in there). Only the order changed; links and labels are as before.
  const nav = [
    { href: "/student/map", label: t("map.title"), shortLabel: t("nav.short.map"), icon: Map },
    { href: "/student/dashboard", label: t("student.myLesson"), shortLabel: t("nav.short.practice"), icon: BookOpen },
    { href: "/student/book", label: t("student.bookLesson"), shortLabel: t("nav.short.book"), icon: CalendarDays },
    { href: "/student/reports", label: t("student.progress"), icon: BarChart2 },
    { href: "/student/profile", label: t("profile.navLabel"), shortLabel: t("nav.short.profile"), icon: UserCog },
  ];

  function handleLogout() {
    void logout(qc);
  }

  const sidebarContent = (
    <>
      <div className="border-b border-hair px-6 py-5 text-start">
        <Link
          href="/student/map"
          aria-label="Studiq"
          className="flex min-h-11 w-fit items-center transition-opacity hover:opacity-90"
        >
          <Logo size={28} withWordmark />
        </Link>
        <p className="mt-2 text-[15px] font-medium text-ink">{user?.full_name}</p>
      </div>

      {/* CourseSelector uses useSearchParams internally; Suspense keeps the
          build happy without wrapping the whole layout. Hidden on the
          self-practice dashboard, which has its own in-page course tabs. */}
      {pathname !== "/student/dashboard" && (
        <Suspense fallback={null}>
          <CourseSelector />
        </Suspense>
      )}

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {nav.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-[15px] transition-colors",
              pathname === href
                ? "bg-brand-50 text-brand-700 font-medium"
                : "text-ink-2 hover:bg-fill hover:text-ink"
            )}
          >
            <Icon size={16} />
            {label}
          </Link>
        ))}
      </nav>

      <div className="space-y-1 border-t border-hair px-3 py-4">
        <LanguageToggle className="w-full justify-center" />
        <button
          onClick={handleLogout}
          className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-[15px] text-ink-2 transition-colors hover:bg-fill hover:text-ink"
        >
          <LogOut size={16} />
          {t("common.signOut")}
        </button>
      </div>
    </>
  );

  return (
    <AppShell
      homeHref="/student/map"
      nav={nav}
      isActive={(href) => pathname === href}
      bottomHrefs={nav.map((n) => n.href)}
      topEnd={
        <>
          {/* Hidden on the self-practice dashboard, which has its own
              in-page course tabs. */}
          {pathname !== "/student/dashboard" && (
            <Suspense fallback={null}>
              <CourseSelector compact />
            </Suspense>
          )}
          <LanguageToggle className="h-9" />
          <button
            type="button"
            onClick={handleLogout}
            title={t("common.signOut")}
            aria-label={t("common.signOut")}
            className="flex h-9 w-9 items-center justify-center rounded-full text-ink-2 transition-colors hover:bg-black/5 hover:text-ink"
          >
            <LogOut size={17} />
          </button>
        </>
      }
      userInitial={user?.full_name?.trim().charAt(0) ?? ""}
      userTitle={user?.full_name ?? ""}
      drawerContent={sidebarContent}
      drawerOpen={drawerOpen}
      onOpenDrawer={() => setDrawerOpen(true)}
      onCloseDrawer={() => setDrawerOpen(false)}
      openMenuLabel={t("nav.openMenu")}
      closeMenuLabel={t("nav.closeMenu")}
      contentClassName={cn(
        "mx-auto px-4 sm:px-6 py-6 md:py-8 w-full",
        // Map page gets a wider, taller stage so its grid fills the viewport.
        // Other student pages stay at the default reading width.
        pathname.includes("/map")
          ? "max-w-[100rem] flex-1 flex flex-col min-h-0"
          : "max-w-4xl"
      )}
    >
      {children}
    </AppShell>
  );
}
