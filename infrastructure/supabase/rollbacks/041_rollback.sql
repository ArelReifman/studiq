-- 041_rollback.sql
-- Puts SELECT on the whole of each table back for the signed-in role, exactly as
-- before 041_lock_private_columns.sql. Revoking at table level also clears the
-- column grants 041 added. Only run it if the live refresh or a screen stopped
-- working after 041.

REVOKE SELECT ON TABLE public.lesson_sessions FROM authenticated;
GRANT SELECT ON TABLE public.lesson_sessions TO authenticated;

REVOKE SELECT ON TABLE public.students FROM authenticated;
GRANT SELECT ON TABLE public.students TO authenticated;

REVOKE SELECT ON TABLE public.student_reports FROM authenticated;
GRANT SELECT ON TABLE public.student_reports TO authenticated;

REVOKE SELECT ON TABLE public.difficulty_reports FROM authenticated;
GRANT SELECT ON TABLE public.difficulty_reports TO authenticated;

REVOKE SELECT ON TABLE public.student_ai_profiles FROM authenticated;
GRANT SELECT ON TABLE public.student_ai_profiles TO authenticated;
