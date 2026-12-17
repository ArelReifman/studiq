"use client";

import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { api } from "@/lib/api";
import { notifyChange } from "@/lib/change-signal";
import { useAuthStore } from "@/store/auth";
import { useT } from "@/i18n";
import {
  AUTH_STORAGE_KEY,
  followSessionChange,
  isStale,
  takeSessionNotice,
} from "@/lib/session-sync";

function TokenRefreshWatcher() {
  const setAuth = useAuthStore((s) => s.setAuth);
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        // A refresh or sign-in for ANOTHER user reached this tab (all tabs
        // share one Supabase session). Never store that token under this
        // tab's user: that would write a mixed user/token pair every tab
        // shares. Follow the change instead.
        if (
          (event === "TOKEN_REFRESHED" || event === "SIGNED_IN") &&
          session &&
          user &&
          session.user.id !== user.id
        ) {
          followSessionChange();
          return;
        }
        if (event === "TOKEN_REFRESHED" && session && user) {
          // Supabase silently refreshed the JWT — update our api client
          api.setToken(session.access_token);
          setAuth(user, session.access_token);
        }
        if (event === "SIGNED_OUT") {
          useAuthStore.getState().clearAuth();
          // Drop the signed-out user's data. A still-mounted page may refetch
          // without a token; that 401 sends it to /login (see api.ts).
          queryClient.clear();
        }
      }
    );

    return () => subscription.unsubscribe();
  }, [setAuth, user, queryClient]);

  return null;
}

/**
 * Keeps this tab on the user who is signed in now. All tabs share one login,
 * so a sign-in as someone else, or a sign-out, in another tab must reach
 * this one too (lib/session-sync.ts). Checked when the shared auth storage
 * changes, and again when the tab comes back into view, in case an event
 * was missed while it was in the background.
 */
function SessionSync() {
  useEffect(() => {
    const check = () => {
      if (isStale()) followSessionChange();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === AUTH_STORAGE_KEY) check();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}

/** After following a change from another tab, say why the page changed. */
function SessionNotice() {
  const t = useT();
  const [notice, setNotice] = useState<ReturnType<typeof takeSessionNotice>>(null);

  useEffect(() => {
    const n = takeSessionNotice();
    if (!n) return;
    setNotice(n);
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, []);

  if (!notice) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex justify-center px-4">
      <div
        role="status"
        data-session-notice
        className="pointer-events-auto flex max-w-md items-center gap-3 rounded-tile-sm bg-ink px-4 py-3 text-[15px] text-white shadow-lift"
      >
        <span className="min-w-0 break-words">
          {notice.kind === "switched"
            ? t("session.switchedNotice", { name: notice.name })
            : t("session.signedOutNotice")}
        </span>
        <button
          type="button"
          onClick={() => setNotice(null)}
          aria-label={t("common.close")}
          className="-me-1 flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full text-white/80 hover:bg-white/10 hover:text-white"
        >
          ×
        </button>
      </div>
    </div>
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // After any successful teacher write, tell whoever it affects (see
        // `meta.notify` on the mutation; unannotated → all of the teacher's
        // students) and the teacher's other tabs to refetch. notifyChange()
        // never throws and returns nothing, so it can't turn a successful
        // mutation into a failed one. No-op for students.
        mutationCache: new MutationCache({
          onSuccess: (_data, _vars, _onMutateResult, mutation) => {
            const notify = mutation.options.meta?.notify;
            if (notify === "manual") return;
            notifyChange(notify ?? "all");
          },
        }),
        defaultOptions: {
          queries: {
            // Realtime subscriptions invalidate the cache when data
            // actually changes, so we can stay "fresh" for much longer
            // than 30s without stale UI. The trade-off is that pages
            // navigated within the staleTime window show cached data
            // instantly — no loading spinner, no flash. That's the
            // single biggest perceived-speed win on this app.
            staleTime: 5 * 60_000, // 5 minutes
            gcTime: 30 * 60_000, // keep unused data 30 min
            retry: 1,
            // Don't refetch every time the user tabs back in — Realtime
            // is already telling us about changes, and the focus refetch
            // was causing visible loading flashes for nothing.
            refetchOnWindowFocus: false,
            refetchOnReconnect: true,
            // Refetch on mount only if the query is stale: invalidated, or
            // older than staleTime. Must stay `true` — with `false` a query
            // invalidated while its page was closed is never refetched.
            // Cached data still renders immediately; the refetch runs in the
            // background without flipping isLoading.
            refetchOnMount: true,
          },
          mutations: {
            retry: 0,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <TokenRefreshWatcher />
      <SessionSync />
      <SessionNotice />
      {children}
    </QueryClientProvider>
  );
}
