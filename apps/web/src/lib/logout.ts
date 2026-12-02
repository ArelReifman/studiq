import type { QueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAuthStore } from "@/store/auth";

/**
 * Sign out and land on `to` with nothing of the previous user left in the tab.
 *
 * The React Query cache keeps fetched data for minutes, and many student keys
 * (e.g. ["lessons", "all"]) carry no user id. Without this, the next person to
 * sign in on the same tab could see the previous user's data until it went
 * stale. Clearing the cache alone isn't enough: pages still mounted would
 * refetch without a token. A full page load drops every in-memory state
 * (cache, Realtime channels), the same way the expired-session path in api.ts
 * already does.
 *
 * The server call deletes the httpOnly cookies, so it is awaited before the
 * page unloads (a navigation would abort it), but never for more than 3s.
 */
export async function logout(qc: QueryClient, to = "/login"): Promise<void> {
  await Promise.race([
    api.post("/auth/logout", {}).catch(() => {}),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  useAuthStore.getState().clearAuth();
  qc.clear();
  // replace, not assign: Back shouldn't return to a signed-in page.
  window.location.replace(to);
}
