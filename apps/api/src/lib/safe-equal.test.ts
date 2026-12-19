import { describe, it, expect } from "vitest";
import { safeEqual } from "./safe-equal.js";

describe("safeEqual", () => {
  it("is true for identical strings", () => {
    expect(safeEqual("Bearer abc123", "Bearer abc123")).toBe(true);
    expect(safeEqual("", "")).toBe(true);
    expect(safeEqual("סוד-בעברית", "סוד-בעברית")).toBe(true);
  });

  it("is false when one character differs, wherever it is", () => {
    expect(safeEqual("Bearer abc123", "Bearer abc124")).toBe(false);
    expect(safeEqual("Bearer abc123", "Xearer abc123")).toBe(false);
  });

  it("is false for different lengths, including a prefix and the empty string", () => {
    expect(safeEqual("Bearer abc", "Bearer abc123")).toBe(false);
    expect(safeEqual("Bearer abc123", "Bearer abc")).toBe(false);
    expect(safeEqual("", "Bearer abc")).toBe(false);
    expect(safeEqual("Bearer abc", "")).toBe(false);
  });

  it("does not throw on very long or unusual input", () => {
    expect(safeEqual("a".repeat(100_000), "a".repeat(100_000))).toBe(true);
    expect(safeEqual("a".repeat(100_000), "a".repeat(99_999))).toBe(false);
    expect(safeEqual("\u0000", "")).toBe(false);
  });
});
