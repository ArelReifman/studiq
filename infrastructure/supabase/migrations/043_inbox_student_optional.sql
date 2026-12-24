-- 043_inbox_student_optional.sql
-- "שיעור מהאייפד": a file shared from the iPad may arrive before its student is
-- known (the calendar couldn't tell who the lesson was with). It then waits
-- on the pending page until the teacher picks the student.
--
-- Additive only: allows an empty student on lesson_inbox. No row and no
-- column is removed or changed; approving still requires a student.
ALTER TABLE public.lesson_inbox ALTER COLUMN student_id DROP NOT NULL;
