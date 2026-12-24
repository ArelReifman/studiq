-- Rollback for 043_inbox_student_optional.sql.
-- Puts the NOT NULL back. If any waiting file has no student yet, this stops
-- with an error and changes nothing: pick a student for it (or delete it on
-- the pending page) first. It never deletes rows by itself.
ALTER TABLE public.lesson_inbox ALTER COLUMN student_id SET NOT NULL;
