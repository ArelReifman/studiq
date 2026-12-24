import { describe, it, expect, vi } from "vitest";

// normalizeDraft / removeDashes are pure; the module only needs a db object to import.
vi.mock("../../db/client.js", () => ({ db: {} }));

import { normalizeDraft, removeDashes, buildDraftFromFilePrompt, countTitle } from "./draft-from-file.js";

describe("removeDashes: no dash of any kind in the to-dos", () => {
  it("joins words across the Hebrew maqaf", () => {
    expect(removeDashes("לשחזר את שאלה 2 א׳ ו־ב׳ חלק I")).toBe("לשחזר את שאלה 2 א׳ וב׳ חלק I");
    expect(removeDashes("לשחזר את שאלות 1 ו־2")).toBe("לשחזר את שאלות 1 ו2");
  });
  it("turns a number range into 'עד'", () => {
    expect(removeDashes("לפתור את שאלות 1-3")).toBe("לפתור את שאלות 1 עד 3");
    expect(removeDashes("עמודים 2 – 4")).toBe("עמודים 2 עד 4");
  });
  it("replaces any other dash with a comma or a space", () => {
    expect(removeDashes("לשחזר - ואז לפתור")).toBe("לשחזר, ואז לפתור");
    expect(removeDashes("שלב-אחר-שלב")).toBe("שלב אחר שלב");
    expect(removeDashes("רדיוס — התכנסות")).toBe("רדיוס, התכנסות");
  });
  it("leaves text without dashes as it is", () => {
    expect(removeDashes("לפתור את שאלה 2 ב׳ חלק II")).toBe("לפתור את שאלה 2 ב׳ חלק II");
  });
});

describe("normalizeDraft", () => {
  const q = (status: "solved_in_lesson" | "partly_solved" | "new" | "unclear", label = "x") => ({ label, page: 1, status });
  const todo = (kind: "reproduce" | "solve_new" | "reference" | "other", title: string, note = "", basis: "file" | "student_history" | "none" = "none") => ({
    kind,
    title,
    note,
    note_basis: basis,
  });

  it("writes plain counts, with no question or part numbers", () => {
    const d = normalizeDraft({
      questions: [q("solved_in_lesson", "1"), q("solved_in_lesson", "2"), q("solved_in_lesson", "3"), q("new", "4"), q("new", "ב")],
      todos: [todo("reproduce", "לשחזר את שאלות 1, 2, 3"), todo("solve_new", "לפתור את שאלה 4 וסעיף ב")],
    });
    expect(d.todos).toEqual([
      { title: "לשחזר 3 שאלות", description: null },
      { title: "לפתור 2 שאלות", description: null },
    ]);
  });
  it("counts a partly solved question in both", () => {
    const d = normalizeDraft({
      questions: [q("solved_in_lesson"), q("partly_solved")],
      todos: [todo("reproduce", "לשחזר")],
    });
    expect(d.todos.map((t) => t.title)).toEqual(["לשחזר 2 שאלות", "לפתור שאלה אחת"]);
    expect([d.solvedCount, d.newCount]).toEqual([2, 1]);
  });
  it("leaves out 'לפתור' when every question was solved, and ignores unclear ones", () => {
    const d = normalizeDraft({
      questions: [q("solved_in_lesson"), q("unclear")],
      todos: [todo("reproduce", "לשחזר את שאלה 1"), todo("solve_new", "לפתור 2 תרגילים חדשים")],
    });
    expect(d.todos.map((t) => t.title)).toEqual(["לשחזר שאלה אחת"]);
  });
  it("keeps the one note, without dashes, on the first to-do", () => {
    const d = normalizeDraft({
      questions: [q("new")],
      todos: [todo("solve_new", "לפתור", "לשים לב - לגבול", "file")],
    });
    expect(d.todos).toEqual([{ title: "לפתור שאלה אחת", description: "לשים לב, לגבול" }]);
  });
  it("drops a note with no basis", () => {
    const d = normalizeDraft({ questions: [q("new")], todos: [todo("solve_new", "לפתור", "סתם הערה", "none")] });
    expect(d.todos[0]!.description).toBeNull();
  });
  it("keeps the model's to-do on a helper page, without dashes", () => {
    const d = normalizeDraft({ questions: [], todos: [todo("reference", "לעבור על הדף - כולו")] });
    expect(d.todos).toEqual([{ title: "לעבור על הדף, כולו", description: null }]);
  });
  it("still drops an invented 'solve new' when the file has no question", () => {
    const d = normalizeDraft({
      questions: [],
      todos: [todo("reference", "לעבור על הדף"), todo("solve_new", "לפתור 2 תרגילים חדשים")],
    });
    expect(d.todos.map((t) => t.title)).toEqual(["לעבור על הדף"]);
  });
  it("says 'שאלה אחת' for one", () => {
    expect(countTitle("לשחזר", 1)).toBe("לשחזר שאלה אחת");
    expect(countTitle("לפתור", 5)).toBe("לפתור 5 שאלות");
  });
});

describe("the prompt", () => {
  it("asks to decide what one question is from the page, not the numbering", () => {
    const p = buildDraftFromFilePrompt({ topicName: null, styleExamples: [], lastReview: null, recentDifficulties: [], profileSummary: null });
    expect(p).toContain("אל תסתמך על המספור");
    expect(p).toContain("partly_solved");
  });
  it("asks for no dashes and gives no example with one", () => {
    const p = buildDraftFromFilePrompt({ topicName: null, styleExamples: [], lastReview: null, recentDifficulties: [], profileSummary: null });
    expect(p).toContain("בלי מקף מכל סוג");
    const examples = p.slice(p.indexOf("4. כתוב משימות"), p.indexOf("5. הערות"));
    expect(examples).not.toMatch(/־/);
  });
});
