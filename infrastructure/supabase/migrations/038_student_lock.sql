-- 038_student_lock.sql
-- The teacher can lock a student by hand, with a reason the student sees
-- (e.g. "the course has ended"). It is the same mechanism as the 60-day
-- re-approval: the student goes to 'pending' and the teacher approves them
-- again. While locked, the student may ask to join a course (a new one, or
-- one they took before); approving that request enrolls them in it.
--
-- Additive only: four new, empty, nullable columns. The code that runs today
-- ignores them, so this can run before the new code is deployed.

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS lock_reason text,
  ADD COLUMN IF NOT EXISTS locked_at timestamptz,
  ADD COLUMN IF NOT EXISTS requested_course_id uuid REFERENCES public.courses(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS course_requested_at timestamptz;
