"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuthStore } from "@/store/auth";
import { api } from "@/lib/api";
import { logout } from "@/lib/logout";
import { useT } from "@/i18n";
import { LanguageToggle } from "@/components/ui/language-toggle";
import { cn } from "@/lib/utils";
import { LayoutDashboard, CalendarClock, LogOut, BookOpen, UserCheck, Users, BarChart2, Inbox } from "lucide-react";
import { useRealtimeSync } from "@/hooks/use-realtime-sync";
import { Logo } from "@/components/brand/logo";
import { AppShell } from "@/components/shell/app-shell";

export default function TeacherLayout({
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

  // Sum of unreviewed difficulties across all students. Reuses the same
  // ["students"] query the dashboard fetches, so React Query dedupes — no
  // extra HTTP cost when navigating between dashboard and other pages.
  const { data: students = [] } = useQuery<
    { id: string; unreviewed_difficulties: number }[]
  >({
    queryKey: ["students"],
    queryFn: () => api.get("/students"),
  });
  const dashboardBadge = students.reduce(
    (sum, s) => sum + (s.unreviewed_difficulties ?? 0),
    0
  );

  // Close drawer on route change
  useEffect(() => {
    setDrawerOpen(false);
  }, [pathname]);

  // Pending approvals badge — sums registration requests + booking requests.
  // Backed by React Query so realtime invalidations on `lesson_bookings` and
  // `profiles` (see use-realtime-sync.ts) refresh the count live, without
  // waiting for the teacher to navigate to a new route.
  const { data: approvalsCount } = useQuery<{
    registrations: number;
    bookings: number;
    total: number;
  }>({
    queryKey: ["approvals-count"],
    queryFn: async () => {
      const [reg, book] = await Promise.all([
        api
          .get<{ count: number }>("/approvals/count")
          .catch(() => ({ count: 0 })),
        api
          .get<{ count: number }>("/bookings/requests/count")
          .catch(() => ({ count: 0 })),
      ]);
      return {
        registrations: reg.count,
        bookings: book.count,
        total: reg.count + book.count,
      };
    },
  });
  const pendingCount = approvalsCount?.total ?? 0;

  // Lessons shared from the iPad that wait for approval (the inbox page).
  const { data: inboxItems } = useQuery<unknown[]>({
    queryKey: ["inbox"],
    queryFn: () => api.get<unknown[]>("/inbox"),
    refetchOnWindowFocus: true,
  });
  const inboxCount = inboxItems?.length ?? 0;

  const nav = [
    {
      href: "/teacher/dashboard",
      label: t("teacher.dashboard"),
      icon: LayoutDashboard,
      badge: dashboardBadge,
      badgeTone: "danger" as const,
    },
    { href: "/teacher/approvals", label: t("approvals.navLabel"), icon: UserCheck, badge: pendingCount },
    { href: "/teacher/inbox", label: t("inbox.navLabel"), icon: Inbox, badge: inboxCount },
    { href: "/teacher/students", label: t("teacher.students"), icon: Users },
    { href: "/teacher/courses", label: t("teacher.courses"), icon: BookOpen },
    { href: "/teacher/schedule", label: t("teacher.schedule"), icon: CalendarClock },
    { href: "/teacher/analytics", label: t("teacher.analytics"), icon: BarChart2 },
  ];

  function handleLogout() {
    void logout(qc);
  }

  // The phone tab bar holds these four; the drawer lists only the rest
  // (courses, analytics) so nothing appears twice on a phone.
  const bottomHrefs = [
    "/teacher/dashboard",
    "/teacher/approvals",
    "/teacher/students",
    "/teacher/schedule",
  ];

  const sidebarContent = (
    <>
      <div className="border-b border-hair px-6 py-5 text-start">
        <Link
          href="/teacher/dashboard"
          aria-label="Studiq"
          className="flex min-h-11 w-fit items-center transition-opacity hover:opacity-90"
        >
          <Logo size={28} withWordmark />
        </Link>
        <p className="mt-2 text-[15px] font-medium text-ink">{user?.full_name}</p>
        <span className="block text-[13px] font-medium text-brand-700">
          {t("teacher.role")}
        </span>
      </div>

      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {nav.filter((n) => !bottomHrefs.includes(n.href)).map(({ href, label, icon: Icon, badge, badgeTone }) => (
          <Link
            key={href}
            href={href}
            className={cn(
              "flex min-h-11 items-center gap-3 rounded-xl px-3 py-2 text-[15px] transition-colors",
              pathname.startsWith(href)
                ? "bg-brand-50 text-brand-700 font-medium"
                : "text-ink-2 hover:bg-fill hover:text-ink"
            )}
          >
            <Icon size={16} />
            <span className="flex-1">{label}</span>
            {badge && badge > 0 ? (
              <span
                className={cn(
                  "inline-flex items-center justify-center min-w-5 h-5 px-1.5 text-[10px] font-bold rounded-full text-white",
                  badgeTone === "danger" ? "bg-red-500" : "bg-amber-500"
                )}
              >
                {badge}
              </span>
            ) : null}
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

  // Phone tab bar: the four daily destinations; courses and activity sit
  // behind "more" (the drawer), next to language and sign out.
  return (
    <AppShell
      homeHref="/teacher/dashboard"
      nav={nav}
      isActive={(href) => pathname.startsWith(href)}
      bottomHrefs={bottomHrefs}
      moreLabel={t("nav.more")}
      topEnd={
        <>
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
        // The learning map needs nearly full screen width AND height — its
        // cards should sit side-by-side and the panel below fill what's
        // left. Other pages keep the readable 5xl width and natural flow.
        pathname.includes("/map")
          ? "max-w-[100rem] flex-1 flex flex-col min-h-0"
          : "max-w-5xl"
      )}
    >
      {children}
    </AppShell>
  );
}
