-- 035_student_topic_order.sql
-- Per-student topic order: the teacher can reorder topics on ONE student's
-- learning map without moving them in the course syllabus.
--
-- One row per (student, topic) the teacher placed. Positions are compared
-- among siblings only (same parent). A topic without a row (e.g. a course
-- topic added to the syllabus later) goes after the placed ones, in the
-- default order. No rows for a student → the syllabus order, as today.
--
-- Additive only: a new table. Existing code doesn't read it.

CREATE TABLE IF NOT EXISTS public.student_topic_order (
  student_id uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  topic_id   uuid NOT NULL REFERENCES course_topics(id) ON DELETE CASCADE,
  position   integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (student_id, topic_id)
);

CREATE INDEX IF NOT EXISTS idx_sto_topic_id
  ON student_topic_order(topic_id);

-- Server-only table (template B in docs/SUPABASE_DATA_API_GRANTS.md):
-- RLS on with no policies = deny-all to browser clients. No GRANTs, not in
-- supabase_realtime; students learn about changes through the change signal.
ALTER TABLE public.student_topic_order ENABLE ROW LEVEL SECURITY;
