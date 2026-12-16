import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq, and, isNull, isNotNull } from "drizzle-orm";
import { createClient } from "@supabase/supabase-js";
import { setCookie, deleteCookie } from "hono/cookie";
import { db } from "../db/client.js";
import {
  profiles,
  students,
  studentInvites,
  studentAiProfiles,
  courses,
  studentCourses,
} from "../db/schema.js";
import { authMiddleware } from "../middleware/auth.js";
import { notifyTelegram, notifyTelegramAsync, escapeTelegramHtml } from "../lib/notify.js";
import { audit } from "../lib/audit.js";
import { logActivity } from "../lib/activity-log.js";
import { applyInactivityGate } from "../lib/inactivity.js";
import type { Context } from "hono";

/** Set HttpOnly auth cookie + non-HttpOnly user-info cookie */
function setAuthCookies(
  c: Context,
  accessToken: string,
  user: {
    id: string;
    email: string;
    role: string;
    full_name: string;
    status?: "pending" | "approved" | "rejected";
  }
) {
  const isProduction = process.env["NODE_ENV"] === "production";
  const maxAge = 60 * 60 * 24 * 7; // 7 days

  // HttpOnly cookie — token can't be accessed by JavaScript
  setCookie(c, "studiq-token", accessToken, {
    httpOnly: true,
    secure: isProduction,
    sameSite: "Lax",
    path: "/",
    maxAge,
  });

  // Non-HttpOnly cookie — user info for Next.js middleware routing
  setCookie(c, "studiq-user", JSON.stringify(user), {
    httpOnly: false,
    secure: isProduction,
    sameSite: "Lax",
    path: "/",
    maxAge,
  });
}

const emailField = z
  .string()
  .email()
  .transform((s) => s.trim().toLowerCase());

const registerSchema = z.object({
  email: emailField,
  password: z.string().min(8),
  full_name: z.string().min(1),
  role: z.enum(["teacher", "student"]),
  teacher_invite_token: z.string().optional(),
  // Optional self-described context shown to the teacher on the approvals page.
  signup_note: z.string().max(500).optional(),
  // Course the student picked at signup. Becomes the default course for
  // their learning map after the teacher approves them.
  signup_course_id: z.string().uuid().optional(),
});

const loginSchema = z.object({
  email: emailField,
  password: z.string(),
});

function getAdminClient() {
  return createClient(
    process.env["SUPABASE_URL"]!,
    process.env["SUPABASE_SERVICE_ROLE_KEY"]!
  );
}

/**
 * The student behind this session, if the teacher locked them by hand
 * (pending + lock_reason, see POST /students/:id/lock). Course requests are
 * only for them, not for a new signup or a student back after 60 days.
 */
async function lockedStudent(userId: string) {
  const [row] = await db
    .select({
      id: profiles.id,
      full_name: profiles.full_name,
      requested_course_id: profiles.requested_course_id,
      teacher_id: students.teacher_id,
    })
    .from(profiles)
    .innerJoin(students, eq(students.id, profiles.id))
    .where(
      and(
        eq(profiles.id, userId),
        eq(profiles.role, "student"),
        eq(profiles.status, "pending"),
        isNotNull(profiles.lock_reason)
      )
    )
    .limit(1);
  return row ?? null;
}

/** Courses the student had at some point, active or archived. */
async function takenCourseIds(studentId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: studentCourses.course_id })
    .from(studentCourses)
    .where(eq(studentCourses.student_id, studentId));
  return new Set(rows.map((r) => r.id));
}

export const authRoutes = new Hono()
  // Public list of courses available for student self-signup. Returned
  // without auth because the registration page needs to render this BEFORE
  // the user has an account. Course names are not sensitive — they're the
  // marketing surface ("Linear Algebra 1", "Calculus II"), not the content.
  .get("/courses", async (c) => {
    const rows = await db
      .select({ id: courses.id, name: courses.name })
      .from(courses)
      .orderBy(courses.name);
    return c.json(rows);
  })

  .post("/register", zValidator("json", registerSchema), async (c) => {
    const body = c.req.valid("json");

    // Teacher accounts are not self-service. Studiq has a single teacher, and
    // a teacher account sees and acts on every pending registration (see
    // routes/approvals.ts), so letting anyone create one would hand over the
    // whole sign-up queue. A new teacher is set up by hand until real
    // multi-teacher support exists.
    if (body.role !== "student") {
      await audit(c, {
        event: "auth.register_failed",
        actor_email: body.email,
        detail: { reason: "teacher_signup_closed" },
      });
      return c.json({ error: "Teacher registration is closed" }, 403);
    }

    const supabase = getAdminClient();

    // Resolve invite (only when a token is supplied).
    // Two valid paths:
    //   student WITH invite token            → auto-approved (existing flow)
    //   student WITHOUT invite token         → pending, awaits teacher approval
    let invite: typeof studentInvites.$inferSelect | undefined;
    if (body.teacher_invite_token) {
      const [found] = await db
        .select()
        .from(studentInvites)
        .where(
          and(
            eq(studentInvites.token, body.teacher_invite_token),
            isNull(studentInvites.used_at)
          )
        )
        .limit(1);

      if (!found) {
        return c.json({ error: "Invalid or already-used invite token" }, 400);
      }
      invite = found;
    }

    // pendingApproval = student who showed up with no invite token.
    // Their account is created but locked at the middleware until a teacher approves.
    const pendingApproval = !invite;

    // Create Supabase auth user
    const { data: authData, error: authError } =
      await supabase.auth.admin.createUser({
        email: body.email,
        password: body.password,
        user_metadata: { role: body.role, full_name: body.full_name },
        email_confirm: true,
      });

    if (authError || !authData.user) {
      console.warn(`[AUTH] Failed registration for ${body.email} — ${authError?.message ?? "unknown"}`);
      await audit(c, {
        event: "auth.register_failed",
        actor_email: body.email,
        detail: { reason: authError?.message ?? "unknown" },
      });
      return c.json({ error: "Registration failed" }, 400);
    }

    const userId = authData.user.id;
    const now = new Date();

    try {
      if (invite) {
        // Student WITH invite — existing trusted path.
        await db.transaction(async (tx) => {
          await tx.insert(profiles).values({
            id: userId,
            role: "student",
            full_name: body.full_name || invite!.full_name,
            email: body.email,
            status: "approved",
            approved_at: now,
            approved_by: invite!.teacher_id,
          });
          await tx.insert(students).values({
            id: userId,
            teacher_id: invite!.teacher_id,
            grade_level: invite!.grade_level,
            notes: invite!.notes,
          });
          await tx.insert(studentAiProfiles).values({ student_id: userId });
          await tx
            .update(studentInvites)
            .set({ used_at: now })
            .where(eq(studentInvites.token, invite!.token));
        });
      } else {
        // Student WITHOUT invite — pending approval.
        // We create ONLY the profile row. No `students` row yet, so they appear
        // in no teacher's roster until approved. The approval endpoint creates
        // the students + student_ai_profiles rows atomically.
        await db.insert(profiles).values({
          id: userId,
          role: "student",
          full_name: body.full_name,
          email: body.email,
          status: "pending",
          signup_note: body.signup_note ?? null,
          signup_course_id: body.signup_course_id ?? null,
        });

        // Notify teacher. We `await` because Vercel serverless may suspend
        // the function before fire-and-forget promises resolve. notifyTelegram
        // swallows its own errors so this can never break registration.
        // All user-supplied fields are HTML-escaped to keep Telegram's parser happy.
        const safeName = escapeTelegramHtml(body.full_name);
        const safeEmail = escapeTelegramHtml(body.email);
        const noteLine = body.signup_note
          ? `\n📝 <b>הערה:</b> ${escapeTelegramHtml(body.signup_note)}`
          : "";
        await notifyTelegram(
          `🎓 <b>סטודנט חדש ממתין לאישור</b>\n\n` +
          `👤 <b>שם:</b> ${safeName}\n` +
          `📧 <b>אימייל:</b> ${safeEmail}` +
          noteLine +
          `\n\n👉 כנס ל-Studiq לאשר`
        );
      }
    } catch (err) {
      // Roll back the auth user if DB insert fails
      await supabase.auth.admin.deleteUser(userId);
      console.warn(`[AUTH] Registration rollback for ${body.email} — ${(err as Error).message}`);
      return c.json({ error: "Failed to register" }, 500);
    }

    if (pendingApproval) {
      return c.json(
        {
          message: "Registered successfully — pending teacher approval",
          status: "pending",
        },
        201
      );
    }
    return c.json({ message: "Registered successfully", status: "approved" }, 201);
  })

  // Public lookup of invite details by token (for register page prefill)
  .get("/invite/:token", async (c) => {
    const token = c.req.param("token");
    const [invite] = await db
      .select({
        token: studentInvites.token,
        full_name: studentInvites.full_name,
        grade_level: studentInvites.grade_level,
        used_at: studentInvites.used_at,
      })
      .from(studentInvites)
      .where(eq(studentInvites.token, token))
      .limit(1);

    if (!invite) return c.json({ error: "Invite not found" }, 404);
    if (invite.used_at)
      return c.json({ error: "Invite already used" }, 410);

    return c.json({
      token: invite.token,
      full_name: invite.full_name,
      grade_level: invite.grade_level,
    });
  })

  .post("/login", zValidator("json", loginSchema), async (c) => {
    const { email, password } = c.req.valid("json");
    const supabase = createClient(
      process.env["SUPABASE_URL"]!,
      process.env["SUPABASE_ANON_KEY"]!
    );

    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error || !data.session) {
      console.warn(`[AUTH] Failed login attempt for ${email} — ${error?.message ?? "no session"}`);
      await audit(c, {
        event: "auth.login_failed",
        actor_email: email,
        detail: { reason: error?.message ?? "no session" },
      });
      return c.json({ error: "Invalid credentials" }, 401);
    }

    // Pull role and status from profiles. Rejected users cannot log in.
    // Pending users CAN log in (they need a session to reach /auth/pending),
    // but the auth middleware will block them from any protected route.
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
      .where(eq(profiles.id, data.user.id))
      .limit(1);

    // No profile row means there is no Studiq account behind this login (an
    // incomplete registration, or a user created directly in Supabase). The
    // auth middleware refuses such a user on every route anyway, so refuse
    // here too instead of handing out a session that cannot do anything.
    if (!profile) {
      await supabase.auth.signOut();
      return c.json({ error: "Account access denied" }, 403);
    }

    // A student back after a long break becomes 'pending' right here, so the
    // cookie below already says so and the login page routes to /auth/pending.
    const status = await applyInactivityGate(profile);

    if (status === "rejected") {
      // Drop the supabase session so the rejected user has no token.
      await supabase.auth.signOut();
      return c.json({ error: "Account access denied" }, 403);
    }

    const user = {
      id: data.user.id,
      email: data.user.email!,
      // From our own table, never from Supabase's user_metadata, which the
      // user can edit themselves (see middleware/auth.ts).
      role: profile.role,
      full_name: profile.full_name,
      status,
    };

    // Set HttpOnly cookie with access token
    setAuthCookies(c, data.session.access_token, user);

    if (user.role === "student") {
      logActivity(c, {
        event_type: "auth.login_succeeded",
        student_id: user.id,
        actor_id: user.id,
      });
    }

    return c.json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      user,
    });
  })

  .post(
    "/forgot-password",
    zValidator("json", z.object({ email: emailField })),
    async (c) => {
      const { email } = c.req.valid("json");
      const supabase = getAdminClient();

      const redirectTo =
        (process.env["NEXT_PUBLIC_APP_URL"] || "http://localhost:3002") +
        "/auth/callback";

      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo,
      });

      if (error) {
        console.warn(
          `[AUTH] Password reset request failed for ${email} — ${error.message}`
        );
      }

      await audit(c, {
        event: "auth.password_reset_requested",
        actor_email: email,
        detail: error ? { error: error.message } : { ok: true },
      });

      // Always return success to prevent email enumeration
      return c.json({ message: "If the email exists, a reset link has been sent." });
    }
  )

  .get("/me", authMiddleware, async (c) => {
    const userId = c.get("userId");
    const [profile] = await db
      .select()
      .from(profiles)
      .where(eq(profiles.id, userId))
      .limit(1);

    return c.json({
      userId,
      role: c.get("userRole"),
      status: c.get("userStatus"),
      profile,
    });
  })

  // GET /auth/course-request — for a student the teacher locked by hand: the
  // teacher's courses, each marked `taken` when the student had it before
  // (active or archived, i.e. "repeat a course"), plus their current request.
  .get("/course-request", authMiddleware, async (c) => {
    const locked = await lockedStudent(c.get("userId"));
    if (!locked) return c.json({ error: "Only a locked student can request a course" }, 403);

    const teacherCourses = await db
      .select({ id: courses.id, name: courses.name })
      .from(courses)
      .where(eq(courses.teacher_id, locked.teacher_id))
      .orderBy(courses.name);
    const taken = await takenCourseIds(locked.id);

    const requested = teacherCourses.find((x) => x.id === locked.requested_course_id);
    return c.json({
      courses: teacherCourses.map((x) => ({ ...x, taken: taken.has(x.id) })),
      requested: requested ? { ...requested, taken: taken.has(requested.id) } : null,
    });
  })

  // POST /auth/course-request — the locked student asks to join a course
  // (new, or one they took before). The teacher sees it on the approvals page
  // and approving it enrolls them (routes/approvals.ts). Can be sent again to
  // change the choice.
  .post(
    "/course-request",
    authMiddleware,
    zValidator("json", z.object({ course_id: z.string().uuid() })),
    async (c) => {
      const locked = await lockedStudent(c.get("userId"));
      if (!locked) return c.json({ error: "Only a locked student can request a course" }, 403);
      const { course_id } = c.req.valid("json");

      // Only a course of the student's own teacher.
      const [course] = await db
        .select({ id: courses.id, name: courses.name })
        .from(courses)
        .where(and(eq(courses.id, course_id), eq(courses.teacher_id, locked.teacher_id)))
        .limit(1);
      if (!course) return c.json({ error: "Course not found" }, 404);

      const now = new Date();
      const saved = await db
        .update(profiles)
        .set({ requested_course_id: course.id, course_requested_at: now, updated_at: now })
        .where(
          and(
            eq(profiles.id, locked.id),
            eq(profiles.status, "pending"),
            isNotNull(profiles.lock_reason)
          )
        )
        .returning({ id: profiles.id });
      if (saved.length === 0) return c.json({ error: "Only a locked student can request a course" }, 403);

      const repeat = (await takenCourseIds(locked.id)).has(course.id);
      notifyTelegramAsync(
        (repeat ? `🔁 <b>תלמיד נעול מבקש לחזור על קורס</b>\n\n` : `📚 <b>תלמיד נעול מבקש להצטרף לקורס</b>\n\n`) +
          `👤 <b>שם:</b> ${escapeTelegramHtml(locked.full_name)}\n` +
          `📘 <b>קורס:</b> ${escapeTelegramHtml(course.name)}${repeat ? " (קורס חוזר)" : ""}\n\n` +
          `👉 כנס ל-Studiq לאשר`
      );

      return c.json({ requested: { ...course, taken: repeat } });
    }
  )

  .post("/logout", (c) => {
    const isProduction = process.env["NODE_ENV"] === "production";
    deleteCookie(c, "studiq-token", { path: "/", secure: isProduction, sameSite: "Lax" });
    deleteCookie(c, "studiq-user", { path: "/", secure: isProduction, sameSite: "Lax" });
    return c.json({ message: "Logged out" });
  });
