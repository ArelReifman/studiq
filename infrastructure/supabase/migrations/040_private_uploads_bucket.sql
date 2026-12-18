-- 040_private_uploads_bucket.sql
-- Makes the `uploads` bucket private.
--
-- The bucket held lesson materials, student solutions and learning resources,
-- all readable by anyone: the bucket was public and a policy let `anon` (the
-- public key ships in the site's JavaScript) list every file in it.
--
-- Files are now opened through the API (GET /files/..., shipped in #136),
-- which checks who is asking and hands out a signed link that lasts minutes.
-- The server signs links with its own key, uploads use signed upload links,
-- and nothing in the app opens a file by its public address any more.
--
-- What this does:
--   1. The bucket stops serving files at their public addresses.
--   2. The policy that let anyone list and read the bucket is dropped.
--
-- Not touched: the upload, update and delete policies for teachers and
-- students, the stored links in the database (the API reads the file path out
-- of them), and every file.
--
-- Side effect: a public link saved earlier stops opening. That includes a link
-- inside an older Telegram message; ones sent after #136 are signed and last
-- 7 days.
--
-- Undo with infrastructure/supabase/rollbacks/040_rollback.sql.

UPDATE storage.buckets SET public = false WHERE id = 'uploads';

DROP POLICY IF EXISTS "uploads_public_read" ON storage.objects;
