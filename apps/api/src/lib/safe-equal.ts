import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Compares two secrets without leaking, through how long the comparison takes,
 * how much of a guess was right. A plain `===` stops at the first differing
 * character. Both sides are hashed first so they are always the same length,
 * which timingSafeEqual requires and which also hides the secret's length.
 */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}
