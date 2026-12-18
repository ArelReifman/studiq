/**
 * token-crypto: the Google Calendar tokens are stored encrypted, and nothing
 * about the rollout may break the calendar (old plain values still read,
 * no key means the old behavior, a bad value never turns into a wrong token).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { randomBytes } from "node:crypto";
import {
  TOKEN_KEY_ENV,
  decryptToken,
  encryptToken,
  hasTokenKey,
  isEncryptedToken,
  TokenDecryptError,
  TokenKeyMissingError,
} from "./token-crypto.js";

const newKey = () => randomBytes(32).toString("base64");
const TOKEN = "1//0gExampleRefreshTokenWithSomeLength-abc_DEF.123";

let saved: string | undefined;
beforeEach(() => {
  saved = process.env[TOKEN_KEY_ENV];
  delete process.env[TOKEN_KEY_ENV];
});
afterEach(() => {
  if (saved === undefined) delete process.env[TOKEN_KEY_ENV];
  else process.env[TOKEN_KEY_ENV] = saved;
});

describe("with a key", () => {
  beforeEach(() => {
    process.env[TOKEN_KEY_ENV] = newKey();
  });

  it("encrypts and decrypts back to the same token", () => {
    const stored = encryptToken(TOKEN);
    expect(isEncryptedToken(stored)).toBe(true);
    expect(decryptToken(stored)).toBe(TOKEN);
  });

  it("never stores the token itself, and two saves never look alike", () => {
    const a = encryptToken(TOKEN);
    const b = encryptToken(TOKEN);
    expect(a).not.toContain(TOKEN);
    expect(a).not.toContain("1//0gExample");
    expect(a).not.toBe(b);
    expect(decryptToken(b)).toBe(TOKEN);
  });

  it("still reads a token saved before encryption existed", () => {
    expect(decryptToken(TOKEN)).toBe(TOKEN);
    expect(isEncryptedToken(TOKEN)).toBe(false);
  });

  it("rejects a value encrypted under a different key", () => {
    const stored = encryptToken(TOKEN);
    process.env[TOKEN_KEY_ENV] = newKey();
    expect(() => decryptToken(stored)).toThrow(TokenDecryptError);
  });

  it("rejects an altered value instead of returning a wrong token", () => {
    const stored = encryptToken(TOKEN);
    const raw = Buffer.from(stored.slice("enc:v1:".length), "base64");
    raw.writeUInt8(raw.readUInt8(raw.length - 1) ^ 0x01, raw.length - 1); // flip one bit of the ciphertext
    expect(() => decryptToken("enc:v1:" + raw.toString("base64"))).toThrow(TokenDecryptError);
    expect(() => decryptToken(stored.slice(0, 20))).toThrow(TokenDecryptError);
    expect(() => decryptToken("enc:v1:")).toThrow(TokenDecryptError);
  });
});

describe("without a key (local dev, or before the key is set)", () => {
  it("stores the token as before, unencrypted", () => {
    expect(hasTokenKey()).toBe(false);
    expect(encryptToken(TOKEN)).toBe(TOKEN);
    expect(decryptToken(TOKEN)).toBe(TOKEN);
  });

  it("refuses to guess at an encrypted value, with an error that says the key is missing", () => {
    process.env[TOKEN_KEY_ENV] = newKey();
    const stored = encryptToken(TOKEN);
    delete process.env[TOKEN_KEY_ENV];
    expect(() => decryptToken(stored)).toThrow(TokenKeyMissingError);
  });

  it("treats a malformed key (wrong length) as no key", () => {
    process.env[TOKEN_KEY_ENV] = randomBytes(16).toString("base64");
    expect(hasTokenKey()).toBe(false);
    expect(encryptToken(TOKEN)).toBe(TOKEN);
  });
});
