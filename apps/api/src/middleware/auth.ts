import type { Context, Next } from "hono";
import { getCookie } from "hono/cookie";
import { createClient } from "@supabase/supabase-js";
import { eq } from "drizzle-orm";
import { db } from "../db/client.js";
import { profiles } from "../db/schema.js";
import { audit } from "../lib/audit.js";
import { applyInactivityGate } from "../lib/inactivity.js";

declare module "hono" {
  interface ContextVariableMap {
    userId: string;
    userRole: "teacher" | "student";
    userStatus: "pending" | "approved" | "rejected";
  }
}

/**
 * Routes that an authenticated user is allowed to hit even when their
 * profile is in 'pending' state. Keeps the surface area small: the user
 * can ONLY check their own status, log out, and (when locked by the teacher)
 * ask to join a course — nothing else.
 */
const PENDING_ALLOWED_PATHS = new Set<string>([
  "/auth/me",
  "/auth/logout",
  // A student locked by hand may ask to join a course from the pending page.
  // The route itself checks that the account really is locked.
  "/auth/course-request",
]);

export async function authMiddleware(c: Context, next: Next) {
  // Try Bearer header first, then fall back to HttpOnly cookie
  const authHeader = c.req.header("Authorization");
  let token: string | undefined;

  if (authHeader?.startsWith("Bearer ")) {
    token = authHeader.slice(7);
  } else {
    token = getCookie(c, "studiq-token");
  }

  if (!token) {
    return c.json({ error: "Missing or invalid authorization" }, 401);
  }

  const supabase = createClient(
    process.env["SUPABASE_URL"]!,
    process.env["SUPABASE_ANON_KEY"]!,
    { global: { headers: { Authorization: `Bearer ${token}` } } }
  );

  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token);

  if (error || !user) {
    console.warn(`[AUTH] Invalid/expired token on ${c.req.method} ${c.req.path}`);
    return c.json({ error: "Invalid or expired token" }, 401);
  }

  // Status gate — protects the entire API surface from unapproved accounts.
  // We always read the profile so a freshly-approved user picks up access
  // immediately on their next request, without re-issuing tokens.
  const [profile] = await db
    .select({
      id: profiles.id,
      role: profiles.role,
      status: profiles.status,
      last_seen_at: profiles.last_seen_at,
      full_name: profiles.full_name,
      email: profiles.email,
      lock_reason: profiles.lock_reason,
      reapproval_requested_at: profiles.reapproval_requested_at,
    })
    .from(profiles)
    .where(eq(profiles.id, user.id))
    .limit(1);

  // No profile row means the registration trip was incomplete — refuse safely.
  if (!profile) {
    return c.json({ error: "Profile not found" }, 403);
  }

  // A student back after a long break goes to 'pending' here, even when a
  // saved session means they never went through the login form.
  const status = await applyInactivityGate(profile);

  if (status === "rejected") {
    return c.json({ error: "Account access denied", status: "rejected" }, 403);
  }

  // In production the API is mounted under /api inside Next.js
  // (apps/web/src/app/api/[...path]/route.ts), and c.req.path includes that
  // prefix; run standalone it has none. Compare without it, or a pending
  // user could never reach /auth/me to learn they were approved.
  const path = c.req.path.startsWith("/api/") ? c.req.path.slice(4) : c.req.path;
  if (status === "pending" && !PENDING_ALLOWED_PATHS.has(path)) {
    return c.json({ error: "Account pending approval", status: "pending" }, 403);
  }

  // The role comes from our own profiles table, which only the server can
  // write (migration 037 revoked browser writes). Never from Supabase's
  // user_metadata: any signed-in user can change that with
  // supabase.auth.updateUser(), which would let a student act as a teacher.
  c.set("userId", user.id);
  c.set("userRole", profile.role);
  c.set("userStatus", status);

  await next();
}

export function requireRole(role: "teacher" | "student") {
  return async (c: Context, next: Next) => {
    if (c.get("userRole") !== role) {
      await audit(c, {
        event: "authz.forbidden",
        detail: { required_role: role, actual_role: c.get("userRole") },
      });
      return c.json({ error: "Forbidden: insufficient role" }, 403);
    }
    await next();
  };
}
