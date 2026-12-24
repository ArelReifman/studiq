/**
 * pilot-inbox.ts: read-only pilot for "שיעור מהאייפד".
 *
 * Replays past lessons: takes the teacher's own lesson PDF, gives the drafting
 * service only what was known before that lesson, and writes a side-by-side
 * report of the to-dos the teacher actually wrote vs the drafted ones.
 *
 * Never writes to the database or to storage. Students and lessons appear only
 * as aliases (S1, L01); no names, no file names, no storage paths in the output.
 *
 * Usage:
 *   npx tsx src/scripts/pilot-inbox.ts --out=/path/outside/repo [--limit=20] [--model=claude-sonnet-4-6]
 */
import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { desc, inArray, isNotNull, and } from "drizzle-orm";
import { db } from "../db/client.js";
import { courseTopics, lessonSessions, todoItems } from "../db/schema.js";
import { createAdminSupabase } from "../lib/supabase.js";
import { buildDraftContext, draftTodosFromPdf, DRAFT_MODEL } from "../services/ai/draft-from-file.js";

const PRICE: Record<string, { in: number; out: number }> = {
  "claude-sonnet-4-6": { in: 3, out: 15 },
};

function arg(name: string): string | undefined {
  return process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
}

async function main() {
  const out = arg("out");
  const limit = Number(arg("limit") ?? 20);
  const model = arg("model") ?? DRAFT_MODEL;
  if (!out) throw new Error("--out=<dir> is required");
  const repoRoot = path.resolve(process.cwd(), "../..");
  if (path.resolve(out).startsWith(repoRoot)) throw new Error("--out must be outside the repo");
  mkdirSync(out, { recursive: true });

  const lessons = await db
    .select({
      id: lessonSessions.id,
      teacher_id: lessonSessions.teacher_id,
      student_id: lessonSessions.student_id,
      course_id: lessonSessions.course_id,
      topic_id: lessonSessions.topic_id,
      material_name: lessonSessions.material_name,
      generated_at: lessonSessions.generated_at,
    })
    .from(lessonSessions)
    .where(and(isNotNull(lessonSessions.material_name), isNotNull(lessonSessions.course_id)))
    .orderBy(desc(lessonSessions.generated_at));

  const allTodos = await db
    .select({ lesson_id: todoItems.lesson_id, title: todoItems.title, description: todoItems.description, order_index: todoItems.order_index })
    .from(todoItems)
    .where(inArray(todoItems.lesson_id, lessons.map((l) => l.id)))
    .orderBy(todoItems.order_index);
  const todosOf = (id: string) => allTodos.filter((t) => t.lesson_id === id);
  // Skip lessons with no real to-dos (e.g. keyboard-mash test rows).
  const meaningful = (id: string) => todosOf(id).some((t) => new Set(t.title.replace(/\s/g, "")).size >= 3);

  // Round-robin across students so one student does not dominate.
  const byStudent = new Map<string, typeof lessons>();
  for (const l of lessons) {
    if (!l.material_name?.toLowerCase().endsWith(".pdf") || !meaningful(l.id)) continue;
    if (!byStudent.has(l.student_id)) byStudent.set(l.student_id, []);
    byStudent.get(l.student_id)!.push(l);
  }
  const picked: typeof lessons = [];
  for (let round = 0; picked.length < limit; round++) {
    let added = false;
    for (const list of byStudent.values()) {
      const next = list[round];
      if (next && picked.length < limit) { picked.push(next); added = true; }
    }
    if (!added) break;
  }

  const topicIds = [...new Set(picked.map((l) => l.topic_id).filter((x): x is string => !!x))];
  const topics = topicIds.length
    ? await db.select({ id: courseTopics.id, name: courseTopics.name }).from(courseTopics).where(inArray(courseTopics.id, topicIds))
    : [];
  const topicName = new Map(topics.map((t) => [t.id, t.name]));

  const supabase = createAdminSupabase();
  const studentAlias = new Map<string, string>();
  const lines: string[] = [`# פיילוט: משימות מהקובץ\n`, `מודל: ${model}. שיעורים: ${picked.length}.\n`];
  let tin = 0, tout = 0, fails = 0, ran = 0;
  const times: number[] = [];

  const only = arg("only")?.split(",").map(Number);
  for (const [i, l] of picked.entries()) {
    if (only && !only.includes(i + 1)) continue;
    ran++;
    const sAlias = studentAlias.get(l.student_id) ?? `S${studentAlias.size + 1}`;
    studentAlias.set(l.student_id, sAlias);
    const lAlias = `L${String(i + 1).padStart(2, "0")}`;
    const pathInBucket = `lessons/${l.teacher_id}/${l.id}.pdf`;
    const real = todosOf(l.id);
    lines.push(`\n## ${lAlias} · ${sAlias} · ${l.generated_at.toISOString().slice(0, 10)} · ${topicName.get(l.topic_id ?? "") ?? "?"}\n`);
    lines.push(`**מה כתבת:**`);
    real.forEach((t) => lines.push(`- ${t.title}${t.description ? ` _(${t.description})_` : ""}`));

    const { data, error } = await supabase.storage.from("uploads").download(pathInBucket);
    if (error || !data) { lines.push(`\n**דילוג:** הקובץ לא נמצא באחסון.`); fails++; continue; }
    const pdf = Buffer.from(await data.arrayBuffer());

    try {
      const ctx = await buildDraftContext(l.teacher_id, l.student_id, l.course_id!, {
        asOf: l.generated_at,
        excludeLessonId: l.id,
        includeProfile: false,
        topicName: topicName.get(l.topic_id ?? "") ?? null,
      });
      const started = Date.now();
      const draft = await draftTodosFromPdf(pdf, ctx, {
        model,
        onUsage: (u) => { tin += u.input_tokens; tout += u.output_tokens; },
      });
      const secs = (Date.now() - started) / 1000;
      times.push(secs);
      lines.push(`\n**מה המערכת כתבה** (${secs.toFixed(0)} שניות · בקובץ: ${draft.solvedCount} נפתרו בשיעור, ${draft.newCount} חדשות):`);
      draft.todos.forEach((t) => lines.push(`- ${t.title}${t.description ? ` _(${t.description})_` : ""}`));
      lines.push(`\n<details><summary>השאלות שזוהו</summary>\n`);
      draft.questions.forEach((q) => lines.push(`- עמ' ${q.page}, ${q.label}: ${q.status === "solved_in_lesson" ? "נפתרה בשיעור" : q.status === "partly_solved" ? "נפתרה בחלקה" : q.status === "new" ? "חדשה" : "לא ברור"}`));
      lines.push(`</details>`);
      console.log(`${lAlias} ok (${secs.toFixed(0)}s)`);
    } catch (e) {
      fails++;
      // Issue paths and codes only, never the content.
      const issues = (e as { issues?: Array<{ path: unknown[]; code: string }> }).issues;
      const why = issues ? issues.map((x) => `${x.path.join(".")}:${x.code}`).join(", ") : (e as Error).name;
      lines.push(`\n**נכשל:** ${why}`);
      console.log(`${lAlias} failed: ${why}`);
    }
  }

  const p = PRICE[model];
  const cost = p ? (tin / 1e6) * p.in + (tout / 1e6) * p.out : NaN;
  times.sort((a, b) => a - b);
  const summary = [
    `\n---\n## סיכום`,
    `- הצליחו: ${ran - fails} מתוך ${ran}`,
    `- טוקנים: ${tin} נכנסו, ${tout} יצאו`,
    `- עלות משוערת: $${cost.toFixed(2)} (בערך $${(cost / Math.max(1, ran - fails)).toFixed(3)} לשיעור)`,
    times.length ? `- זמן: חציון ${(times[Math.floor(times.length / 2)] ?? 0).toFixed(0)} שניות, הכי איטי ${(times[times.length - 1] ?? 0).toFixed(0)}` : "",
  ];
  writeFileSync(path.join(out, "report.md"), [...lines, ...summary].join("\n"));
  console.log(summary.join("\n"));
  process.exit(0);
}

main().catch((e) => { console.error("pilot failed:", (e as Error).message); process.exit(1); });
