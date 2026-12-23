import { describe, it, expect } from "vitest";
import { matchTopic, normalizeName, parsePart, type MatchCandidate } from "./match-topic.js";

const C = "course-1";
const map: MatchCandidate[] = [
  { id: "t-heq1", name: "חקירה חלק ראשון", parentId: "p-heq", courseId: C },
  { id: "t-heq2", name: "חקירה חלק שני", parentId: "p-heq", courseId: C },
  { id: "t-power", name: "טורי חזקות", parentId: "p-series", courseId: C },
  { id: "t-taylor", name: "טורי טיילור ומקלורן חלק ראשון", baseName: "טורי טיילור ומקלורן", parentId: "p-series", courseId: C },
  { id: "t-lop", name: "לופיטל", parentId: null, courseId: C },
];

describe("normalizeName", () => {
  it("drops extension, 'ללא פתרון', copy counters and punctuation", () => {
    expect(normalizeName("טורי חזקות - ללא פתרון (2).pdf")).toBe("טורי חזקות");
    expect(normalizeName("__חקירה  חלק_שני.PDF")).toBe("חקירה חלק שני");
  });
});

describe("parsePart", () => {
  it("reads ordinal words and digits", () => {
    expect(parsePart("חקירה חלק שלישי")).toEqual({ base: "חקירה", index: 2 });
    expect(parsePart("לופיטל חלק 2")).toEqual({ base: "לופיטל", index: 1 });
    expect(parsePart("לופיטל 2")).toBeNull();
  });
});

describe("matchTopic", () => {
  it("matches an existing topic exactly, ignoring 'ללא פתרון' and '(2)'", () => {
    expect(matchTopic("טורי חזקות ללא פתרון (2).pdf", map)).toEqual({ kind: "matched", topicId: "t-power", courseId: C });
  });

  it("matches the syllabus name of a renamed topic too", () => {
    expect(matchTopic("טורי טיילור ומקלורן.pdf", map)).toEqual({ kind: "matched", topicId: "t-taylor", courseId: C });
  });

  it("proposes a new part next to the existing parts", () => {
    expect(matchTopic("חקירה חלק שלישי.pdf", map)).toEqual({
      kind: "new_part", name: "חקירה חלק שלישי", parentId: "p-heq", courseId: C,
    });
  });

  it("proposes a new part next to a topic without a part number", () => {
    expect(matchTopic("לופיטל חלק שני.pdf", map)).toEqual({ kind: "new_part", name: "לופיטל חלק שני", parentId: null, courseId: C });
    expect(matchTopic("טורי טיילור ומקלורן חלק שני.pdf", map)).toMatchObject({ kind: "new_part", parentId: "p-series" });
  });

  it("matches a similar name: extra words", () => {
    expect(matchTopic("תרגול נוסף לופיטל.pdf", map)).toEqual({ kind: "matched", topicId: "t-lop", courseId: C });
  });

  it("matches similar names from real file names: typos, word order, singular/plural", () => {
    const m: MatchCandidate[] = [
      { id: "euler", name: "פונקציה של אוילר", parentId: null, courseId: C },
      { id: "walks", name: "טיולים מעגלים ומסלולים", parentId: null, courseId: C },
      { id: "improper", name: "אינטגרל לא אמיתי", parentId: null, courseId: C },
      { id: "incl", name: "הכלה והדחה", parentId: null, courseId: C },
      { id: "seq", name: "סדרות", parentId: null, courseId: C },
    ];
    expect(matchTopic("פונקציית אוילרר.pdf", m)).toMatchObject({ topicId: "euler" });
    expect(matchTopic("טיולים ומסלולים ומעגלים.pdf", m)).toMatchObject({ topicId: "walks" });
    expect(matchTopic("אינטגרלים לא אמיתיים.pdf", m)).toMatchObject({ topicId: "improper" });
    expect(matchTopic("הכלה והדחהה.pdf", m)).toMatchObject({ topicId: "incl" });
    expect(matchTopic("סדרותת.pdf", m)).toMatchObject({ topicId: "seq" });
  });

  it("does not guess between two names that are equally close", () => {
    const m: MatchCandidate[] = [
      { id: "a", name: "גבולות של סדרות", parentId: null, courseId: C },
      { id: "b", name: "גבולות של טורים", parentId: null, courseId: C },
    ];
    expect(matchTopic("גבולות.pdf", m).kind).not.toBe("matched");
  });

  it("never guesses: an unrelated name waits for the teacher", () => {
    expect(matchTopic("פתק 15 בדצמ׳ 2026.pdf", map)).toEqual({ kind: "no_match" });
    expect(matchTopic(".pdf", map)).toEqual({ kind: "no_match" });
  });

  it("is ambiguous when two topics share the name", () => {
    const twoCourses = [...map, { id: "x", name: "לופיטל", parentId: null, courseId: "course-2" }];
    expect(matchTopic("לופיטל.pdf", twoCourses)).toEqual({ kind: "ambiguous" });
  });

  it("is ambiguous when a new part could go in two places", () => {
    const twoPlaces = [...map, { id: "y", name: "חקירה חלק ראשון", parentId: "other", courseId: "course-2" }];
    expect(matchTopic("חקירה חלק רביעי.pdf", twoPlaces)).toEqual({ kind: "ambiguous" });
  });
});
