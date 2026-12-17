/**
 * One browser, one signed-in user.
 *
 * Every tab of the site shares the same login storage (localStorage and the
 * cookies), as on any website. So when someone signs in as another user, or
 * signs out, in one tab, the other open tabs are suddenly running with a
 * different session than the one on their screen: they kept showing the old
 * user while their requests already went out as the new one.
 *
 * These helpers let a tab notice that and follow: it reloads as whoever is
 * signed in now (or goes to /login after a sign-out) and shows a short
 * notice explaining why. Nothing here talks to the server.
 */
import { useAuthStore } from "@/store/auth";

/** The key zustand persists the auth store under (see store/auth.ts). */
export const AUTH_STORAGE_KEY = "studiq-auth-storage";
const NOTICE_KEY = "studiq-session-notice";
const FOLLOWED_KEY = "studiq-session-followed";
/**
 * A tab never reloads twice toward the SAME user within this window, so it
 * can't loop. A different target (sign out, then sign in as someone else a
 * second later) is always followed.
 */
const FOLLOW_COOLDOWN_MS = 5000;

interface StoredUser {
  id: string;
  full_name?: string;
}

/** The user every tab shares right now: what the last sign-in/out wrote. */
export function sharedUser(): StoredUser | null {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    return (JSON.parse(raw ?? "null")?.state?.user as StoredUser | null) ?? null;
  } catch {
    return null;
  }
}

/** The user id inside a JWT ("sub"). Not verified: only for this comparison. */
export function tokenUserId(token: string | null): string | null {
  if (!token) return null;
  try {
    const payload = token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/");
    return (JSON.parse(atob(payload)) as { sub?: string }).sub ?? null;
  } catch {
    return null;
  }
}

/** True when the user this tab shows is no longer the one signed in. */
export function isStale(): boolean {
  const mine = useAuthStore.getState().user?.id ?? null;
  const shared = sharedUser()?.id ?? null;
  return mine !== shared;
}

let following = false;

/**
 * Drop this tab's stale state and reload as whoever is signed in now.
 * Returns false when it did not reload (already reloading, or it just did).
 */
export function followSessionChange(): boolean {
  if (following || typeof window === "undefined") return following;
  const now = sharedUser();
  const target = now?.id ?? "signed-out";
  try {
    const last = JSON.parse(sessionStorage.getItem(FOLLOWED_KEY) ?? "null") as { target: string; at: number } | null;
    if (last && last.target === target && Date.now() - last.at < FOLLOW_COOLDOWN_MS) return false;
  } catch {
    // unreadable marker: treat as none
  }

  following = true;
  sessionStorage.setItem(FOLLOWED_KEY, JSON.stringify({ target, at: Date.now() }));
  sessionStorage.setItem(
    NOTICE_KEY,
    JSON.stringify(now ? { kind: "switched", name: now.full_name ?? "" } : { kind: "signed_out" })
  );
  // "/" lets the page router send the new user to their own home (or a
  // pending one to the waiting page). replace: Back shouldn't lead to the
  // stale page.
  window.location.replace(now ? "/" : "/login");
  return true;
}

/** The notice left by followSessionChange, read once after the reload. */
export function takeSessionNotice(): { kind: "switched"; name: string } | { kind: "signed_out" } | null {
  try {
    const raw = sessionStorage.getItem(NOTICE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(NOTICE_KEY);
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
