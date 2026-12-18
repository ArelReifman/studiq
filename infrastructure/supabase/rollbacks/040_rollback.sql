-- 040_rollback.sql
-- Puts the `uploads` bucket back as it was before 040_private_uploads_bucket.sql:
-- public, with the policy that let anon and signed-in users read it.
-- Only run it if files stopped opening after 040.

UPDATE storage.buckets SET public = true WHERE id = 'uploads';

DROP POLICY IF EXISTS "uploads_public_read" ON storage.objects;
CREATE POLICY "uploads_public_read" ON storage.objects
  FOR SELECT TO anon, authenticated
  USING (bucket_id = 'uploads');
