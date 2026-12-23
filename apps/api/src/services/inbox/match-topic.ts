/**
 * The file-name rule of "שיעור מהאייפד": which topic on the student's map a
 * shared file belongs to. Fixed rules only, no AI, never a guess:
 *   1. exact name of a topic the student sees           → matched
 *   2. "<name> חלק <N>" next to an existing part/topic  → new_part (a personal
 *      subtopic for this student, at the same level as the existing one)
 *   3. clearly the most similar name, letter by letter     → matched
 *      (typos, word order, singular/plural, extra words: "פונקציית אוילרר"
 *      finds "פונקציה של אוילר"). Measured on 254 past lessons: 62% found,
 *      1.2% wrong, the rest waits; the teacher approves every item anyway.
 *   otherwise no_match / ambiguous, and the teacher picks.
 * Only leaf topics (no subtopics) can take a lesson. Pure function.
 */

export interface MatchCandidate {
  id: string;
  /** The name the student sees (custom name when the teacher renamed it). */
  name: string;
  /** The syllabus name, when different. */
  baseName?: string;
  parentId: string | null;
  courseId: string;
}

export type MatchResult =
  | { kind: "matched"; topicId: string; courseId: string }
  | { kind: "new_part"; name: string; parentId: string | null; courseId: string }
  | { kind: "no_match" }
  | { kind: "ambiguous" };

const ORDINALS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שביעי", "שמיני", "תשיעי", "עשירי"];

/** Comparable form of a name: no extension, no "ללא פתרון", no "(2)", no punctuation. */
export function normalizeName(s: string): string {
  return s
    .normalize("NFC")
    .toLowerCase()
    .replace(/\.(pdf|jpe?g|png|webp|heic)$/i, "")
    .replace(/ללא\s*פתרו(?:ן|נות)/g, " ")
    .replace(/\(\s*\d+\s*\)/g, " ")
    .replace(/[_\-–—.,;:!?"'׳״()|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** How alike two names must be (0..1), and how clearly ahead of the next one. */
const MIN_SIMILARITY = 0.6;
const MIN_MARGIN = 0.15;

/** Words that say nothing about the topic. */
const FILLER = new Set(["של", "את", "עם", "על", "בלי", "ו", "ה", "חלק", "תרגול", "שאלות", "שאלה", "מסוג", "נוסף", "נוספות", "מספר", "בבחינה", "ראשון", "שני", "שלישי", "רביעי", "אחרון", "copy"]);

/** A word's core: no leading ו/ה/ב/ל, no plural ending, no repeated last letter ("אוילרר"). */
function core(word: string): string {
  let w = word;
  if (w.length > 3 && /^[והבל]/.test(w)) w = w.slice(1);
  w = w.replace(/(יות|יים|ים|ות|ית)$/, "");
  return w.replace(/(.)\1+$/, "$1");
}

/** The words of a name that carry meaning, reduced to their core. */
export function similarityWords(name: string): string[] {
  return normalizeName(name)
    .replace(/\u05BE/g, " ")
    .split(" ")
    .filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w))
    .map(core)
    .filter((w) => w.length >= 2);
}

/** Letter-pair overlap of two names (Dice), 0..1. Word order doesn't matter much; small typos cost little. */
export function letterSimilarity(a: string[], b: string[]): number {
  const pairs = (words: string[]) =>
    words.flatMap((w) => Array.from({ length: Math.max(0, w.length - 1) }, (_, i) => w.slice(i, i + 2)));
  const pa = pairs(a);
  const pb = pairs(b);
  if (!pa.length || !pb.length) return 0;
  const bag = new Map<string, number>();
  for (const p of pb) bag.set(p, (bag.get(p) ?? 0) + 1);
  let hit = 0;
  for (const p of pa) {
    const n = bag.get(p);
    if (n) {
      hit++;
      bag.set(p, n - 1);
    }
  }
  return (2 * hit) / (pa.length + pb.length);
}

/** The display form of the shared name for a new topic: cleaned, original casing. */
export function cleanDisplayName(fileName: string): string {
  return fileName
    .normalize("NFC")
    .replace(/\.(pdf|jpe?g|png|webp|heic)$/i, "")
    .replace(/ללא\s*פתרו(?:ן|נות)/g, " ")
    .replace(/\(\s*\d+\s*\)/g, " ")
    .replace(/_+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** "X חלק שני" / "X חלק 2" → { base: "x", index: 1 }. */
export function parsePart(normalized: string): { base: string; index: number } | null {
  const m = normalized.match(/^(.*\S)\s+חלק\s+(\S+)$/);
  if (!m || !m[1] || !m[2]) return null;
  let index = ORDINALS.indexOf(m[2]);
  if (index < 0 && /^\d{1,2}$/.test(m[2])) index = Number(m[2]) - 1;
  return index < 0 ? null : { base: m[1], index };
}

export function matchTopic(fileName: string, candidates: MatchCandidate[]): MatchResult {
  const file = normalizeName(fileName);
  if (!file) return { kind: "no_match" };
  const names = (c: MatchCandidate) =>
    [...new Set([normalizeName(c.name), c.baseName ? normalizeName(c.baseName) : ""])].filter(Boolean);

  // 1. Exact.
  const exact = candidates.filter((c) => names(c).includes(file));
  if (exact.length === 1) return { kind: "matched", topicId: exact[0]!.id, courseId: exact[0]!.courseId };
  if (exact.length > 1) return { kind: "ambiguous" };

  // 2. A new part next to an existing one.
  const part = parsePart(file);
  if (part) {
    const siblings = candidates.filter((c) =>
      names(c).some((n) => n === part.base || parsePart(n)?.base === part.base)
    );
    const places = new Set(siblings.map((s) => `${s.courseId}:${s.parentId ?? ""}`));
    if (siblings.length && places.size === 1) {
      const s = siblings[0]!;
      return { kind: "new_part", name: cleanDisplayName(fileName), parentId: s.parentId, courseId: s.courseId };
    }
    if (places.size > 1) return { kind: "ambiguous" };
  }

  // 3. The clearly most similar name, letter by letter.
  const fileWords = similarityWords(fileName);
  const scored = candidates
    .map((c) => ({
      c,
      score: Math.max(
        letterSimilarity(fileWords, similarityWords(c.name)),
        c.baseName ? letterSimilarity(fileWords, similarityWords(c.baseName)) : 0
      ),
    }))
    .sort((a, b) => b.score - a.score);
  const [top, second] = scored;
  if (top && top.score >= MIN_SIMILARITY) {
    if (!second || top.score - second.score >= MIN_MARGIN || second.c.id === top.c.id) {
      return { kind: "matched", topicId: top.c.id, courseId: top.c.courseId };
    }
    return { kind: "ambiguous" };
  }
  return { kind: "no_match" };
}
