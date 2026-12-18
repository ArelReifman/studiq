/**
 * Migration 040: the `uploads` bucket becomes private.
 *
 * Runs the real SQL files against an in-memory Postgres with a copy of
 * Supabase's storage tables, loaded with the production policies as read from
 * the live database. Proves that 040 makes the bucket private and drops only
 * the public-read policy, that it can run twice, and that the rollback puts
 * back exactly the original bucket flag and policy.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const MIGRATION = read("../../../../infrastructure/supabase/migrations/040_private_uploads_bucket.sql");
const ROLLBACK = read("../../../../infrastructure/supabase/rollbacks/040_rollback.sql");

let pg: PGlite;

const policies = async () =>
  (await pg.query<{ policyname: string; roles: string; cmd: string; qual: string }>(
    `select policyname, roles::text, cmd, qual from pg_policies
     where schemaname = 'storage' and tablename = 'objects' order by policyname`
  )).rows;
const bucketPublic = async () =>
  (await pg.query<{ public: boolean }>(`select public from storage.buckets where id = 'uploads'`)).rows[0]?.public;

let original: Awaited<ReturnType<typeof policies>> = [];

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY, public boolean NOT NULL DEFAULT false);
    CREATE TABLE storage.objects (id serial PRIMARY KEY, bucket_id text, name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    INSERT INTO storage.buckets VALUES ('uploads', true), ('other', true);

    -- The ten policies the live database has on this bucket (read 2026-12-18).
    CREATE POLICY "uploads_public_read" ON storage.objects FOR SELECT TO anon, authenticated
      USING (bucket_id = 'uploads');
    CREATE POLICY "uploads_student_homework_write" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'uploads');
    CREATE POLICY "uploads_student_homework_update" ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'homework/%');
    CREATE POLICY "uploads_student_homework_delete" ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'homework/%');
    CREATE POLICY "uploads_teacher_lesson_write" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'uploads');
    CREATE POLICY "uploads_teacher_lesson_update" ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'lessons/%');
    CREATE POLICY "uploads_teacher_lesson_delete" ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'lessons/%');
    CREATE POLICY "uploads_teacher_resource_write" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK (bucket_id = 'uploads');
    CREATE POLICY "uploads_teacher_resource_update" ON storage.objects FOR UPDATE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'resources/%');
    CREATE POLICY "uploads_teacher_resource_delete" ON storage.objects FOR DELETE TO authenticated
      USING (bucket_id = 'uploads' AND name LIKE 'resources/%');
    -- Another bucket's policy that must never be touched.
    CREATE POLICY "other_read" ON storage.objects FOR SELECT TO anon USING (bucket_id = 'other');
  `);
  original = await policies();
});

describe("migration 040", () => {
  it("starts as production is: public bucket, public-read policy present", async () => {
    expect(await bucketPublic()).toBe(true);
    expect(original.map((p) => p.policyname)).toContain("uploads_public_read");
    expect(original).toHaveLength(11);
  });

  it("makes the bucket private and drops only the public-read policy", async () => {
    await pg.exec(MIGRATION);

    expect(await bucketPublic()).toBe(false);
    const after = await policies();
    expect(after.map((p) => p.policyname)).not.toContain("uploads_public_read");
    expect(after).toEqual(original.filter((p) => p.policyname !== "uploads_public_read"));
    expect(after).toHaveLength(10);
  });

  it("leaves other buckets alone", async () => {
    const { rows } = await pg.query<{ public: boolean }>(`select public from storage.buckets where id = 'other'`);
    expect(rows[0]?.public).toBe(true);
  });

  it("running it a second time changes nothing", async () => {
    const before = await policies();
    await pg.exec(MIGRATION);
    expect(await policies()).toEqual(before);
    expect(await bucketPublic()).toBe(false);
  });

  it("the rollback restores the bucket flag and the exact original policy", async () => {
    await pg.exec(ROLLBACK);

    expect(await bucketPublic()).toBe(true);
    expect(await policies()).toEqual(original);
  });

  it("the rollback can also run twice", async () => {
    await pg.exec(ROLLBACK);
    expect(await policies()).toEqual(original);
  });
});
