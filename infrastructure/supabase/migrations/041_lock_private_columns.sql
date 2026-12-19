-- 041_lock_private_columns.sql
-- Locks the teacher-only columns against direct reads by the signed-in role.
--
-- A signed-in student can read their own rows straight from the database,
-- skipping the API. Those rows hold columns written for the teacher alone:
-- the notes on a lesson, the AI's read of the student, the teacher's notes on
-- a student, the AI parts of a report, the teacher's note on a difficulty
-- report, and the whole AI profile. The API already removes them from what a
-- student receives (#135, #139); this closes the direct path too.
--
-- How: instead of SELECT on the whole table, the signed-in role (`authenticated`,
-- which includes teachers) gets SELECT on a list of columns, without the private
-- ones. A column added later is not readable by the browser until someone grants
-- it on purpose.
--
-- Why this does not touch the live refresh: the app uses Realtime only as a
-- signal and never reads a field from an event. Supabase delivers an event when
-- the primary key (`id`, granted everywhere below) is readable and the row
-- passes its row-level policy, and it leaves columns the subscriber cannot
-- read out of the event. The server connects as `postgres` and is not affected.
--
-- Private columns left out:
--   lesson_sessions    teacher_review_note, ai_generation_context
--   students           notes, background_note, invite_token
--   student_reports    summary, ai_recommendations
--   difficulty_reports teacher_note
--   student_ai_profiles everything except id and student_id
--
-- Undo with infrastructure/supabase/rollbacks/041_rollback.sql.

REVOKE SELECT ON TABLE public.lesson_sessions FROM authenticated;
GRANT SELECT (
  id, student_id, teacher_id, title, description, ai_generated, status,
  generated_at, completed_at, material_url, material_name, student_reflection,
  course_id, topic_id, lesson_level, teacher_decision, teacher_reviewed_at,
  student_solution_url, student_solution_name
) ON TABLE public.lesson_sessions TO authenticated;

REVOKE SELECT ON TABLE public.students FROM authenticated;
GRANT SELECT (
  id, teacher_id, onboarded_at, grade_level, primary_course_id
) ON TABLE public.students TO authenticated;

REVOKE SELECT ON TABLE public.student_reports FROM authenticated;
GRANT SELECT (
  id, student_id, teacher_id, period_start, period_end, completion_rate,
  difficulty_count, generated_at, student_recommendations
) ON TABLE public.student_reports TO authenticated;

REVOKE SELECT ON TABLE public.difficulty_reports FROM authenticated;
GRANT SELECT (
  id, student_id, teacher_id, source_type, source_id, topic_tags, description,
  reviewed, created_at, course_id
) ON TABLE public.difficulty_reports TO authenticated;

REVOKE SELECT ON TABLE public.student_ai_profiles FROM authenticated;
GRANT SELECT (id, student_id) ON TABLE public.student_ai_profiles TO authenticated;
