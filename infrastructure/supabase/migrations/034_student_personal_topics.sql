-- 034_student_personal_topics.sql
-- Per-student topics: the teacher can add a topic (top-level or subtopic)
-- for ONE student, and rename a course topic for ONE student, without
-- touching the course syllabus that every other student in the course sees.
--
-- 1. course_topics.student_id
--    NULL      → a normal course (syllabus) topic, as today.
--    <student> → a personal topic that exists only on that student's map.
--    Personal topics live in course_topics on purpose: lessons, learning
--    resources and per-student locks all reference course_topics(id), so
--    progress, resources and locking work on them with no extra plumbing.
--    Every read of a course's topics must filter
--    `student_id IS NULL OR student_id = <the student>` (done in the API).
--
-- 2. student_topic_names
--    A per-student display name for a COURSE topic. No row → the course
--    name. Same shape as student_topic_locks (026).
--
-- Additive only: a nullable column and a new table. Existing rows get
-- student_id = NULL, so the current code keeps working unchanged.
-- Must run BEFORE the API code that reads course_topics.student_id ships.

ALTER TABLE course_topics
  ADD COLUMN IF NOT EXISTS student_id uuid
    REFERENCES students(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS idx_course_topics_course_student
  ON course_topics(course_id, student_id);

CREATE TABLE IF NOT EXISTS public.student_topic_names (
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  topic_id   uuid NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
  name       text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, topic_id)
);

CREATE INDEX IF NOT EXISTS idx_stn_topic_id
  ON student_topic_names(topic_id);

-- Server-only table (template B in docs/SUPABASE_DATA_API_GRANTS.md):
-- RLS on with no policies = deny-all to browser clients. The API
-- (service_role) bypasses RLS. No GRANTs, not added to supabase_realtime;
-- students learn about changes through the change signal instead.
ALTER TABLE public.student_topic_names ENABLE ROW LEVEL SECURITY;
