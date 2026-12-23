-- Rollback for 042_lesson_inbox.sql. Removes only the two new tables.
-- Lessons already approved from the inbox are normal lessons and stay.
DROP TABLE IF EXISTS public.lesson_inbox;
DROP TABLE IF EXISTS public.inbox_settings;
