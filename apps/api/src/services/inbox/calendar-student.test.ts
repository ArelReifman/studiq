import { describe, it, expect, vi } from "vitest";

vi.mock("../../db/client.js", () => ({ db: {} }));

import { israelNow, mergeBlocks, pickFromBlocks } from "./calendar-student.js";

const m = (hhmm: string) => {
  const [h, mm] = hhmm.split(":").map(Number);
  return h! * 60 + mm!;
};
const rows = (...r: Array<[string, string, string]>) =>
  mergeBlocks(r.map(([studentId, start, end]) => ({ studentId, courseId: `c-${studentId}`, start, end })));

describe("mergeBlocks", () => {
  it("joins the contiguous rows of one lesson", () => {
    const b = rows(["roy", "17:00", "17:30"], ["roy", "17:30", "18:00"], ["roy", "18:00", "18:30"]);
    expect(b).toEqual([{ studentId: "roy", courseId: "c-roy", start: m("17:00"), end: m("18:30") }]);
  });
  it("keeps different students apart even when back to back", () => {
    expect(rows(["roy", "17:00", "18:00"], ["noa", "18:00", "19:00"])).toHaveLength(2);
  });
});

describe("pickFromBlocks", () => {
  const day = rows(["roy", "17:00", "18:00"], ["noa", "19:00", "20:00"]);

  it("finds the lesson running now, with its course", () => {
    expect(pickFromBlocks(day, m("17:40"))).toEqual({ kind: "found", studentId: "roy", courseId: "c-roy" });
  });
  it("counts a lesson from a few minutes before it starts", () => {
    expect(pickFromBlocks(day, m("16:55"))).toMatchObject({ studentId: "roy" });
  });
  it("finds the lesson that just ended", () => {
    expect(pickFromBlocks(day, m("18:15"))).toMatchObject({ studentId: "roy" });
    expect(pickFromBlocks(day, m("20:40"))).toMatchObject({ studentId: "noa" });
  });
  it("finds the latest ended lesson later in the evening", () => {
    expect(pickFromBlocks(day, m("22:30"))).toMatchObject({ studentId: "noa" });
  });
  it("does not guess when one lesson just ended and the next already started", () => {
    const backToBack = rows(["roy", "17:00", "18:00"], ["noa", "18:00", "19:00"]);
    expect(pickFromBlocks(backToBack, m("18:05"))).toEqual({ kind: "ambiguous", studentIds: ["noa", "roy"] });
    expect(pickFromBlocks(backToBack, m("17:55"))).toMatchObject({ kind: "ambiguous" });
    // Later in the second lesson, the first is long over: it's the second.
    expect(pickFromBlocks(backToBack, m("18:40"))).toMatchObject({ studentId: "noa" });
  });
  it("is none with no lesson today, or long after the last one", () => {
    expect(pickFromBlocks([], m("12:00"))).toEqual({ kind: "none" });
    expect(pickFromBlocks(day, m("10:00"))).toEqual({ kind: "none" });
    expect(pickFromBlocks(rows(["roy", "08:00", "09:00"]), m("13:00"))).toEqual({ kind: "none" });
  });
});

describe("israelNow", () => {
  it("uses Israel time, not UTC", () => {
    // 22:30 UTC on Dec 24 is 00:30 on Dec 25 in Israel (UTC+2 in winter).
    expect(israelNow(new Date("2026-12-24T22:30:00Z"))).toEqual({ date: "2026-12-25", minutes: 30 });
    // 16:00 UTC in summer is 19:00 in Israel (UTC+3).
    expect(israelNow(new Date("2026-07-01T16:00:00Z"))).toEqual({ date: "2026-07-01", minutes: 19 * 60 });
  });
});
