/**
 * Migration 041: teacher-only columns stop being readable by the signed-in role.
 *
 * Runs the real SQL files against an in-memory Postgres with the same tables as
 * production (built from the Drizzle schema), the real row-level policies of the
 * five tables, and a stand-in for Supabase's auth.uid(). Proves:
 *   1. The private columns can no longer be read by a signed-in user, but every
 *      other column, and the row policies, work as before.
 *   2. Nothing is forgotten: for each table, the granted columns plus the private
 *      ones are exactly the columns the schema has. A new column fails this test
 *      until someone decides whether it is private.
 *   3. What Realtime needs still holds: the primary key is readable and the row
 *      policy still decides which rows a user sees.
 *   4. Other tables are untouched, a second run changes nothing, and the rollback
 *      restores the exact earlier privileges.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { initTestDb, testDb } from "../test/pglite-db.js";
import { profiles, teachers, students, lessonSessions, difficultyReports, studentReports, studentAiProfiles, homeworkItems } from "../db/schema.js";

const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), "utf8");
const MIGRATION = read("../../../../infrastructure/supabase/migrations/041_lock_private_columns.sql");
const ROLLBACK = read("../../../../infrastructure/supabase/rollbacks/041_rollback.sql");

type Client = {
  exec: (sql: string) => Promise<unknown>;
  query: <T = Record<string, unknown>>(sql: string) => Promise<{ rows: T[] }>;
};
let pg: Client;

/** What the migration hides, per table. */
const PRIVATE: Record<string, string[]> = {
  lesson_sessions: ["teacher_review_note", "ai_generation_context"],
  students: ["notes", "background_note", "invite_token"],
  student_reports: ["summary", "ai_recommendations"],
  difficulty_reports: ["teacher_note"],
  // the AI profile is private as a whole; only these two columns are open
  student_ai_profiles: ["strong_topics", "weak_topics", "learning_style", "avg_completion_rate", "total_lessons", "total_homework", "total_failures", "ai_summary", "teacher_feedback_summary", "updated_at", "next_session_briefing"],
};
const TABLES = Object.keys(PRIVATE);

const columnsOf = async (table: string) =>
  (await pg.query<{ c: string }>(`select attname c from pg_attribute where attrelid = 'public.${table}'::regclass and attnum > 0 and not attisdropped order by attnum`)).rows.map((r) => r.c);

const readableOf = async (table: string) =>
  (await pg.query<{ c: string }>(`select attname c from pg_attribute where attrelid = 'public.${table}'::regclass and attnum > 0 and not attisdropped
     and has_column_privilege('authenticated', attrelid, attnum, 'SELECT') order by attnum`)).rows.map((r) => r.c);

const matrix = async () => {
  const out: string[] = [];
  for (const t of [...TABLES, "homework_items"]) for (const c of await readableOf(t)) out.push(`${t}.${c}`);
  return out;
};

/** Runs a query as a signed-in user. Returns the rows, or the error text. */
async function asUser(userId: string, sql: string): Promise<{ rows: Record<string, unknown>[] } | { error: string }> {
  try {
    await pg.exec(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub', '${userId}', false)`);
    return await pg.query(sql);
  } catch (e) {
    return { error: (e as Error).message };
  } finally {
    await pg.exec("RESET ROLE");
  }
}

const T1 = randomUUID(); // teacher
const T2 = randomUUID(); // another teacher
const S1 = randomUUID(); // T1's student
const S2 = randomUUID(); // T1's other student
const LESSON = randomUUID();
let before: string[] = [];

beforeAll(async () => {
  await initTestDb();
  pg = (testDb as unknown as { $client: Client }).$client;

  await pg.exec(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    END $$;
    CREATE SCHEMA IF NOT EXISTS auth;
    CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
      AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    GRANT USAGE ON SCHEMA public, auth TO authenticated;
    GRANT EXECUTE ON FUNCTION auth.uid() TO authenticated;
    -- The state after migration 039: the signed-in role reads whole tables.
    GRANT SELECT ON TABLE public.lesson_sessions, public.students, public.student_reports,
      public.difficulty_reports, public.student_ai_profiles, public.homework_items TO authenticated;

    -- The production row policies for these five tables (read 2026-12-18).
    ALTER TABLE public.lesson_sessions ENABLE ROW LEVEL SECURITY;
    CREATE POLICY lessons_select_student ON public.lesson_sessions FOR SELECT USING (student_id = auth.uid());
    CREATE POLICY lessons_select_teacher ON public.lesson_sessions FOR SELECT USING (teacher_id = auth.uid());
    ALTER TABLE public.students ENABLE ROW LEVEL SECURITY;
    CREATE POLICY students_select_own ON public.students FOR SELECT USING (id = auth.uid());
    CREATE POLICY students_select_teacher ON public.students FOR SELECT USING (teacher_id = auth.uid());
    ALTER TABLE public.student_reports ENABLE ROW LEVEL SECURITY;
    CREATE POLICY reports_select_student ON public.student_reports FOR SELECT USING (student_id = auth.uid());
    CREATE POLICY reports_select_teacher ON public.student_reports FOR SELECT USING (teacher_id = auth.uid());
    ALTER TABLE public.difficulty_reports ENABLE ROW LEVEL SECURITY;
    CREATE POLICY difficulties_select_student ON public.difficulty_reports FOR SELECT USING (student_id = auth.uid());
    CREATE POLICY difficulties_select_teacher ON public.difficulty_reports FOR SELECT USING (teacher_id = auth.uid());
    ALTER TABLE public.student_ai_profiles ENABLE ROW LEVEL SECURITY;
    CREATE POLICY ai_profile_select_student ON public.student_ai_profiles FOR SELECT USING (student_id = auth.uid());
    CREATE POLICY ai_profile_select_teacher ON public.student_ai_profiles FOR SELECT
      USING (student_id IN (SELECT students.id FROM students WHERE students.teacher_id = auth.uid()));
  `);

  for (const [id, role] of [[T1, "teacher"], [T2, "teacher"], [S1, "student"], [S2, "student"]] as const)
    await testDb.insert(profiles).values({ id, role, full_name: role, email: `${id}@test.dev` });
  await testDb.insert(teachers).values([{ id: T1 }, { id: T2 }]);
  await testDb.insert(students).values([
    { id: S1, teacher_id: T1, notes: "PRIVATE student note", background_note: "PRIVATE background" },
    { id: S2, teacher_id: T1 },
  ]);
  await testDb.insert(lessonSessions).values({
    id: LESSON, student_id: S1, teacher_id: T1, title: "L",
    teacher_review_note: "PRIVATE review", ai_generation_context: { weaknesses: ["PRIVATE"] },
  });
  await testDb.insert(difficultyReports).values({ student_id: S1, teacher_id: T1, source_type: "manual", source_id: randomUUID(), teacher_note: "PRIVATE diff note" });
  await testDb.insert(studentReports).values({ student_id: S1, teacher_id: T1, period_start: new Date(), period_end: new Date(), summary: "PRIVATE summary", ai_recommendations: "PRIVATE recs", student_recommendations: "visible tips" } as never);
  await testDb.insert(studentAiProfiles).values({ student_id: S1, ai_summary: "PRIVATE ai summary" });
  await testDb.insert(homeworkItems).values({ lesson_id: LESSON, student_id: S1, title: "HW" });

  before = await matrix();
});

describe("migration 041", () => {
  it("starts as production is: whole tables readable by the signed-in role", async () => {
    for (const t of TABLES) expect((await readableOf(t)).length, t).toBe((await columnsOf(t)).length);
    const r = await asUser(S1, "SELECT teacher_review_note FROM lesson_sessions");
    expect("rows" in r && r.rows.length).toBe(1);
  });

  it("the private columns plus the granted ones are exactly the schema's columns", async () => {
    await pg.exec(MIGRATION);
    for (const t of TABLES) {
      const all = await columnsOf(t);
      const readable = await readableOf(t);
      expect(PRIVATE[t]!.every((c) => all.includes(c)), `${t}: every private column exists`).toBe(true);
      expect([...readable, ...PRIVATE[t]!].sort(), t).toEqual([...all].sort());
      expect(readable.filter((c) => PRIVATE[t]!.includes(c)), `${t}: nothing private is readable`).toEqual([]);
    }
  });

  it("every table keeps its primary key readable, which Realtime needs", async () => {
    for (const t of TABLES) expect(await readableOf(t), t).toContain("id");
  });

  it("a signed-in user cannot read a private column, by name or with *", async () => {
    for (const [uid, sql] of [
      [S1, "SELECT teacher_review_note FROM lesson_sessions"],
      [S1, "SELECT ai_generation_context FROM lesson_sessions"],
      [S1, "SELECT notes FROM students"],
      [S1, "SELECT background_note FROM students"],
      [S1, "SELECT invite_token FROM students"],
      [S1, "SELECT summary FROM student_reports"],
      [S1, "SELECT ai_recommendations FROM student_reports"],
      [S1, "SELECT teacher_note FROM difficulty_reports"],
      [S1, "SELECT ai_summary FROM student_ai_profiles"],
      [S1, "SELECT * FROM lesson_sessions"],
      [T1, "SELECT teacher_review_note FROM lesson_sessions"],
      [T1, "SELECT notes FROM students"],
    ] as const) {
      const r = await asUser(uid, sql);
      expect("error" in r && r.error, sql).toMatch(/permission denied/);
    }
  });

  it("every other column is still readable, and the row policies still decide which rows", async () => {
    const own = await asUser(S1, "SELECT id, student_id, title, student_reflection, teacher_decision FROM lesson_sessions");
    expect("rows" in own && own.rows).toHaveLength(1);
    const other = await asUser(S2, "SELECT id FROM lesson_sessions");
    expect("rows" in other && other.rows).toHaveLength(0);
    const teacher = await asUser(T1, "SELECT id, title FROM lesson_sessions");
    expect("rows" in teacher && teacher.rows).toHaveLength(1);
    const otherTeacher = await asUser(T2, "SELECT id FROM lesson_sessions");
    expect("rows" in otherTeacher && otherTeacher.rows).toHaveLength(0);

    const student = await asUser(S1, "SELECT id, grade_level, teacher_id FROM students");
    expect("rows" in student && student.rows).toHaveLength(1);
    const reports = await asUser(S1, "SELECT id, student_recommendations, completion_rate FROM student_reports");
    expect("rows" in reports && reports.rows).toHaveLength(1);
    const diffs = await asUser(S1, "SELECT id, description, reviewed FROM difficulty_reports");
    expect("rows" in diffs && diffs.rows).toHaveLength(1);
  });

  it("the check Realtime makes still works: the row policy through the primary key, for both roles", async () => {
    // Realtime tests visibility by fetching the row by its primary key as the subscriber.
    const asStudent = await asUser(S1, `SELECT id FROM lesson_sessions WHERE id = '${LESSON}'`);
    expect("rows" in asStudent && asStudent.rows).toHaveLength(1);
    const asTeacher = await asUser(T1, `SELECT id FROM lesson_sessions WHERE id = '${LESSON}'`);
    expect("rows" in asTeacher && asTeacher.rows).toHaveLength(1);
    const asStranger = await asUser(S2, `SELECT id FROM lesson_sessions WHERE id = '${LESSON}'`);
    expect("rows" in asStranger && asStranger.rows).toHaveLength(0);
    // The teacher's policy on the AI profile reads students.id and students.teacher_id: both still open.
    const profile = await asUser(T1, "SELECT id, student_id FROM student_ai_profiles");
    expect("rows" in profile && profile.rows).toHaveLength(1);
    const strangerProfile = await asUser(T2, "SELECT id FROM student_ai_profiles");
    expect("rows" in strangerProfile && strangerProfile.rows).toHaveLength(0);
  });

  it("the server connection is unaffected: it still reads every column", async () => {
    const { rows } = await pg.query<{ teacher_review_note: string }>("SELECT teacher_review_note FROM lesson_sessions");
    expect(rows[0]?.teacher_review_note).toBe("PRIVATE review");
    await pg.exec(`UPDATE students SET notes = 'edited' WHERE id = '${S1}'`);
    await pg.exec(`UPDATE students SET notes = 'PRIVATE student note' WHERE id = '${S1}'`);
  });

  it("other tables are untouched", async () => {
    expect((await readableOf("homework_items")).length).toBe((await columnsOf("homework_items")).length);
  });

  it("running it a second time changes nothing", async () => {
    const once = await matrix();
    await pg.exec(MIGRATION);
    expect(await matrix()).toEqual(once);
  });

  it("the rollback restores the exact earlier privileges", async () => {
    await pg.exec(ROLLBACK);
    expect(await matrix()).toEqual(before);
    const r = await asUser(S1, "SELECT teacher_review_note FROM lesson_sessions");
    expect("rows" in r && r.rows).toHaveLength(1);
  });

  it("the rollback can run twice, and 041 can be applied again after it", async () => {
    await pg.exec(ROLLBACK);
    expect(await matrix()).toEqual(before);
    await pg.exec(MIGRATION);
    const r = await asUser(S1, "SELECT teacher_review_note FROM lesson_sessions");
    expect("error" in r && r.error).toMatch(/permission denied/);
  });
});
