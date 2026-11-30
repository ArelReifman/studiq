-- 033_difficulty_reports_course_id.sql
-- Adds a nullable course_id to difficulty_reports so the AI profile
-- generator can filter "weak topics" signal by course instead of pulling
-- every difficulty report the student has ever accumulated across all
-- their courses. Additive only — existing rows keep course_id = NULL and
-- are unaffected; new failures get stamped from the triggering lesson's
-- course at insert time.

ALTER TABLE difficulty_reports
  ADD COLUMN IF NOT EXISTS course_id UUID
    REFERENCES courses(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_difficulty_reports_course_id ON difficulty_reports(course_id);
