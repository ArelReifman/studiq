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

function TokenRefreshWatcher() {
  const setAuth = useAuthStore((s) => s.setAuth);
  const user = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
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
      {children}
    </QueryClientProvider>
  );
}
