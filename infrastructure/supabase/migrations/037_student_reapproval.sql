-- 037_student_reapproval.sql
-- A student who has not used the app for 60 days goes back to 'pending' on
-- their next visit, and the teacher approves them again. Nothing of theirs is
-- deleted: approving an existing student never recreates their rows.
--
-- Run this BEFORE deploying the code that reads these columns, and deploy on
-- the same day so the backfill below is still fresh.

-- 1. New columns. Old code does not read them, so adding them is safe.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS reapproval_requested_at timestamptz;

-- 2. Backfill from what the student actually did. activity_events only counts
--    rows the student made themselves (actor = student), never a teacher
--    opening the student's map. greatest() skips NULLs, so a student with no
--    events falls back to when they were approved or signed up.
UPDATE public.profiles p
SET last_seen_at = greatest(
  (SELECT max(e.created_at)
     FROM public.activity_events e
    WHERE e.actor_id = p.id AND e.student_id = p.id),
  p.approved_at,
  p.created_at
)
WHERE p.role = 'student';

-- 3. Close a gap: a logged-in user could change their own profiles row
--    (status included) through the Data API, because of the UPDATE grant
--    and the "profiles_update_own" policy. Nothing in the browser writes this
--    table; the server goes through the direct Postgres connection, which
--    these grants do not affect. SELECT stays, because Realtime needs it.
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.profiles FROM anon, authenticated;
