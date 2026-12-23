/**
 * The file-name rule of "שיעור מהאייפד": which topic on the student's map a
 * shared file belongs to. Fixed rules only, no AI, never a guess:
 *   1. exact name of a topic the student sees           → matched
 *   2. "<name> חלק <N>" next to an existing part/topic  → new_part (a personal
 *      subtopic for this student, at the same level as the existing one)
 *   3. exactly one topic name contained in the file name → matched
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

  // 3. Exactly one topic name inside the file name (the longest, if it is unique).
  const inside = candidates
    .map((c) => ({ c, len: Math.max(...names(c).filter((n) => n.length >= 3 && file.includes(n)).map((n) => n.length), 0) }))
    .filter((x) => x.len > 0)
    .sort((a, b) => b.len - a.len);
  if (inside.length === 1 || (inside.length > 1 && inside[0]!.len > inside[1]!.len)) {
    return { kind: "matched", topicId: inside[0]!.c.id, courseId: inside[0]!.c.courseId };
  }
  if (inside.length > 1) return { kind: "ambiguous" };
  return { kind: "no_match" };
}
