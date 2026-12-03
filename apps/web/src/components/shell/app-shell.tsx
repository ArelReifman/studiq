"use client";

import Link from "next/link";
import type { LucideIcon } from "lucide-react";
import { MoreHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Logo } from "@/components/brand/logo";

export type ShellNavItem = {
  href: string;
  label: string;
  /** A shorter label for the phone tab bar, where five tabs share 390px. */
  shortLabel?: string;
  icon: LucideIcon;
  badge?: number;
  badgeTone?: "danger" | "warning";
};

// Translucent bars: the page scrolls under them. With reduced transparency
// they turn solid.
const glass =
  "bg-[rgba(245,245,247,0.8)] backdrop-blur-xl backdrop-saturate-150 [@media(prefers-reduced-transparency:reduce)]:bg-canvas [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none";

function Badge({ n, tone }: { n?: number; tone?: "danger" | "warning" }) {
  if (!n || n <= 0) return null;
  return (
    <span
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-[13px] font-semibold leading-none",
        tone === "danger" ? "bg-[#d70015] text-white" : "bg-amber-500 text-ink"
      )}
    >
      {n}
    </span>
  );
}

/**
 * The app frame for both roles: a translucent top bar with pill tabs on
 * desktop and tablet, and a bottom tab bar on the phone. Purely
 * presentational: every link, badge, handler and query comes from the
 * layout that renders it.
 */
export function AppShell({
  homeHref,
  nav,
  isActive,
  bottomHrefs,
  moreLabel,
  topEnd,
  userInitial,
  userTitle,
  drawerContent,
  drawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  openMenuLabel,
  closeMenuLabel,
  contentClassName,
  children,
}: {
  homeHref: string;
  nav: ShellNavItem[];
  isActive: (href: string) => boolean;
  /** The nav items shown in the phone tab bar, in order. */
  bottomHrefs: string[];
  /** When set, the phone tab bar ends with a "more" tab that opens the drawer. */
  moreLabel?: string;
  /** Extra controls at the end of the desktop top bar (course picker, language, sign out). */
  topEnd: React.ReactNode;
  userInitial: string;
  userTitle: string;
  /** Everything secondary on the phone: full nav, course, language, sign out. */
  drawerContent: React.ReactNode;
  drawerOpen: boolean;
  onOpenDrawer: () => void;
  onCloseDrawer: () => void;
  openMenuLabel: string;
  closeMenuLabel: string;
  contentClassName: string;
  children: React.ReactNode;
}) {
  const bottom = bottomHrefs
    .map((href) => nav.find((n) => n.href === href))
    .filter((n): n is ShellNavItem => Boolean(n));
  const moreActive = nav.some((n) => isActive(n.href) && !bottomHrefs.includes(n.href));

  return (
    <div className="flex min-h-dvh flex-col">
      {/* ── Top bar ─────────────────────────────────────────── */}
      <header className={cn("sticky top-0 z-30 border-b border-hair", glass)}>
        <div className="mx-auto flex h-14 max-w-[100rem] items-center gap-3 px-4 md:h-16 md:px-6">
          <Link
            href={homeHref}
            aria-label="Studiq"
            className="shrink-0 rounded-lg transition-opacity hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-600"
          >
            <Logo size={26} withWordmark />
          </Link>

          {/* Pill tabs: tablet and desktop */}
          <nav className="mx-auto hidden min-w-0 items-center gap-0.5 overflow-x-auto rounded-full bg-black/[0.045] p-[3px] [scrollbar-width:none] md:flex">
            {nav.map(({ href, label, shortLabel, badge, badgeTone }) => {
              const active = isActive(href);
              return (
                <Link
                  key={href}
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "inline-flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 text-sm font-medium transition-colors duration-150 ease-soft lg:px-4 lg:text-[15px]",
                    active
                      ? "bg-white text-ink shadow-[0_1px_3px_rgba(0,0,0,0.08)]"
                      : "text-ink-2 hover:text-ink"
                  )}
                >
                  {/* Tablet widths get the short label so the bar never runs
                      past the screen; desktop shows the full one. */}
                  {shortLabel ? (
                    <>
                      <span className="lg:hidden">{shortLabel}</span>
                      <span className="hidden lg:inline">{label}</span>
                    </>
                  ) : (
                    label
                  )}
                  <Badge n={badge} tone={badgeTone} />
                </Link>
              );
            })}
          </nav>

          <div className="ms-auto flex shrink-0 items-center gap-2 md:ms-0">
            <div className="hidden items-center gap-1 md:flex">
              {topEnd}
              <span
                title={userTitle}
                className="ms-1 flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-[13px] font-semibold text-white"
              >
                {userInitial}
              </span>
            </div>
            {/* On the phone the avatar opens the drawer with everything secondary. */}
            <button
              type="button"
              onClick={onOpenDrawer}
              aria-label={openMenuLabel}
              title={userTitle}
              className="flex h-11 w-11 items-center justify-center rounded-full md:hidden"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-600 text-[13px] font-semibold text-white">
                {userInitial}
              </span>
            </button>
          </div>
        </div>
      </header>

      {/* ── Phone drawer (secondary items) ──────────────────── */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm md:hidden"
          onClick={onCloseDrawer}
          aria-hidden="true"
        />
      )}
      <aside
        className={cn(
          "fixed bottom-0 top-0 z-50 flex w-72 flex-col bg-white shadow-hair transition-transform duration-200 ease-soft md:hidden motion-reduce:transition-none",
          "ltr:left-0 rtl:right-0",
          drawerOpen ? "translate-x-0" : "ltr:-translate-x-full rtl:translate-x-full"
        )}
      >
        <button
          type="button"
          onClick={onCloseDrawer}
          className="absolute end-2 top-2 flex h-11 w-11 items-center justify-center rounded-full hover:bg-fill"
          aria-label={closeMenuLabel}
        >
          <X size={20} />
        </button>
        {drawerContent}
      </aside>

      {/* ── Page ────────────────────────────────────────────── */}
      <main className="flex flex-1 flex-col pb-28 md:pb-0">
        <div className={contentClassName}>{children}</div>
      </main>

      {/* ── Phone tab bar ───────────────────────────────────── */}
      <nav
        className={cn(
          "fixed inset-x-0 bottom-0 z-30 flex justify-around border-t border-hair px-1.5 pt-1.5 md:hidden",
          "pb-[max(env(safe-area-inset-bottom),10px)]",
          glass
        )}
      >
        {bottom.map(({ href, label, shortLabel, icon: Icon, badge, badgeTone }) => {
          const active = isActive(href);
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[13px] font-medium",
                active ? "text-brand-700" : "text-ink-3"
              )}
            >
              <Icon size={22} strokeWidth={active ? 2.2 : 1.8} />
              <span className="whitespace-nowrap">{shortLabel ?? label}</span>
              {badge && badge > 0 ? (
                <span className="absolute top-0 start-[calc(50%+4px)]">
                  <Badge n={badge} tone={badgeTone} />
                </span>
              ) : null}
            </Link>
          );
        })}
        {moreLabel && (
          <button
            type="button"
            onClick={onOpenDrawer}
            className={cn(
              "relative flex min-h-12 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-[13px] font-medium",
              moreActive ? "text-brand-700" : "text-ink-3"
            )}
          >
            <MoreHorizontal size={22} />
            <span>{moreLabel}</span>
          </button>
        )}
      </nav>
    </div>
  );
}
