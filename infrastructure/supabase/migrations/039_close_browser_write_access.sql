-- 039_close_browser_write_access.sql
-- Closes the "side door" into the database.
--
-- Supabase gives every public table to two browser-facing roles by default:
-- `anon` (not signed in) and `authenticated` (any signed-in user). Both held
-- INSERT/UPDATE/DELETE/TRUNCATE on 26 tables, so anyone with the public key
-- (it ships in the site's JavaScript) could talk to the database directly,
-- skipping the API and its checks. A student could mark their own lesson done
-- or write the teacher's verdict. TRUNCATE even ignores row-level security.
--
-- Nothing in the app uses that path. The browser only signs in, uploads a
-- file by signed link, and listens to Realtime (which needs SELECT only).
-- Every read and write goes through the API, which connects as `postgres`
-- and is not affected by any of this.
--
-- What this does:
--   1. anon: loses everything on every public table (no signed-out reads or
--      writes are needed anywhere).
--   2. authenticated: keeps SELECT (Realtime needs it, RLS still limits rows),
--      loses INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER.
--   3. Tables created from now on no longer hand those privileges out by
--      default, so the gap cannot reappear with the next table.
--   4. The "Anyone can read an invite by token" policy is dropped. It let a
--      signed-out visitor list every unused invite with its token. The API
--      reads invites through its own connection and does not use it.
--
-- Not touched: SELECT for authenticated, RLS policies, get_my_role() and
-- get_my_teacher_id() (policies call them), storage, auth, Realtime.
-- Undo with infrastructure/supabase/rollbacks/039_rollback.sql.

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', t.tablename);
    EXECUTE format(
      'REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.%I FROM authenticated',
      t.tablename
    );
  END LOOP;
END $$;

-- Future tables: do not hand the browser roles anything automatically.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated;

DROP POLICY IF EXISTS "Anyone can read an invite by token" ON public.student_invites;
