/**
 * Migration 039: the browser roles lose write access to the database.
 *
 * Runs the real SQL files against an in-memory Postgres that has the same
 * tables as production, with the production "before" grants loaded from the
 * rollback file (which was generated from a read-only snapshot of the live
 * database). It proves four things:
 *   1. After 039 the browser roles can no longer write, and the signed-out role
 *      can no longer read. Signed-in users can still read (Realtime needs it).
 *   2. The server's own connection (postgres) is untouched: it still reads and
 *      writes every table, which is how the whole API works.
 *   3. A table created later does not hand privileges to the browser roles.
 *   4. The rollback restores the exact "before" state, and 039 can run twice.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { initTestDb, testDb } from "../test/pglite-db.js";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const MIGRATION = read("../../../../infrastructure/supabase/migrations/039_close_browser_write_access.sql");
const ROLLBACK = read("../../../../infrastructure/supabase/rollbacks/039_rollback.sql");

type Client = {
  exec: (sql: string) => Promise<unknown>;
  query: <T = Record<string, unknown>>(sql: string) => Promise<{ rows: T[] }>;
};
let pg: Client;

/** table|role|privilege for every grant the two browser roles hold on public tables. */
async function grantMap(): Promise<string[]> {
  const { rows } = await pg.query<{ k: string }>(`
    select table_name || '|' || grantee || '|' || privilege_type as k
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated')
    order by 1`);
  return rows.map((r) => r.k);
}

/** Runs a statement as a browser role and returns the error text, or null if it worked. */
async function tryAs(role: string, statement: string): Promise<string | null> {
  try {
    await pg.exec(`SET ROLE ${role}`);
    await pg.exec(statement);
    return null;
  } catch (e) {
    return (e as Error).message;
  } finally {
    await pg.exec("RESET ROLE");
  }
}

let before: string[] = [];

beforeAll(async () => {
  await initTestDb();
  pg = (testDb as unknown as { $client: Client }).$client;
  await pg.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated;`);
  // The production "before" state: exactly the grants taken from the live database.
  await pg.exec(ROLLBACK);
  before = await grantMap();
});

describe("migration 039", () => {
  it("starts from the production state: browser roles can write", async () => {
    expect(before.length).toBeGreaterThan(100);
    expect(before).toContain("lesson_sessions|authenticated|UPDATE");
    expect(before).toContain("lesson_sessions|anon|TRUNCATE");
    expect(await tryAs("authenticated", "UPDATE lesson_sessions SET status = status WHERE false")).toBeNull();
    expect(await tryAs("anon", "SELECT 1 FROM student_invites LIMIT 1")).toBeNull();
    const { rows } = await pg.query(`select 1 from pg_policies where tablename = 'student_invites' and policyname = 'Anyone can read an invite by token'`);
    expect(rows).toHaveLength(1);
  });

  it("closes the door: nothing for anon, read-only for authenticated", async () => {
    await pg.exec(MIGRATION);
    const after = await grantMap();

    expect(after.filter((g) => g.includes("|anon|"))).toEqual([]);
    const authPrivs = new Set(after.filter((g) => g.includes("|authenticated|")).map((g) => g.split("|")[2]));
    expect([...authPrivs]).toEqual(["SELECT"]);
  });

  it("a signed-in user can still read but can no longer write, truncate or reach the invites", async () => {
    expect(await tryAs("authenticated", "SELECT * FROM lesson_sessions LIMIT 1")).toBeNull();
    expect(await tryAs("authenticated", "SELECT * FROM students LIMIT 1")).toBeNull();

    for (const stmt of [
      "UPDATE lesson_sessions SET status = status WHERE false",
      "UPDATE homework_items SET status = status WHERE false",
      "UPDATE todo_items SET status = status WHERE false",
      "UPDATE students SET notes = notes WHERE false",
      "INSERT INTO teacher_availability (teacher_id) VALUES (gen_random_uuid())",
      "DELETE FROM lesson_sessions WHERE false",
      "TRUNCATE lesson_sessions",
    ]) {
      expect(await tryAs("authenticated", stmt), stmt).toMatch(/permission denied/);
    }
  });

  it("a signed-out visitor can read and write nothing", async () => {
    for (const stmt of [
      "SELECT * FROM student_invites",
      "SELECT * FROM lesson_sessions",
      "SELECT * FROM teacher_google_tokens",
      "UPDATE students SET notes = notes WHERE false",
      "TRUNCATE todo_items",
    ]) {
      expect(await tryAs("anon", stmt), stmt).toMatch(/permission denied/);
    }
  });

  it("drops the invite policy", async () => {
    const { rows } = await pg.query(`select 1 from pg_policies where tablename = 'student_invites' and policyname = 'Anyone can read an invite by token'`);
    expect(rows).toHaveLength(0);
  });

  it("the server connection is unaffected: it still reads, writes and deletes", async () => {
    // pglite's default user plays the role of the API's `postgres` connection.
    await pg.exec(`INSERT INTO profiles (id, role, full_name, email, status)
                   VALUES ('00000000-0000-0000-0000-0000000000aa', 'teacher', 'T', 't@x.dev', 'approved')`);
    await pg.exec(`UPDATE profiles SET full_name = 'T2' WHERE id = '00000000-0000-0000-0000-0000000000aa'`);
    const { rows } = await pg.query<{ full_name: string }>(`select full_name from profiles where id = '00000000-0000-0000-0000-0000000000aa'`);
    expect(rows[0]?.full_name).toBe("T2");
    await pg.exec(`DELETE FROM profiles WHERE id = '00000000-0000-0000-0000-0000000000aa'`);
  });

  it("a table created later gives the browser roles nothing by default", async () => {
    await pg.exec("CREATE TABLE public.future_table (id int)");
    const g = (await grantMap()).filter((x) => x.startsWith("future_table|"));
    expect(g).toEqual([]);
    await pg.exec("DROP TABLE public.future_table");
  });

  it("running 039 a second time changes nothing", async () => {
    const once = await grantMap();
    await pg.exec(MIGRATION);
    expect(await grantMap()).toEqual(once);
  });

  it("the rollback restores the exact production state", async () => {
    await pg.exec(ROLLBACK);
    expect(await grantMap()).toEqual(before);
    const { rows } = await pg.query(`select 1 from pg_policies where tablename = 'student_invites' and policyname = 'Anyone can read an invite by token'`);
    expect(rows).toHaveLength(1);
    expect(await tryAs("authenticated", "UPDATE lesson_sessions SET status = status WHERE false")).toBeNull();
  });
});
