-- 042_lesson_inbox.sql
-- "שיעור מהאייפד": lessons shared from the teacher's iPad wait here until the
-- teacher approves them. Nothing in this table is visible to students; an
-- approved item becomes a normal lesson in lesson_sessions.
--
-- Additive only: two new tables. Existing code doesn't read them.

CREATE TABLE IF NOT EXISTS public.lesson_inbox (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  teacher_id          uuid NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  student_id          uuid NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  -- inbox/<teacher_id>/<id>.pdf in the private uploads bucket
  file_path           text NOT NULL,
  -- The name the file was shared with. Shown to the teacher only, never sent to the AI.
  file_name           text NOT NULL,
  course_id           uuid REFERENCES courses(id) ON DELETE SET NULL,
  topic_id            uuid REFERENCES course_topics(id) ON DELETE SET NULL,
  -- Set when approving will add a new personal subtopic ("חלק שלישי").
  new_topic_name      text,
  new_topic_parent_id uuid REFERENCES course_topics(id) ON DELETE SET NULL,
  match_status        text NOT NULL
    CHECK (match_status IN ('matched', 'new_part', 'no_match', 'ambiguous')),
  read_status         text NOT NULL DEFAULT 'pending'
    CHECK (read_status IN ('pending', 'done', 'failed', 'off')),
  todos               jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_draft            jsonb,
  status              text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'discarded')),
  lesson_id           uuid REFERENCES lesson_sessions(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lesson_inbox_teacher_status
  ON lesson_inbox(teacher_id, status);
CREATE INDEX IF NOT EXISTS idx_lesson_inbox_student_id
  ON lesson_inbox(student_id);

-- One row per teacher. No row = defaults (pages are read).
CREATE TABLE IF NOT EXISTS public.inbox_settings (
  teacher_id  uuid PRIMARY KEY REFERENCES teachers(id) ON DELETE CASCADE,
  read_pages  boolean NOT NULL DEFAULT true,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- Server-only tables (template B in docs/SUPABASE_DATA_API_GRANTS.md):
-- RLS on with no policies = deny-all to browser clients. No GRANTs, not in
-- supabase_realtime.
ALTER TABLE public.lesson_inbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inbox_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.lesson_inbox FROM anon, authenticated;
REVOKE ALL ON public.inbox_settings FROM anon, authenticated;
