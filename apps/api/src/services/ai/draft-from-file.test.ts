import { describe, it, expect, vi } from "vitest";

// normalizeDraft / removeDashes are pure; the module only needs a db object to import.
vi.mock("../../db/client.js", () => ({ db: {} }));

import { normalizeDraft, removeDashes, buildDraftFromFilePrompt } from "./draft-from-file.js";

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
  it("strips dashes from titles and notes", () => {
    const d = normalizeDraft({
      questions: [{ label: "1", page: 1, status: "new" }],
      todos: [{ kind: "solve_new", title: "לפתור את שאלות 1־3 ו־4", note: "שים לב - לגבול", note_basis: "file" }],
    });
    for (const t of d.todos) {
      expect(t.title).not.toMatch(/[-‐‑‒–—־]/);
      expect(t.description ?? "").not.toMatch(/[-‐‑‒–—־]/);
    }
  });
  it("still drops an invented 'solve new' when the file has no new question", () => {
    const d = normalizeDraft({
      questions: [{ label: "1", page: 1, status: "solved_in_lesson" }],
      todos: [
        { kind: "reproduce", title: "לשחזר את שאלה 1", note: "", note_basis: "none" },
        { kind: "solve_new", title: "לפתור 2 תרגילים חדשים", note: "", note_basis: "none" },
      ],
    });
    expect(d.todos.map((t) => t.title)).toEqual(["לשחזר את שאלה 1"]);
  });
});

describe("the prompt", () => {
  it("asks for no dashes and gives no example with one", () => {
    const p = buildDraftFromFilePrompt({ topicName: null, styleExamples: [], lastReview: null, recentDifficulties: [], profileSummary: null });
    expect(p).toContain("בלי מקף מכל סוג");
    const examples = p.slice(p.indexOf("4. כתוב משימות"), p.indexOf("5. הערות"));
    expect(examples).not.toMatch(/־/);
  });
});
