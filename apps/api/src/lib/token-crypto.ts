/**
 * Encryption at rest for a teacher's Google Calendar tokens.
 *
 * The access and refresh tokens Google hands us open the teacher's calendar.
 * They used to sit in `teacher_google_tokens` as plain text, so anyone with a
 * copy of the database (a leaked backup or password) held the calendar too.
 * Now they are stored encrypted with AES-256-GCM under a key that lives only
 * in the server's environment, never in the database or the code.
 *
 * Stored format: "enc:v1:" + base64(iv[12] | auth tag[16] | ciphertext).
 * GCM also authenticates the value, so an altered one fails to decrypt instead
 * of turning into a wrong token.
 *
 * Built so the rollout can't break the calendar:
 *  - A value without the prefix was saved before this change. It is read as
 *    is, and google-calendar.ts re-saves it encrypted on first use.
 *  - Without a key (local dev, or the variable not set yet) tokens are saved
 *    as plain text exactly as before, and the log says so.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const TOKEN_KEY_ENV = "GOOGLE_TOKEN_ENCRYPTION_KEY";
const PREFIX = "enc:v1:";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** The stored value is encrypted but this server has no (valid) key. Recoverable: set the key. */
export class TokenKeyMissingError extends Error {}
/** The stored value can't be decrypted with this key: a different key, or the value was altered. */
export class TokenDecryptError extends Error {}

let warned = false;
function warnOnce(message: string) {
  if (warned) return;
  warned = true;
  console.error(`[token-crypto] ${message}`);
}

/** The 32-byte key from the environment, or null when it is unset or malformed. */
function getKey(): Buffer | null {
  const raw = process.env[TOKEN_KEY_ENV];
  if (!raw) return null;
  const key = Buffer.from(raw.trim(), "base64");
  if (key.length !== 32) {
    warnOnce(`${TOKEN_KEY_ENV} must be 32 bytes in base64 (got ${key.length}); treating it as unset.`);
    return null;
  }
  return key;
}

export function hasTokenKey(): boolean {
  return getKey() !== null;
}

export function isEncryptedToken(stored: string): boolean {
  return stored.startsWith(PREFIX);
}

/** Encrypts a token for storage. Without a key, returns it unchanged (the old behavior). */
export function encryptToken(plain: string): string {
  const key = getKey();
  if (!key) {
    warnOnce(`${TOKEN_KEY_ENV} is not set; Google tokens are stored unencrypted.`);
    return plain;
  }
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
}

/**
 * Reads a stored token. A value saved before encryption existed is returned
 * as is. Throws TokenKeyMissingError or TokenDecryptError, never returns a
 * wrong token.
 */
export function decryptToken(stored: string): string {
  if (!isEncryptedToken(stored)) return stored;
  const key = getKey();
  if (!key) throw new TokenKeyMissingError(`${TOKEN_KEY_ENV} is not set, so a stored Google token can't be read`);
  try {
    const buf = Buffer.from(stored.slice(PREFIX.length), "base64");
    if (buf.length <= IV_BYTES + TAG_BYTES) throw new Error("too short");
    const decipher = createDecipheriv("aes-256-gcm", key, buf.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(buf.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([decipher.update(buf.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
  } catch {
    throw new TokenDecryptError("A stored Google token could not be decrypted (different key, or the value was altered)");
  }
}
