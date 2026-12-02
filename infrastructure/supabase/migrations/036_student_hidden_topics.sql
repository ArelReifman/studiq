-- 036_student_hidden_topics.sql
-- Per-student hidden topics: the teacher can remove a course (syllabus) topic
-- from ONE student's learning map without changing the course or any other
-- student.
--
-- One row per (student, topic) the teacher removed. The topic and its
-- subtopics disappear from that student's map; their lessons, resources and
-- progress are kept, so deleting the row ("restore") brings everything back.
--
-- Additive only: a new table. Existing code doesn't read it.

CREATE TABLE IF NOT EXISTS public.student_hidden_topics (
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  topic_id   uuid NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, topic_id)
);

CREATE INDEX IF NOT EXISTS idx_sht_topic_id
  ON student_hidden_topics(topic_id);

-- Server-only table (template B in docs/SUPABASE_DATA_API_GRANTS.md):
-- RLS on with no policies = deny-all to browser clients. No GRANTs, not in
-- supabase_realtime; students learn about changes through the change signal.
ALTER TABLE public.student_hidden_topics ENABLE ROW LEVEL SECURITY;
